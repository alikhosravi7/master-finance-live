#!/usr/bin/env node
"use strict";

// Reproducible, read-only historical validation for the production LCR functions.
// Downloads closed Binance Spot candles; never places orders or optimizes parameters.

const fs = require("node:fs");
const path = require("node:path");

const SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT"];
const INTERVALS = ["4h", "1h", "5m"];
const LIMIT = 5000;
const PAGE_LIMIT = 1000;
const FEE_BPS_PER_SIDE = 5;
const SLIPPAGE_BPS_PER_SIDE = 2;
const MAX_WAIT_BARS = 10;
const MIN_CANDLES = 500;
const OUT = path.resolve(process.cwd(), "reports", "lcr-historical-report.json");

function loadEngine() {
  const html = fs.readFileSync(path.resolve(process.cwd(), "index.html"), "utf8");
  const start = html.indexOf("function buildLcrSnapshot(");
  const end = html.indexOf("function runLcrBacktest()", start);
  if (start < 0 || end <= start) throw new Error("Could not locate production LCR functions in index.html");
  return new Function(html.slice(start, end) + "; return {buildLcrSnapshot,simulateLcrWindow,summarizeLcrTrades};")();
}

async function fetchCandles(symbol, interval) {
  const endpoint = "https://data-api.binance.vision/api/v3/klines";
  const now = Date.now();
  const intervalMs = interval === "4h" ? 4 * 60 * 60 * 1000 : interval === "1h" ? 60 * 60 * 1000 : 5 * 60 * 1000;
  let rows = [];
  let cursor = now - LIMIT * intervalMs;
  while (rows.length < LIMIT) {
    const pageLimit = Math.min(PAGE_LIMIT, LIMIT - rows.length);
    const url = new URL(endpoint);
    url.search = new URLSearchParams({
      symbol, interval, limit: String(pageLimit), startTime: String(cursor)
    });
    let response;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        response = await fetch(url, { headers: { "user-agent": "MasterFinance-LCR-Historical-Validator/1.0" } });
        if (response.ok) break;
        if (attempt === 3) throw new Error("Binance HTTP " + response.status);
      } catch (error) {
        if (attempt === 3) throw error;
        await new Promise(resolve => setTimeout(resolve, attempt * 1200));
      }
    }
    const page = await response.json();
    if (!Array.isArray(page)) throw new Error("Unexpected Binance response for " + symbol);
    if (!page.length) break;
    rows = rows.concat(page);
    const lastOpen = Number(page[page.length - 1][0]);
    if (!Number.isFinite(lastOpen) || lastOpen < cursor) throw new Error("Invalid pagination cursor for " + symbol);
    cursor = lastOpen + intervalMs;
    if (page.length < pageLimit) break;
  }
  rows = rows.slice(-LIMIT);
  const candles = rows
    .filter(row => Number(row[6]) < now)
    .map(row => ({
      t: Number(row[0]), o: Number(row[1]), h: Number(row[2]),
      l: Number(row[3]), c: Number(row[4]), volume: Number(row[5]), closed: true
    }));
  const seen = new Set();
  let duplicates = 0, invalidOhlc = 0, gaps = 0;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (seen.has(c.t)) duplicates++;
    seen.add(c.t);
    if (![c.o,c.h,c.l,c.c,c.volume].every(Number.isFinite) ||
        c.h < Math.max(c.o,c.c,c.l) || c.l > Math.min(c.o,c.c,c.h)) invalidOhlc++;
    if (i && c.t - candles[i-1].t !== intervalMs) gaps++;
  }
  return {
    candles,
    quality: {
      duplicates, invalidOhlc, gaps,
      firstOpen: candles[0]?.t ?? null,
      lastOpen: candles.at(-1)?.t ?? null,
      closedCandles: candles.length
    }
  };
}

function metrics(engine, candles, from, to) {
  const run = engine.simulateLcrWindow(
    candles, from, to, FEE_BPS_PER_SIDE, SLIPPAGE_BPS_PER_SIDE, MAX_WAIT_BARS
  );
  const s = engine.summarizeLcrTrades(run.trades);
  return {
    trades: s.closed.length,
    openAtEnd: run.trades.filter(t => t.netR === null).length,
    unfilled: run.unfilled,
    winRatePct: s.winRate,
    profitFactor: Number.isFinite(s.pf) ? s.pf : (s.pf === Infinity ? "Infinity" : null),
    netR: Number(s.net.toFixed(4)),
    expectancyR: s.expectancy === null ? null : Number(s.expectancy.toFixed(4)),
    maxDrawdownPct: Number(s.maxDDPct.toFixed(4)),
    maxLosingStreak: s.maxStreak,
    avgWinR: s.avgWin === null ? null : Number(s.avgWin.toFixed(4)),
    avgLossR: s.avgLoss === null ? null : Number(s.avgLoss.toFixed(4)),
    tradeDetails: s.closed.map(t => ({
      direction: t.dir === "bull" ? "LONG" : "SHORT",
      signalTime: new Date(t.signalTime).toISOString(),
      entryTime: new Date(t.entryTime).toISOString(),
      exitTime: new Date(t.exitTime).toISOString(),
      entry: Number(t.entry.toPrecision(10)),
      stop: Number(t.stop.toPrecision(10)),
      target: Number(t.target.toPrecision(10)),
      plannedRR: Number(t.rr.toFixed(3)),
      grossR: Number(t.grossR.toFixed(4)),
      netR: Number(t.netR.toFixed(4)),
      outcome: t.outcome,
      barsToFill: t.barsToFill,
      holdBars: t.holdBars
    }))
  };
}

