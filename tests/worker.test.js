"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "..", "ai", "worker.js"), "utf8");
const workerUrl = "data:text/javascript;base64," + Buffer.from(source).toString("base64");

test("Cloudflare AI Worker validates origin, routing, content type, body size, rate limits and dynamic symbols", async () => {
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

    const preflight = await worker.fetch(new Request("https://worker.test/api/chat", {
      method: "OPTIONS", headers: { Origin: allowedOrigin }
    }), env);
    assert.equal(preflight.status, 204);

    const methodNotAllowed = await worker.fetch(new Request("https://worker.test/api/chat", {
      method: "GET", headers: { Origin: allowedOrigin }
    }), env);
    assert.equal(methodNotAllowed.status, 405);
    assert.equal(methodNotAllowed.headers.get("Allow"), "POST, OPTIONS");

    const missingClientIpEnv = {
      ...env,
      REQUIRE_RATE_LIMITER: "true",
      RATE_LIMITER: { limit: async () => ({ success: true }) }
    };
    const missingClientIp = await worker.fetch(new Request("https://worker.test/api/chat", {
      method: "POST", headers: { Origin: allowedOrigin, "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: "test" }] })
    }), missingClientIpEnv);
    assert.equal(missingClientIp.status, 403);

    const failingLimiterEnv = {
      ...env,
      REQUIRE_RATE_LIMITER: "true",
      RATE_LIMITER: { limit: async () => { throw new Error("internal limiter detail"); } }
    };
    const failingLimiter = await worker.fetch(new Request("https://worker.test/api/chat", {
      method: "POST",
      headers: { Origin: allowedOrigin, "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.12" },
      body: JSON.stringify({ messages: [{ role: "user", content: "test" }] })
    }), failingLimiterEnv);
    assert.equal(failingLimiter.status, 503);
    assert.doesNotMatch(await failingLimiter.text(), /internal limiter detail/);

    const wrongPath = await worker.fetch(new Request("https://worker.test/not-chat", {
      method: "POST", headers: { Origin: allowedOrigin, "Content-Type": "application/json" }, body: "{}"
    }), env);
    assert.equal(wrongPath.status, 404);

    const wrongPathBeforeLimiter = await worker.fetch(new Request("https://worker.test/not-chat", {
      method: "POST", headers: { Origin: allowedOrigin, "Content-Type": "application/json" }, body: "{}"
    }), { ...env, REQUIRE_RATE_LIMITER: "true" });
    assert.equal(wrongPathBeforeLimiter.status, 404);

    const malformed = await worker.fetch(new Request("https://worker.test/api/chat", {
      method: "POST", headers: { Origin: allowedOrigin, "Content-Type": "application/json" }, body: "{"
    }), env);
    assert.equal(malformed.status, 400);

    const oversized = await worker.fetch(new Request("https://worker.test/api/chat", {
      method: "POST", headers: { Origin: allowedOrigin, "Content-Type": "application/json" }, body: "x".repeat(25 * 1024)
    }), env);
    assert.equal(oversized.status, 413);

    global.fetch = async () => new Response("x".repeat(1024 * 1024 + 1), { status: 200 });
    const oversizedUpstream = await worker.fetch(new Request("https://worker.test/api/chat", {
      method: "POST", headers: { Origin: allowedOrigin, "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: "test" }] })
    }), env);
    assert.equal(oversizedUpstream.status, 502);

    global.fetch = async () => new Response("not-json", { status: 200 });
    const invalidUpstream = await worker.fetch(new Request("https://worker.test/api/chat", {
      method: "POST", headers: { Origin: allowedOrigin, "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: "test" }] })
    }), env);
    assert.equal(invalidUpstream.status, 502);

    global.fetch = async () => new Response(JSON.stringify({ error: { message: "private provider detail" } }), { status: 429 });
    const rateLimitedUpstream = await worker.fetch(new Request("https://worker.test/api/chat", {
      method: "POST", headers: { Origin: allowedOrigin, "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: "test" }] })
    }), env);
    assert.equal(rateLimitedUpstream.status, 429);
    assert.doesNotMatch(await rateLimitedUpstream.text(), /private provider detail/);

    const requiredLimiterEnv = { ...env, REQUIRE_RATE_LIMITER: "true" };
    const missingLimiter = await worker.fetch(new Request("https://worker.test/api/chat", {
      method: "POST", headers: { Origin: allowedOrigin, "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: "test" }] })
    }), requiredLimiterEnv);
    assert.equal(missingLimiter.status, 503);

    const blockedLimiterEnv = {
      ...requiredLimiterEnv,
      RATE_LIMITER: { limit: async ({ key }) => ({ success: key !== "192.0.2.10" }) }
    };
    const rateLimited = await worker.fetch(new Request("https://worker.test/api/chat", {
      method: "POST",
      headers: { Origin: allowedOrigin, "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.10" },
      body: JSON.stringify({ messages: [{ role: "user", content: "test" }] })
    }), blockedLimiterEnv);
    assert.equal(rateLimited.status, 429);

    const allowedLimiterEnv = {
      ...requiredLimiterEnv,
      RATE_LIMITER: { limit: async ({ key }) => ({ success: key === "192.0.2.11" }) }
    };
    global.fetch = async () => {
      upstreamCalls++;
      return new Response(JSON.stringify({
        output_text: JSON.stringify({ reply: "ok", actions: [{ type: "set_symbol", value: "LTCUSDT" }] })
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    };

    const valid = await worker.fetch(new Request("https://worker.test/api/chat", {
      method: "POST",
      headers: { Origin: allowedOrigin, "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.11" },
      body: JSON.stringify({ messages: [{ role: "user", content: "change symbol to LTCUSDT" }] })
    }), allowedLimiterEnv);
    const payload = await valid.json();
    assert.equal(valid.status, 200);
    assert.equal(payload.reply, "ok");
    assert.deepEqual(payload.actions, [{ type: "set_symbol", value: "LTCUSDT" }]);
    assert.equal(upstreamCalls, 1);
  } finally {
    global.fetch = oldFetch;
  }
});
