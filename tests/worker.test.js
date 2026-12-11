"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "..", "ai", "worker.js"), "utf8");
const workerUrl = "data:text/javascript;base64," + Buffer.from(source).toString("base64");

test("Cloudflare AI Worker validates origin, content type, body size and dynamic symbols", async () => {
  const { default: worker } = await import(workerUrl);
  const oldFetch = global.fetch;
  try {
    let upstreamCalls = 0;
    global.fetch = async () => {
      upstreamCalls++;
      return new Response(JSON.stringify({
        output_text: JSON.stringify({ reply: "ok", actions: [{ type: "set_symbol", value: "LTCUSDT" }] })
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    };

    const env = { OPENAI_API_KEY: "test-key", ALLOWED_ORIGIN: "https://alikhosravi7.github.io" };
    const allowedOrigin = env.ALLOWED_ORIGIN;

    const denied = await worker.fetch(new Request("https://worker.test/api/chat", {
      method: "POST", headers: { Origin: "https://attacker.example", "Content-Type": "application/json" }, body: "{}"
    }), env);
    assert.equal(denied.status, 403);

    const wrongType = await worker.fetch(new Request("https://worker.test/api/chat", {
      method: "POST", headers: { Origin: allowedOrigin, "Content-Type": "text/plain" }, body: "{}"
    }), env);
    assert.equal(wrongType.status, 415);

    const oversized = await worker.fetch(new Request("https://worker.test/api/chat", {
      method: "POST", headers: { Origin: allowedOrigin, "Content-Type": "application/json" }, body: "x".repeat(25 * 1024)
    }), env);
    assert.equal(oversized.status, 413);

    const valid = await worker.fetch(new Request("https://worker.test/api/chat", {
      method: "POST",
      headers: { Origin: allowedOrigin, "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: "change symbol to LTCUSDT" }] })
    }), env);
    const payload = await valid.json();
    assert.equal(valid.status, 200);
    assert.equal(payload.reply, "ok");
    assert.deepEqual(payload.actions, [{ type: "set_symbol", value: "LTCUSDT" }]);
    assert.equal(upstreamCalls, 1);
  } finally {
    global.fetch = oldFetch;
  }
});
