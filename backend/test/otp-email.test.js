// Login codes by email, with Brevo replaced by a local fake. The fake decides
// what to do from the address: ok@, refuse@, hang@ or drop@.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createClient } from "redis";
import { startTestServer } from "./helpers/testServer.js";

const FAILED = "Couldn't send the code, try the demo login";
const sent = []; // every request the fake received
let app, fake, redis;

before(async () => {
  fake = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const to = body.to[0].email;
    sent.push({ to, body, key: req.headers["api-key"] });

    if (to.startsWith("hang")) return; // never answers
    if (to.startsWith("drop")) return req.socket.destroy();
    const refused = to.startsWith("refuse") || (to.startsWith("later") && sent.filter((s) => s.to === to).length > 1);
    res.writeHead(refused ? 401 : 201, { "content-type": "application/json" });
    res.end(JSON.stringify(refused ? { code: "unauthorized" } : { messageId: "fake" }));
  });
  await new Promise((resolve) => fake.listen(0, "127.0.0.1", resolve));

  app = await startTestServer({
    port: 53992,
    nodeArgs: ["--import", new URL("./helpers/redirectEmail.js", import.meta.url).href],
    env: {
      FAKE_EMAIL_URL: `http://127.0.0.1:${fake.address().port}/`,
      BREVO_API_KEY: "fake-key",
      EMAIL_FROM: "clinic@example.test",
    },
  });
  redis = await createClient({ url: process.env.TEST_REDIS_URL || "redis://127.0.0.1:6379" }).connect();
});

after(async () => {
  for (const { to } of sent) await redis?.del(`otp:${to}`);
  await redis?.close();
  fake?.closeAllConnections();
  fake?.close();
  await app?.stop();
});

const send = (email) => app.call(null, "POST", "/auth/send-otp", { email });
const verify = (email, otp) => app.call(null, "POST", "/auth/verify-otp", { email, otp });
const codeSentTo = (email) =>
  sent.findLast((s) => s.to === email).body.htmlContent.match(/\d{6}/)[0];
const savedCode = (email) => redis.get(`otp:${email}`);

describe("login codes by email", { concurrency: true }, () => {
  test("a sent code logs the user in", async () => {
    const email = "ok@example.test";
    assert.equal((await send(email)).status, 200);

    const { key, body } = sent.find((s) => s.to === email);
    assert.equal(key, "fake-key");
    assert.equal(body.sender.email, "clinic@example.test");

    const login = await verify(email, codeSentTo(email));
    assert.equal(login.status, 200);
    assert.ok(login.cookie.startsWith("token="));
  });

  test("no answer: it gives up after 10 seconds and deletes the code", async () => {
    const email = "hang@example.test";
    const start = Date.now();
    const request = send(email);
    while (!sent.some((s) => s.to === email)) await new Promise((r) => setTimeout(r, 20));
    assert.ok(await savedCode(email), "the code is saved while sending");

    const res = await request;
    const seconds = (Date.now() - start) / 1000;
    assert.ok(seconds > 9.5 && seconds < 12, `took ${seconds} seconds`);
    assert.equal(res.status, 503);
    assert.equal(res.body.error, FAILED);
    assert.equal(await savedCode(email), null);
    assert.equal((await verify(email, codeSentTo(email))).status, 400);
  });

  for (const [name, email] of [["Brevo refuses the email", "refuse@example.test"], ["the connection drops", "drop@example.test"]]) {
    test(`${name}: clear message, and the code is deleted`, async () => {
      const res = await send(email);
      assert.equal(res.status, 503);
      assert.equal(res.body.error, FAILED);
      assert.equal(await savedCode(email), null);
      assert.equal((await verify(email, codeSentTo(email))).status, 400);
      assert.ok(!app.getLog().includes(codeSentTo(email)), "the code is not logged");
    });
  }

  test("a failed send doesn't delete a newer code", async () => {
    const email = "hang-newer@example.test";
    const request = send(email);
    while (!sent.some((s) => s.to === email)) await new Promise((r) => setTimeout(r, 20));
    await redis.set(`otp:${email}`, "123456", { EX: 60 }); // the user asked again and this one arrived
    assert.equal((await request).status, 503);
    assert.equal(await savedCode(email), "123456");
  });

  test("a failed resend also removes the earlier code", async () => {
    const email = "later@example.test";
    assert.equal((await send(email)).status, 200);
    assert.equal((await send(email)).status, 503);
    assert.equal(await savedCode(email), null);
  });
});
