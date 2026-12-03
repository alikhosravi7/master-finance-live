const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const start = html.indexOf("function buildLcrSnapshot(");
const end = html.indexOf("function summarizeLcrTrades(", start);
assert.ok(start >= 0 && end > start, "LCR engine functions must exist in index.html");

const engine = new Function(
  html.slice(start, end) + "; return { buildLcrSnapshot, simulateLcrWindow };"
)();
const { buildLcrSnapshot, simulateLcrWindow } = engine;

function makeFixture(mode = "tp") {
  const candles = Array.from({ length: 33 }, (_, i) => ({
    t: i * 60_000, o: 108, c: 108.2, h: 109, l: 107.5, closed: true
  }));

  for (const i of [5, 10]) {
    candles[i] = { ...candles[i], h: 110, o: 109, c: 109.2, l: 108.2 };
  }
  for (const [i, low] of [[7, 105.5], [14, 106], [20, 105.8]]) {
    candles[i] = { ...candles[i], l: low, h: 109, o: 108.2, c: 108.5 };
  }

  candles[23] = { ...candles[23], o: 109.7, c: 109.6, h: 109.8, l: 109.5 };
  candles[24] = { ...candles[24], o: 109.3, c: 109.7, h: 111, l: 109.6 };
  candles[25] = { ...candles[25], o: 109, c: 102, h: 109.2, l: 101.8 };

  for (let i = 26; i <= 30; i++) {
    candles[i] = { ...candles[i], o: 108, c: 108.2, h: 109, l: 107.5 };
  }

  if (mode === "tp") {
    candles[31] = { ...candles[31], o: 110.4, c: 110.35, h: 110.5, l: 110.2 };
    candles[32] = { ...candles[32], o: 108, c: 107, h: 108.5, l: 101.5 };
  } else if (mode === "both") {
    candles[31] = { ...candles[31], o: 110.4, c: 110.35, h: 110.5, l: 110.2 };
    candles[32] = { ...candles[32], o: 110, c: 108, h: 112, l: 101.5 };
  } else if (mode === "unfilled") {
    candles[31] = { ...candles[31], o: 108, c: 108.2, h: 109, l: 107.5 };
    candles[32] = { ...candles[32], o: 108, c: 108.2, h: 109, l: 107.5 };
  } else if (mode === "mitigated") {
    candles[26] = { ...candles[26], o: 110, c: 110.1, h: 110.5, l: 109.7 };
  }
  return candles;
}

test("recognizes a bearish EQH sweep, displacement, structure break and fresh OB", () => {
  const snapshot = buildLcrSnapshot(makeFixture().slice(0, 31));
  assert.ok(snapshot);
  assert.equal(snapshot.dir, "bear");
  assert.equal(snapshot.sw.i, 24);
  assert.equal(snapshot.eventIndex, 25);
  assert.equal(snapshot.zone.name, "OB");
  assert.ok(snapshot.zone.hi > snapshot.zone.lo);
});

test("accepts a limit fill and target hit in the synthetic fixture", () => {
  const result = simulateLcrWindow(makeFixture("tp"), 30, 33, 0, 0, 10);
  assert.equal(result.trades.length, 1);
  assert.equal(result.unfilled, 0);
  assert.equal(result.trades[0].outcome, "سود");
  assert.ok(result.trades[0].rr >= 3);
  assert.ok(result.trades[0].netR > 0);
});

test("uses stop-first resolution when stop and target touch in one candle", () => {
  const result = simulateLcrWindow(makeFixture("both"), 30, 33, 0, 0, 10);
  assert.equal(result.trades.length, 1);
  assert.match(result.trades[0].outcome, /حد ضرر مقدم/);
  assert.equal(result.trades[0].netR, -1);
});

test("records an unfilled limit order after its expiry window", () => {
  const result = simulateLcrWindow(makeFixture("unfilled"), 30, 33, 0, 0, 2);
  assert.equal(result.trades.length, 0);
  assert.equal(result.unfilled, 1);
});

test("rejects a zone after price has mitigated the order block", () => {
  const snapshot = buildLcrSnapshot(makeFixture("mitigated").slice(0, 31));
  assert.equal(snapshot, null);
});

test("rejects a setup older than the 30-bar validity limit", () => {
  const candles = makeFixture().slice(0, 31);
  while (candles.length < 60) {
    const i = candles.length;
    candles.push({ t: i * 60_000, o: 108, c: 108.2, h: 109, l: 107.5, closed: true });
  }
  assert.equal(buildLcrSnapshot(candles), null);
});
