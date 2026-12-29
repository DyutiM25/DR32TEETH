// Login codes and their limits, kept in Redis.
//
// Each step is one Lua script. Redis runs scripts one at a time, so a limit
// holds even when many requests arrive at the same moment.
import { randomInt } from "node:crypto";
import { clientIp, ipBucket } from "./clientIp.js";

const CODE_SECONDS = 5 * 60;
const MAX_WRONG_GUESSES = 5; // per code
const LIMIT_SECONDS = 60 * 60;
const LIMITS = {
  send: { email: 5, ip: 20 },
  guess: { email: 20, ip: 60 },
};

const codeKey = (email) => `otp:${email}`;
const wrongKey = (email) => `otpwrong:${email}`;

// Counts one attempt per key, unless one of them is used up. Then it counts
// nothing and returns the seconds left.
const COUNT_ATTEMPT = `
  for i, key in ipairs(KEYS) do
    if tonumber(redis.call('GET', key) or '0') >= tonumber(ARGV[i + 1]) then
      return math.max(redis.call('TTL', key), 1)
    end
  end
  for _, key in ipairs(KEYS) do
    if redis.call('INCR', key) == 1 then redis.call('EXPIRE', key, ARGV[1]) end
  end
  return 0`;

// Checks a guess. A right guess and the last wrong guess both delete the code.
const CHECK_CODE = `
  local code = redis.call('GET', KEYS[1])
  if not code then return 'missing' end
  if code == ARGV[1] then
    redis.call('DEL', KEYS[1], KEYS[2])
    return 'ok'
  end
  local wrong = redis.call('INCR', KEYS[2])
  redis.call('EXPIRE', KEYS[2], ARGV[3])
  if wrong >= tonumber(ARGV[2]) then
    redis.call('DEL', KEYS[1], KEYS[2])
    return 'locked'
  end
  return 'wrong'`;

const DELETE_IF_SAME = `
  if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1], KEYS[2]) end
  return 0`;

const run = (redis, script, keys, args) => redis.eval(script, { keys, arguments: args.map(String) });

// ".example" can never receive email. The demo and sample accounts use it, so
// refusing it here also means nobody can log in to them with a code.
export const isEmail = (email) =>
  typeof email === "string" &&
  email.length <= 254 &&
  /^[^\s@]+@[^\s@]+$/.test(email) &&
  !/\.example$/i.test(email);

// Returns 0 if the request may go on, or the seconds to wait.
export function countAttempt(redis, action, email, req) {
  const limit = LIMITS[action];
  const keys = [
    `limit:${action}:email:${email.toLowerCase()}`,
    `limit:${action}:ip:${ipBucket(clientIp(req).ip)}`,
  ];
  return run(redis, COUNT_ATTEMPT, keys, [LIMIT_SECONDS, limit.email, limit.ip]);
}

export async function createCode(redis, email) {
  const code = String(randomInt(100000, 1000000));
  await redis.multi().set(codeKey(email), code, { EX: CODE_SECONDS }).del(wrongKey(email)).exec();
  return code;
}

// "ok", "wrong", "locked" (too many wrong guesses) or "missing"
export const checkCode = (redis, email, guess) =>
  run(redis, CHECK_CODE, [codeKey(email), wrongKey(email)], [guess, MAX_WRONG_GUESSES, CODE_SECONDS]);

// Leaves a newer code alone
export const deleteCode = (redis, email, code) =>
  run(redis, DELETE_IF_SAME, [codeKey(email), wrongKey(email)], [code]);
