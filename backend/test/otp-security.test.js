// Guessing and requesting login codes is limited, also when requests arrive at
// the same moment. Brevo is replaced by a local fake that accepts everything.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { count, startTestServer, viaNetlify } from "./helpers/testServer.js";

const sent = [];
let app, fake, nextIp = 1, nextUser = 1;

before(async () => {
  fake = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    sent.push({ to: body.to[0].email, code: body.htmlContent.match(/\d{6}/)[0] });
    res.writeHead(201, { "content-type": "application/json" }).end("{}");
  });
  await new Promise((resolve) => fake.listen(0, "127.0.0.1", resolve));
  app = await startTestServer({
    port: 53991,
    nodeArgs: ["--import", new URL("./helpers/redirectEmail.js", import.meta.url).href],
    env: { FAKE_EMAIL_URL: `http://127.0.0.1:${fake.address().port}/`, BREVO_API_KEY: "fake", EMAIL_FROM: "clinic@example.test" },
  });
});
after(async () => {
  fake?.closeAllConnections();
  fake?.close();
  await app?.stop();
});

// Every test uses its own email and IP addresses, so limits don't mix.
const newEmail = () => `user${process.pid}-${nextUser++}@example.test`;
const newIp = () => `198.51.100.${nextIp++}`;
const send = (email, headers = viaNetlify(newIp())) => app.call(null, "POST", "/auth/send-otp", { email }, headers);
const guess = (email, otp, headers = viaNetlify(newIp())) =>
  app.call(null, "POST", "/auth/verify-otp", { email, otp }, headers);
const times = (n, fn) => Promise.all(Array.from({ length: n }, (_, i) => fn(i)));
const codeFor = (email) => sent.findLast((s) => s.to === email).code;
const wrongFor = (email) => (codeFor(email) === "111111" ? "222222" : "111111");

describe("guessing a code", () => {
  test("after 4 wrong guesses the right code still works", async () => {
    const email = newEmail();
    await send(email);
    for (let i = 0; i < 4; i++) assert.equal((await guess(email, wrongFor(email))).status, 400);
    assert.equal((await guess(email, codeFor(email))).status, 200);
  });

  test("the 5th wrong guess deletes the code", async () => {
    const email = newEmail();
    await send(email);
    let last;
    for (let i = 0; i < 5; i++) last = await guess(email, wrongFor(email));
    assert.equal(last.body.error, "Too many wrong guesses. Please request a new code.");
    assert.equal((await guess(email, codeFor(email))).status, 400);
  });

  test("a new code gets 5 new guesses", async () => {
    const email = newEmail();
    await send(email);
    for (let i = 0; i < 4; i++) await guess(email, wrongFor(email));
    await send(email);
    for (let i = 0; i < 4; i++) await guess(email, wrongFor(email));
    assert.equal((await guess(email, codeFor(email))).status, 200);
  });

  test("30 wrong guesses at once from different IPs: only 5 are checked, only 20 are allowed", async () => {
    const email = newEmail();
    await send(email);
    const results = await times(30, () => guess(email, wrongFor(email)));
    const said = (text) => results.filter((r) => r.body.error?.startsWith(text)).length;
    assert.equal(said("Invalid OTP"), 4);
    assert.equal(said("Too many wrong guesses"), 1);
    assert.equal(said("OTP expired or not found"), 15);
    assert.equal(count(results, 429), 10);
  });

  test("a code works once, even if it's sent 10 times at once", async () => {
    const email = newEmail();
    await send(email);
    const results = await times(10, () => guess(email, codeFor(email)));
    assert.equal(count(results, 200), 1);
    assert.equal(count(results, 400), 9);
  });

  test("70 guesses at once from one IP for different emails: 60 are allowed", async () => {
    const headers = viaNetlify(newIp());
    const results = await times(70, () => guess(newEmail(), "111111", headers));
    assert.equal(count(results, 429), 10);
  });
});

