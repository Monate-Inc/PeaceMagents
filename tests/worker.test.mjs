import test from "node:test";
import assert from "node:assert/strict";
import { handleApi } from "../cloudflare/worker.js";

const route = (handler) => ({ "/api/x": async () => ({ default: handler }) });
const call = (handler, init, query = "") => handleApi(new Request(`https://shop.example/api/x${query}`, init), route(handler));

test("worker: JSON bodies, query, host and status reach the handler and back", async () => {
  const response = await call(
    (req, res) => res.status(201).json({ body: req.body, q: req.query.a, host: req.headers.host, proto: req.headers["x-forwarded-proto"] }),
    { method: "POST", headers: { "Content-Type": "application/json; charset=utf-8" }, body: '{"n":1}' },
    "?a=b"
  );
  assert.equal(response.status, 201);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-frame-options"), "DENY");
  assert.deepEqual(await response.json(), { body: { n: 1 }, q: "b", host: "shop.example", proto: "https" });
});

test("worker: Paynow form posts keep their field order, which the hash depends on", async () => {
  const sent = "reference=PM-1&amount=15.00&status=Paid&hash=ABC";
  const response = await call((req, res) => res.status(200).json({ body: req.body }), {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: sent,
  });
  assert.equal((await response.json()).body, sent);
});

test("worker: image uploads arrive byte for byte", async () => {
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0x00, 0x80]);
  const response = await call(
    async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      res.status(200).json([...Buffer.concat(chunks)]);
    },
    { method: "POST", headers: { "Content-Type": "image/jpeg" }, body: bytes }
  );
  assert.deepEqual(await response.json(), [...bytes]);
});

test("worker: bad JSON, oversize bodies, unknown routes and crashes are contained", async () => {
  const ok = (_req, res) => res.status(200).json({});
  assert.equal((await call(ok, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{" })).status, 400);
  assert.equal((await call(ok, { method: "POST", body: new Uint8Array(6 * 1024 * 1024 + 1) })).status, 413);
  assert.equal((await handleApi(new Request("https://shop.example/api/constructor"), {})).status, 404);
  const crash = await call(() => { throw new Error("secret detail"); });
  assert.equal(crash.status, 500);
  assert.ok(!(await crash.text()).includes("secret detail"));
});