async function main() {
  const engine = loadEngine();
  const report = {
    generatedAt: new Date().toISOString(),
    source: "Binance Spot public klines API (data-api.binance.vision)",
    intervals: INTERVALS,
    requestedLimit: LIMIT,
    pageLimit: PAGE_LIMIT,
    symbols: SYMBOLS,
    assumptions: {
      feeBpsPerSide: FEE_BPS_PER_SIDE,
      slippageBpsPerSide: SLIPPAGE_BPS_PER_SIDE,
      maxEntryWaitBars: MAX_WAIT_BARS,
      split: "chronological 70% in-sample / 30% out-of-sample",
      walkForward: "four sequential windows after 40% warm-up",
      minimumCandles: MIN_CANDLES,
      minimumReviewSample: { fullClosedTrades: 30, outOfSampleClosedTrades: 10 },
      noParameterOptimization: true,
      noLiveOrders: true
    },
    results: []
  };

  for (const interval of INTERVALS) {
    for (const symbol of SYMBOLS) {
    try {
      const { candles, quality } = await fetchCandles(symbol, interval);
      const item = { symbol, interval, quality, status: "insufficient-data" };
      if (quality.duplicates || quality.invalidOhlc) {
        item.status = "data-quality-failed";
      } else if (candles.length >= MIN_CANDLES) {
        const split = Math.floor(candles.length * 0.7);
        const warmup = Math.floor(candles.length * 0.4);
        const full = metrics(engine, candles, 30, candles.length);
        const oos = metrics(engine, candles, split, candles.length);
        const wf = metrics(engine, candles, warmup, candles.length);
        const wfTrades = engine.simulateLcrWindow(
          candles, warmup, candles.length, FEE_BPS_PER_SIDE, SLIPPAGE_BPS_PER_SIDE, MAX_WAIT_BARS
        ).trades;
        const foldSize = Math.max(1, Math.floor((candles.length - warmup) / 4));
        const folds = [];
        for (let f = 0; f < 4; f++) {
          const from = warmup + f * foldSize;
          const to = f === 3 ? candles.length : Math.min(candles.length, warmup + (f + 1) * foldSize);
          const foldTrades = wfTrades.filter(t => {
            const index = candles.findIndex(c => c.t === t.signalTime);
            return index >= from && index < to;
          });
          const s = engine.summarizeLcrTrades(foldTrades);
          folds.push({
            window: f + 1,
            from: new Date(candles[from].t).toISOString(),
            to: new Date(candles[to - 1].t).toISOString(),
            trades: s.closed.length,
            winRatePct: s.winRate,
            profitFactor: Number.isFinite(s.pf) ? s.pf : (s.pf === Infinity ? "Infinity" : null),
            netR: Number(s.net.toFixed(4)),
            maxDrawdownPct: Number(s.maxDDPct.toFixed(4))
          });
        }
        item.status = quality.gaps ? "usable-with-gaps" : "completed";
        item.period = {
          from: new Date(candles[0].t).toISOString(),
          to: new Date(candles.at(-1).t).toISOString()
        };
        item.inSample = metrics(engine, candles, 30, split);
        item.fullSample = full;
        item.outOfSample = oos;
        item.walkForward = { aggregate: wf, folds };
        item.validationGate = (full.trades >= 30 && oos.trades >= 10)
          ? "SAMPLE_READY_FOR_REVIEW"
          : "INSUFFICIENT_TRADE_SAMPLE";
        item.validationNote = item.validationGate === "SAMPLE_READY_FOR_REVIEW"
          ? "Minimum review sample reached; independent replication and forward paper testing are still required."
          : "Closed-trade sample is below the review threshold; do not infer win rate, expectancy, or profitability from this run.";
      }
      report.results.push(item);
      console.log(symbol + " " + interval + ": " + item.status + " · " + quality.closedCandles + " closed candles");
    } catch (error) {
      report.results.push({ symbol, status: "data-fetch-error", error: String(error.message || error) });
      console.error(symbol + " " + interval + ": " + String(error.message || error));
    }
    }
  }

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2) + "\n");
  console.log("Report written to " + OUT);
  if (report.results.some(r => r.status === "data-fetch-error" || r.status === "data-quality-failed")) process.exitCode = 1;
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