describe("requesting codes", () => {
  test("20 requests at once for one email from different IPs: 5 emails are sent", async () => {
    const email = newEmail();
    const results = await times(20, () => send(email));
    assert.equal(count(results, 200), 5);
    assert.equal(count(results, 429), 15);
    assert.equal(sent.filter((s) => s.to === email).length, 5);
    assert.match(results.find((r) => r.status === 429).body.error, /^Too many attempts\. Please try again in \d+ minutes?\.$/);
  });

  test("capital letters don't get around the limit for an email", async () => {
    const email = newEmail();
    const results = await times(10, (i) => send(i % 2 ? email : email.toUpperCase()));
    assert.equal(count(results, 200), 5);
  });

  test("30 requests at once from one IP for different emails: 20 are allowed", async () => {
    const headers = viaNetlify(newIp());
    const results = await times(30, () => send(newEmail(), headers));
    assert.equal(count(results, 200), 20);
    assert.equal(count(results, 429), 10);
  });

  test("anything that isn't an email address is refused", async () => {
    for (const email of [["a@example.test"], { a: 1 }, 5, "no-at-sign", `${"a".repeat(300)}@example.test`]) {
      assert.equal((await send(email)).status, 400, JSON.stringify(email).slice(0, 40));
    }
  });
});

describe("the IP address can't be faked", () => {
  test("made-up headers on 30 direct requests: all count as one IP", async () => {
    const results = await times(30, (i) => {
      const ip = `203.0.113.${i + 1}`;
      return send(newEmail(), {
        "x-nf-client-connection-ip": ip, "x-forwarded-for": ip, "x-real-ip": ip,
        "true-client-ip": ip, "cf-connecting-ip": ip, "client-ip": ip,
        "x-nf-sign": viaNetlify(ip, { secret: "guessed-secret" })["x-nf-sign"],
      });
    });
    assert.equal(count(results, 429), 10);
  });

  test("which header is believed, and when", async () => {
    const { clientIp } = await import("../utils/clientIp.js");
    const env = { API_PROXY_SECRET: "s", RENDER: "true" };
    const ask = (headers, e = env) => clientIp({ headers, socket: { remoteAddress: "10.0.0.9" } }, e);
    const signed = (ip, options) => viaNetlify(ip, { secret: "s", ...options });
    const cloudflare = { "cf-connecting-ip": "192.0.2.7" };

    assert.equal(ask({ ...signed("203.0.113.5"), ...cloudflare }).ip, "203.0.113.5", "signed by Netlify");
    assert.equal(ask({ ...signed("203.0.113.5", { secret: "x" }), ...cloudflare }).ip, "192.0.2.7", "wrong secret");
    assert.equal(ask({ ...signed("203.0.113.5", { expiresIn: -60 }), ...cloudflare }).ip, "192.0.2.7", "expired");
    assert.equal(ask({ ...signed("203.0.113.5", { issuer: "me" }), ...cloudflare }).ip, "192.0.2.7", "other issuer");
    assert.equal(ask({ ...signed("203.0.113.5"), ...cloudflare }, { RENDER: "true" }).ip, "192.0.2.7", "no secret set");
    assert.equal(ask({ "x-nf-client-connection-ip": "203.0.113.5", ...cloudflare }).ip, "192.0.2.7", "unsigned");
    assert.equal(ask({ "x-forwarded-for": "203.0.113.5", ...cloudflare }).ip, "192.0.2.7", "X-Forwarded-For is ignored");
    assert.equal(ask(cloudflare, {}).ip, "10.0.0.9", "Cloudflare's header only counts on Render");
    assert.equal(ask(signed("203.0.113.5, 1.2.3.4")).ip, "10.0.0.9", "not a single address");
  });

  test("one IPv6 household counts as one visitor", async () => {
    const { ipBucket } = await import("../utils/clientIp.js");
    assert.equal(ipBucket("2001:db8:1:2:aaaa::1"), ipBucket("2001:db8:1:2:bbbb:1:2:3"));
    assert.equal(ipBucket("2001:0db8:0001:0002::1"), ipBucket("2001:db8:1:2::9"));
    assert.notEqual(ipBucket("2001:db8:1:2::1"), ipBucket("2001:db8:1:3::1"));
    assert.equal(ipBucket("::ffff:192.0.2.7"), "192.0.2.7");
    assert.equal(ipBucket("192.0.2.7"), "192.0.2.7");
  });
});

test("codes come from crypto.randomInt, not Math.random", () => {
  const source = readFileSync(new URL("../controllers/authController.js", import.meta.url), "utf8");
  assert.ok(source.includes("randomInt(100000, 1000000)"));
  assert.ok(!source.includes("Math.random"));
});
