// Starts the real server against a local test database. Used by the booking
// tests and scripts/booking-race.js. All data is fake.
//
// WARNING: this empties the database, so it refuses to run unless the host is
// local and the database name ends in "_test".
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import jwt from "jsonwebtoken";
import { createClient } from "redis";
import { PrismaClient } from "@prisma/client";

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];
const JWT_SECRET = "test-only-secret";
const PROXY_SECRET = "test-only-proxy-secret";
export const backendDir = fileURLToPath(new URL("../..", import.meta.url));

function requireLocalUrl(name, value) {
  if (!value) throw new Error(`${name} is not set`);
  const url = new URL(value);
  // A "host" query parameter would override the host we are checking.
  if (!LOCAL_HOSTS.includes(url.hostname) || url.searchParams.has("host")) {
    throw new Error(`${name} must point to a local server`);
  }
  return url;
}

export function testDatabaseUrl() {
  const value = process.env.TEST_DATABASE_URL;
  if (!requireLocalUrl("TEST_DATABASE_URL", value).pathname.endsWith("_test")) {
    throw new Error('The test database name must end in "_test"');
  }
  return value;
}

// Pick a port below 32768. Linux gives out higher ones at random to ordinary
// connections, so a test server there sometimes finds its port already taken.
export async function startTestServer({ port, env: extraEnv = {}, nodeArgs = [] }) {
  const databaseUrl = testDatabaseUrl();
  const redisUrl = process.env.TEST_REDIS_URL || "redis://127.0.0.1:6379";
  requireLocalUrl("TEST_REDIS_URL", redisUrl);

  const env = {
    ...process.env,
    DATABASE_URL: databaseUrl,
    DIRECT_URL: databaseUrl,
    REDIS_URL: redisUrl,
    PORT: String(port),
    JWT_ACCESS_SECRET: JWT_SECRET,
    COOKIE_NAME: "token",
    NODE_ENV: "test",
    // Blank, so a key in backend/.env can never send a real email from a test
    API_PROXY_SECRET: PROXY_SECRET,
    BREVO_API_KEY: "",
    EMAIL_FROM: "",
    ...extraEnv,
  };
  const prisma = new PrismaClient({ datasourceUrl: databaseUrl });

  const clearData = async () => {
    const [{ exists }] = await prisma.$queryRaw`SELECT to_regclass('"user"') IS NOT NULL AS exists`;
    if (exists) await prisma.$executeRawUnsafe('TRUNCATE "user" CASCADE');
  };

  // Attempts are counted for an hour, so start each run with empty counters
  const redis = await createClient({ url: redisUrl }).connect();
  for await (const keys of redis.scanIterator({ MATCH: "limit:*" })) if (keys.length) await redis.del(keys);
  await redis.close();

  await clearData();
  execFileSync("npx", ["--no-install", "prisma", "migrate", "deploy"], { cwd: backendDir, env });

  const server = spawn(process.execPath, [...nodeArgs, "server.js"], { cwd: backendDir, env });
  let log = "";
  server.stdout.on("data", (chunk) => (log += chunk));
  server.stderr.on("data", (chunk) => (log += chunk));

  const stop = async () => {
    server.kill();
    await clearData();
    await prisma.$disconnect();
  };

  for (let i = 0; !log.includes(`running on port ${port}`); i++) {
    if (i === 100 || server.exitCode !== null) {
      await stop();
      throw new Error(`Server did not start:\n${log}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  const call = async (user, method, path, body, headers) => {
    // user: a database user, { cookie } from an earlier login, or null if signed out
    const cookie = user && (user.cookie ?? `token=${jwt.sign({ id: user.id, email: user.email }, JWT_SECRET)}`);
    const res = await fetch(`http://127.0.0.1:${port}/api${path}`, {
      method,
      headers: { "content-type": "application/json", ...(cookie && { cookie }), ...headers },
      body: body && JSON.stringify(body),
    });
    return {
      status: res.status,
      body: await res.json(),
      cookie: res.headers.getSetCookie()[0]?.split(";")[0],
    };
  };

  const raw = (path, options) => fetch(`http://127.0.0.1:${port}/api${path}`, options);

  const createUser = (name, data = {}) =>
    prisma.user.create({ data: { email: `${name}@example.test`, firstName: name, ...data } });

  return { prisma, call, raw, createUser, clearData, stop, getLog: () => log };
}

// The headers Netlify adds when it forwards a visitor's request
export const viaNetlify = (ip, { secret = PROXY_SECRET, ...options } = {}) => ({
  "x-nf-client-connection-ip": ip,
  "x-nf-sign": jwt.sign({}, secret, { issuer: "netlify", expiresIn: 60, ...options }),
});

export const count = (results, status) => results.filter((r) => r.status === status).length;
