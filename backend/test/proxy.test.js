// The website and the API share one address, through Netlify's proxy.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { startTestServer, viaNetlify } from "./helpers/testServer.js";

const root = new URL("../../", import.meta.url);
let app;
before(async () => {
  app = await startTestServer({ port: 53990, env: { NODE_ENV: "production" } });
});
after(() => app?.stop());

test("in production the login cookie is HttpOnly, Secure and SameSite=Lax", async () => {
  const res = await app.raw("/auth/demo-login", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ role: "patient" }),
  });
  const cookie = res.headers.get("set-cookie");
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Lax/);
  assert.doesNotMatch(cookie, /Domain=/, "belongs to the website's own address");

  const logout = await app.raw("/auth/logout", { method: "POST" });
  assert.match(logout.headers.get("set-cookie"), /SameSite=Lax/);
});

test("Netlify and browsers are told never to store API replies", async () => {
  for (const path of ["/health", "/auth/profile", "/appointments/my-appointments"]) {
    assert.equal((await app.raw(path)).headers.get("cache-control"), "private, no-store", path);
  }
});

test("the health check answers and shows which IP address was found", async () => {
  const direct = await app.call(null, "GET", "/health", undefined, { "x-nf-client-connection-ip": "203.0.113.5" });
  assert.equal(direct.status, 200);
  assert.equal(direct.body.status, "ok");
  assert.equal(direct.body.via, "connection");
  assert.notEqual(direct.body.ip, "203.0.113.5");

  const proxied = await app.call(null, "GET", "/health", undefined, viaNetlify("203.0.113.5"));
  assert.deepEqual([proxied.body.ip, proxied.body.via], ["203.0.113.5", "netlify"]);
});

describe("netlify.toml", () => {
  test("sends /api/* to Render, signed, above the catch-all", () => {
    const rules = readFileSync(new URL("netlify.toml", root), "utf8")
      .split("[[redirects]]").slice(1)
      .map((rule) => Object.fromEntries([...rule.matchAll(/^\s*(\w+)\s*=\s*"?([^"\n]*)"?\s*$/gm)].map((m) => [m[1], m[2]])));
    assert.deepEqual(rules.map((r) => r.from), ["/api/*", "/*"]);
    assert.deepEqual(rules[0], {
      from: "/api/*", to: "https://dr32teeth.onrender.com/api/:splat", status: "200", force: "true", signed: "API_PROXY_SECRET",
    });
    assert.deepEqual(rules[1], { from: "/*", to: "/index.html", status: "200" });
  });

  test("no _redirects file, because Netlify would read its catch-all first", () => {
    assert.ok(!existsSync(new URL("frontend/public/_redirects", root)));
  });
});
