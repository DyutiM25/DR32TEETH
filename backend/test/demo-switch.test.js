// DEMO_LOGIN_ENABLED=false turns the demo off, also for people already in it.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { startTestServer } from "./helpers/testServer.js";

let app;
before(async () => {
  app = await startTestServer({ port: 53988, env: { DEMO_LOGIN_ENABLED: "false" } });
});
after(() => app?.stop());

test("demo login is refused and creates nothing", async () => {
  const res = await app.call(null, "POST", "/auth/demo-login", { role: "patient" });
  assert.equal(res.status, 403);
  assert.equal(res.body.error, "The demo is turned off");
  assert.equal(res.cookie, undefined);
  assert.equal(await app.prisma.user.count({ where: { id: { startsWith: "demo-" } } }), 0);
});

test("a demo login from before it was turned off stops working", async () => {
  const user = await app.prisma.user.create({ data: { id: "demo-patient", email: "patient@demo.example" } });
  assert.equal((await app.call(user, "GET", "/auth/profile")).status, 401);
});

test("real accounts still work", async () => {
  const user = await app.createUser("real");
  assert.equal((await app.call(user, "GET", "/auth/profile")).status, 200);
});

test("the website is told to hide the buttons, and a failed email doesn't mention the demo", async () => {
  assert.equal((await app.call(null, "GET", "/health")).body.demoLogin, false);
  const res = await app.call(null, "POST", "/auth/send-otp", { email: "someone@example.test" });
  assert.equal(res.status, 503);
  assert.equal(res.body.error, "Couldn't send the code. Please try again later.");
});
