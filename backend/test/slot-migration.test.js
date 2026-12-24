// Runs the real migration, with "prisma migrate deploy", on databases that
// already hold bookings. Each test gets its own temporary local database.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrismaClient } from "@prisma/client";
import { backendDir, testDatabaseUrl } from "./helpers/testServer.js";

const FIRST_MIGRATION = "20260408181957_init";
const INDEX = "appointment_active_slot_key";
const prefix = `slot_migration_${process.pid}`;
const databases = [];
let admin, oldPrismaDir;

const urlFor = (name) => {
  const url = new URL(testDatabaseUrl());
  url.pathname = `/${name}`;
  return url.href;
};

function prisma(url, ...args) {
  const run = spawnSync("npx", ["--no-install", "prisma", ...args], {
    cwd: backendDir,
    env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url },
    encoding: "utf8",
  });
  return { ok: run.status === 0, output: run.stdout + run.stderr };
}
const migrate = (url) => prisma(url, "migrate", "deploy");

async function createDatabase(name, template) {
  databases.push(name);
  await admin.$executeRawUnsafe(`CREATE DATABASE "${name}"${template ? ` TEMPLATE "${template}"` : ""}`);
  return urlFor(name);
}

before(async () => {
  admin = new PrismaClient({ datasourceUrl: testDatabaseUrl() });
  // A copy of the schema folder with only the first migration: the old database.
  oldPrismaDir = mkdtempSync(join(tmpdir(), "dr32-old-schema-"));
  mkdirSync(join(oldPrismaDir, "migrations"));
  for (const path of ["schema.prisma", "migrations/migration_lock.toml", `migrations/${FIRST_MIGRATION}`]) {
    cpSync(join(backendDir, "prisma", path), join(oldPrismaDir, path), { recursive: true });
  }
  const base = await createDatabase(`${prefix}_base_test`);
  const run = prisma(base, "migrate", "deploy", "--schema", join(oldPrismaDir, "schema.prisma"));
  assert.ok(run.ok, run.output);
});

after(async () => {
  for (const name of databases) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}"`);
  await admin?.$disconnect();
  if (oldPrismaDir) rmSync(oldPrismaDir, { recursive: true });
});

// rows: [id, startTime, status, minutes after the first booking]
async function withBookings(name, rows, check) {
  const url = await createDatabase(`${prefix}_${name}_test`, `${prefix}_base_test`);
  const db = new PrismaClient({ datasourceUrl: url });
  try {
    await db.user.createMany({
      data: ["doctor", "patient"].map((id) => ({ id, email: `${id}@example.test` })),
    });
    await db.appointment.createMany({
      data: rows.map(([id, startTime, status, minute = 0]) => ({
        id, startTime, status, doctorId: "doctor", patientId: "patient",
        appointmentDate: "2030-01-05", createdAt: new Date(Date.UTC(2029, 0, 1, 0, minute)),
      })),
    });
    const state = async () =>
      Object.fromEntries((await db.appointment.findMany()).map((a) => [a.id, `${a.startTime} ${a.status}`]));
    const hasIndex = async () =>
      (await db.$queryRaw`SELECT 1 FROM pg_indexes WHERE indexname = ${INDEX}`).length === 1;
    await check({ url, db, state, hasIndex });
  } finally {
    await db.$disconnect();
  }
}

describe("slot migration", () => {
  test("no duplicates: nothing changes except the new index", () =>
    withBookings("clean", [
      ["a", "09:00", "scheduled"],
      ["b", "09:30", "completed"],
      ["c", "09:00", "cancelled"],
    ], async ({ url, state, hasIndex }) => {
      const before = await state();
      const run = migrate(url);
      assert.ok(run.ok, run.output);
      assert.deepEqual(await state(), before);
      assert.ok(await hasIndex());
    }));

  test("scheduled duplicates: the earliest stays, the others are cancelled", () =>
    withBookings("scheduled", [
      ["third", "09:00", "scheduled", 3],
      ["first", "09:00", "scheduled", 1],
      ["second", "09:00", "scheduled", 2],
    ], async ({ url, state, hasIndex }) => {
      const run = migrate(url);
      assert.ok(run.ok, run.output);
      assert.deepEqual(await state(), {
        first: "09:00 scheduled", second: "09:00 cancelled", third: "09:00 cancelled",
      });
      assert.ok(await hasIndex());
    }));

  test("a visit that already started beats an earlier scheduled one", () =>
    withBookings("started", [
      ["early", "09:00", "scheduled", 1],
      ["done", "09:00", "completed", 2],
      ["hasnotes", "10:00", "scheduled", 2],
      ["nonotes", "10:00", "scheduled", 1],
    ], async ({ url, db, state }) => {
      // Marked "scheduled", but the doctor has already written notes for it.
      await db.consultation.create({
        data: { appointmentId: "hasnotes", doctorId: "doctor", patientId: "patient", diagnosis: "Fake" },
      });
      const run = migrate(url);
      assert.ok(run.ok, run.output);
      assert.deepEqual(await state(), {
        early: "09:00 cancelled", done: "09:00 completed",
        hasnotes: "10:00 scheduled", nonotes: "10:00 cancelled",
      });
    }));

  test("mixed time formats: converted first, so hidden duplicates are found", () =>
    withBookings("formats", [
      ["a", "9:00", "scheduled", 1],
      ["b", "09:00", "scheduled", 2],
      ["c", " 14:30 ", "scheduled", 3],
      ["d", "8:15", "cancelled", 4],
    ], async ({ url, state, hasIndex }) => {
      const run = migrate(url);
      assert.ok(run.ok, run.output);
      assert.deepEqual(await state(), {
        a: "09:00 scheduled", b: "09:00 cancelled", c: "14:30 scheduled", d: "08:15 cancelled",
      });
      assert.ok(await hasIndex());
    }));

  test("two completed visits in one slot: it stops, undoes everything, and can be retried", () =>
    withBookings("completed", [
      ["x", "09:00", "completed", 1],
      ["y", "9:00", "completed", 2],
      ["p", "10:00", "scheduled", 1],
      ["q", "10:00", "scheduled", 2],
    ], async ({ url, db, state, hasIndex }) => {
      const before = await state();
      const run = migrate(url);
      assert.equal(run.ok, false);
      assert.match(run.output, /more than one started or completed visit/);
      assert.match(run.output, /2030-01-05 09:00/);
      // Times were converted and p/q resolved before the stop. All of it is undone.
      assert.deepEqual(await state(), before);
      assert.equal(await hasIndex(), false);

      // The recovery steps: fix the data, clear the failed migration, try again.
      await db.appointment.update({ where: { id: "y" }, data: { startTime: "09:30" } });
      const [{ migration_name }] =
        await db.$queryRaw`SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NULL`;
      assert.ok(prisma(url, "migrate", "resolve", "--rolled-back", migration_name).ok);
      const retry = migrate(url);
      assert.ok(retry.ok, retry.output);
      assert.ok(await hasIndex());
    }));

  for (const [name, time] of [["hour", "25:00"], ["ampm", "9:00 PM"], ["word", "banana"]]) {
    test(`a time that can't be converted safely ("${time}"): it stops and undoes everything`, () =>
      withBookings(name, [["a", "9:00", "scheduled"], ["b", time, "scheduled"]], async ({ url, state, hasIndex }) => {
        const before = await state();
        const run = migrate(url);
        assert.equal(run.ok, false);
        assert.match(run.output, /can't be converted to HH:MM/);
        assert.ok(run.output.includes(time));
        assert.deepEqual(await state(), before);
        assert.equal(await hasIndex(), false);
      }));
  }
});
