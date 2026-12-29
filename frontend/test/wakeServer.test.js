// Waiting for a sleeping server, with a fake clock and a fake server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWaker } from "../src/api/wakeServer.js";

const MINUTE = 60_000;

// Each check on a sleeping server takes 26 seconds, like Netlify's limit.
function setup({ awakeAfter = 0, checkTakes = 26_000 } = {}) {
  let time = 0;
  const seen = { checks: 0, states: [] };
  const waker = createWaker({
    now: () => time,
    sleep: async (ms) => { time += ms; },
    onState: (state) => { if (seen.states.at(-1) !== state) seen.states.push(state); },
    check: async () => {
      seen.checks++;
      if (time >= awakeAfter) return true;
      time += checkTakes;
      if (seen.checks % 2) throw new Error("504"); // failures and wrong answers both count as asleep
      return false;
    },
  });
  return { waker, seen, advance: (ms) => { time += ms; } };
}

test("server awake: one check and no message", async () => {
  const { waker, seen } = setup();
  await waker.ready();
  assert.equal(seen.checks, 1);
  assert.deepEqual(seen.states, ["awake"]);
});

test("server asleep for a minute: shows the message, tries again, then continues", async () => {
  const { waker, seen } = setup({ awakeAfter: MINUTE });
  await waker.ready();
  assert.equal(seen.checks, 4);
  assert.deepEqual(seen.states, ["waking", "awake"]);
});

test("ten requests at once share the same checks", async () => {
  const { waker, seen } = setup({ awakeAfter: MINUTE });
  await Promise.all(Array.from({ length: 10 }, () => waker.ready()));
  assert.equal(seen.checks, 4);
});

test("no new check while the server was used recently, but one after 10 quiet minutes", async () => {
  const { waker, seen, advance } = setup();
  await waker.ready();
  advance(9 * MINUTE);
  await waker.ready();
  assert.equal(seen.checks, 1);
  waker.answered();
  advance(9 * MINUTE);
  await waker.ready();
  assert.equal(seen.checks, 1);
  advance(2 * MINUTE);
  await waker.ready();
  assert.equal(seen.checks, 2);
});

test("a server that never wakes: gives up after 3 minutes, and the next request tries again", async () => {
  const { waker, seen, advance } = setup({ awakeAfter: 10 * MINUTE });
  await assert.rejects(waker.ready());
  assert.deepEqual(seen.states, ["waking", "failed"]);
  advance(10 * MINUTE);
  await waker.ready();
  assert.equal(seen.states.at(-1), "awake");
});

test("a check that is slow to answer also shows the message", async () => {
  const states = [];
  let answer;
  const waker = createWaker({ noticeAfterMs: 5, onState: (s) => states.push(s), check: () => new Promise((r) => { answer = r; }) });
  const ready = waker.ready();
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(states, ["waking"]);
  answer(true);
  await ready;
  assert.deepEqual(states, ["waking", "awake"]);
});
