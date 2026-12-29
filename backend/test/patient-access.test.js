// Access-control tests for patient records.
//
// They start the real server and call it over HTTP against a local Postgres.
// All data is fake. Setup:
//   createdb dr32_test
//   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/dr32_test npm test
//
// WARNING: every test empties the database, so the setup below refuses to run
// unless the host is local and the database name ends in "_test".

import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import jwt from "jsonwebtoken";
import { PrismaClient } from "@prisma/client";
import { clinicToday } from "../utils/clinicTime.js";

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

function requireLocalUrl(name, value) {
  if (!value) throw new Error(`${name} is not set`);
  const url = new URL(value);
  // A "host" query parameter would override the host we are checking.
  if (!LOCAL_HOSTS.includes(url.hostname) || url.searchParams.has("host")) {
    throw new Error(`${name} must point to a local server`);
  }
  return url;
}

const DATABASE_URL = process.env.TEST_DATABASE_URL;
const REDIS_URL = process.env.TEST_REDIS_URL || "redis://127.0.0.1:6379";
if (!requireLocalUrl("TEST_DATABASE_URL", DATABASE_URL).pathname.endsWith("_test")) {
  throw new Error('The test database name must end in "_test"');
}
requireLocalUrl("TEST_REDIS_URL", REDIS_URL);

const PORT = process.env.TEST_PORT || "53998";
const API = `http://127.0.0.1:${PORT}/api`;
const JWT_SECRET = "test-only-secret";
const backendDir = fileURLToPath(new URL("..", import.meta.url));
const env = {
  ...process.env,
  DATABASE_URL,
  DIRECT_URL: DATABASE_URL,
  REDIS_URL,
  PORT,
  JWT_ACCESS_SECRET: JWT_SECRET,
  COOKIE_NAME: "token",
  NODE_ENV: "test",
  GOOGLE_APP_PASSWORD: "",
};

const prisma = new PrismaClient({ datasourceUrl: DATABASE_URL });
let server;
let serverLog = "";

before(async () => {
  execFileSync("npx", ["--no-install", "prisma", "migrate", "deploy"], { cwd: backendDir, env });
  server = spawn(process.execPath, ["server.js"], { cwd: backendDir, env });
  server.stdout.on("data", (chunk) => (serverLog += chunk));
  server.stderr.on("data", (chunk) => (serverLog += chunk));

  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) break;
    // Wait for our own server's log line, not just any reply on this port.
    if (serverLog.includes(`running on port ${PORT}`)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Server did not start:\n${serverLog}`);
});

after(async () => {
  server?.kill();
  await prisma.$disconnect();
});

// ---------- helpers ----------

const cookieFor = (user) => `token=${jwt.sign({ id: user.id, email: user.email }, JWT_SECRET)}`;

async function call(user, method, path, body) {
  const res = await fetch(API + path, {
    method,
    headers: { "content-type": "application/json", cookie: cookieFor(user) },
    body: body && JSON.stringify(body),
  });
  const isJson = res.headers.get("content-type")?.includes("json");
  return { status: res.status, body: isJson ? await res.json() : await res.text() };
}

const createUser = (name, data = {}) =>
  prisma.user.create({
    data: { email: `${name}@example.test`, firstName: name, lastName: "Fake", phone: "555-0100", ...data },
  });

const createAppointment = (patient, doctor, status = "scheduled", startTime = "10:00") =>
  prisma.appointment.create({
    data: {
      patientId: patient.id,
      doctorId: doctor.id,
      appointmentDate: clinicToday(),
      startTime,
      status,
    },
  });

const statusOf = async (appointment) =>
  (await prisma.appointment.findUnique({ where: { id: appointment.id } })).status;

const historyOf = (patient) => `/consultations/patient/${patient.id}/history`;

let alice, bob, admin, treatingDoctor, otherDoctor, pendingDoctor;
let visit, consultation, prescription, certificate;
let recordPaths;

beforeEach(async () => {
  await prisma.$executeRawUnsafe('TRUNCATE "user" CASCADE');

  alice = await createUser("alice");
  bob = await createUser("bob");
  admin = await createUser("admin", { role: "admin" });
  treatingDoctor = await createUser("treating", { role: "doctor" });
  otherDoctor = await createUser("other", { role: "doctor" });
  pendingDoctor = await createUser("pending", { role: "doctor", isApproved: false });

  visit = await createAppointment(alice, treatingDoctor, "completed", "09:00");
  consultation = await prisma.consultation.create({
    data: {
      appointmentId: visit.id,
      patientId: alice.id,
      doctorId: treatingDoctor.id,
      diagnosis: "Fake cavity",
    },
  });
  prescription = await prisma.prescription.create({
    data: { consultationId: consultation.id, medicines: [{ name: "Fakecillin" }] },
  });
  certificate = await prisma.medicalCertificate.create({
    data: {
      consultationId: consultation.id,
      reason: "Fake reason",
      validFrom: new Date("2026-01-01"),
      validTo: new Date("2026-01-02"),
    },
  });

  recordPaths = [
    `/consultations/appointment/${visit.id}`,
    `/prescriptions/${prescription.id}`,
    `/prescriptions/${prescription.id}/pdf`,
    `/certificates/${certificate.id}`,
    `/certificates/${certificate.id}/pdf`,
  ];
});

async function assertAll(user, paths, expected) {
  for (const path of paths) {
    const res = await call(user, "GET", path);
    assert.equal(res.status, expected, `GET ${path} as ${user.firstName}`);
  }
}

// ---------- tests ----------

describe("patients", () => {
  test("a patient can read their own records", async () => {
    await assertAll(alice, [...recordPaths, historyOf(alice)], 200);
  });

  test("a patient can't read another patient's records", async () => {
    await assertAll(bob, [...recordPaths, historyOf(alice)], 403);
  });

  test("a patient can't change another patient's data", async () => {
    const upcoming = await createAppointment(alice, treatingDoctor);
    const attempts = [
      ["PATCH", `/appointments/${upcoming.id}/status`, { status: "cancelled" }],
      ["POST", "/consultations", { appointmentId: upcoming.id, diagnosis: "x" }],
      ["PUT", `/consultations/${consultation.id}`, { diagnosis: "x" }],
      ["PATCH", `/consultations/${consultation.id}/complete`],
      ["POST", "/prescriptions", { consultationId: consultation.id, medicines: [{ name: "x" }] }],
      ["POST", "/certificates", { consultationId: consultation.id, reason: "x", validFrom: "2026-01-01", validTo: "2026-01-02" }],
    ];
    for (const [method, path, body] of attempts) {
      assert.equal((await call(bob, method, path, body)).status, 403, `${method} ${path}`);
    }
    assert.equal(await statusOf(upcoming), "scheduled");
  });

  test("a patient can't open the doctor's daily list", async () => {
    // Booking accepts any user id as the doctor, so Bob can appear as one here.
    await createAppointment(alice, bob);
    const res = await call(bob, "GET", "/appointments/today");
    assert.equal(res.status, 403);
    assert.ok(!JSON.stringify(res.body).includes(alice.phone));
  });
});

describe("approved doctors", () => {
  test("a doctor can read records of a patient they have an appointment with", async () => {
    await assertAll(treatingDoctor, [...recordPaths, historyOf(alice)], 200);
  });

  test("a doctor with an appointment sees the full history, including other doctors' visits", async () => {
    await createAppointment(alice, otherDoctor);
    const res = await call(otherDoctor, "GET", historyOf(alice));
    assert.equal(res.status, 200);
    assert.equal(res.body.consultations[0].diagnosis, "Fake cavity");
  });

  test("a doctor can't read the history of a patient they have no appointment with", async () => {
    await assertAll(otherDoctor, [historyOf(alice)], 403);
  });

  test("a doctor can't open single records from another doctor's visit", async () => {
    await assertAll(otherDoctor, recordPaths, 403);
  });

  test("a cancelled appointment doesn't give access to the history", async () => {
    await createAppointment(alice, otherDoctor, "cancelled");
    await assertAll(otherDoctor, [historyOf(alice)], 403);
  });

  test("a doctor sees their own daily list and appointments", async () => {
    const today = await call(treatingDoctor, "GET", "/appointments/today");
    assert.equal(today.body.appointments[0].patient.id, alice.id);
    const mine = await call(treatingDoctor, "GET", "/appointments/my-appointments");
    assert.equal(mine.body.appointments[0].patient.id, alice.id);
  });
});

describe("cancelled and completed appointments", () => {
  test("a doctor can't reopen a cancelled appointment by changing its status", async () => {
    const cancelled = await createAppointment(alice, otherDoctor, "cancelled");
    for (const status of ["scheduled", "in_progress", "completed"]) {
      const res = await call(otherDoctor, "PATCH", `/appointments/${cancelled.id}/status`, { status });
      assert.equal(res.status, 409, status);
    }
    assert.equal(await statusOf(cancelled), "cancelled");
  });

  test("a doctor can't reopen a cancelled appointment by starting a consultation", async () => {
    const cancelled = await createAppointment(alice, otherDoctor, "cancelled");
    const res = await call(otherDoctor, "POST", "/consultations", {
      appointmentId: cancelled.id,
      diagnosis: "x",
    });
    assert.equal(res.status, 409);
    assert.equal(await statusOf(cancelled), "cancelled");
    assert.equal(await prisma.consultation.count({ where: { appointmentId: cancelled.id } }), 0);
  });

  test("a doctor can't reopen a cancelled appointment by completing its consultation", async () => {
    await prisma.appointment.update({ where: { id: visit.id }, data: { status: "cancelled" } });
    const res = await call(treatingDoctor, "PATCH", `/consultations/${consultation.id}/complete`);
    assert.equal(res.status, 409);
    assert.equal(await statusOf(visit), "cancelled");
  });

  test("a completed appointment can't be cancelled, and the treating doctor keeps access", async () => {
    for (const user of [alice, treatingDoctor]) {
      const res = await call(user, "PATCH", `/appointments/${visit.id}/status`, { status: "cancelled" });
      assert.equal(res.status, 409, user.firstName);
    }
    assert.equal(await statusOf(visit), "completed");
    await assertAll(treatingDoctor, [...recordPaths, historyOf(alice)], 200);
  });

  test("a completed appointment can't be cancelled in two steps", async () => {
    for (const status of ["scheduled", "in_progress"]) {
      const res = await call(alice, "PATCH", `/appointments/${visit.id}/status`, { status });
      assert.equal(res.status, 409, status);
    }
    assert.equal(await statusOf(visit), "completed");
  });

  test("normal changes still work: patient cancels, doctor consults and completes", async () => {
    const toCancel = await createAppointment(alice, treatingDoctor);
    const cancel = await call(alice, "PATCH", `/appointments/${toCancel.id}/status`, { status: "cancelled" });
    assert.equal(cancel.status, 200);
    assert.equal(cancel.body.appointment.status, "cancelled");

    const toTreat = await createAppointment(bob, treatingDoctor);
    const started = await call(treatingDoctor, "POST", "/consultations", {
      appointmentId: toTreat.id,
      diagnosis: "Fake checkup",
    });
    assert.equal(started.status, 201);
    assert.equal(await statusOf(toTreat), "in_progress");
    const done = await call(treatingDoctor, "PATCH", `/consultations/${started.body.consultation.id}/complete`);
    assert.equal(done.status, 200);
    assert.equal(await statusOf(toTreat), "completed");
  });
});

describe("pending doctors", () => {
  test("registering as a doctor gives no access until an admin approves", async () => {
    await createAppointment(alice, bob);
    const registered = await call(bob, "POST", "/auth/register-doctor", {
      specialization: "x",
      qualification: "x",
      licenseNumber: "x",
    });
    assert.equal(registered.status, 200);
    await assertAll(bob, [historyOf(alice), "/appointments/today"], 403);

    assert.equal((await call(admin, "PATCH", `/admin/doctors/${bob.id}/approve`)).status, 200);
    await assertAll(bob, [historyOf(alice), "/appointments/today"], 200);
  });

  test("a pending doctor can't read history, even with an appointment", async () => {
    await createAppointment(alice, pendingDoctor);
    await assertAll(pendingDoctor, [historyOf(alice)], 403);
  });

  test("a pending doctor can't open the daily list", async () => {
    await createAppointment(alice, pendingDoctor);
    await assertAll(pendingDoctor, ["/appointments/today"], 403);
  });

  test("a pending doctor's appointment list has only their own bookings as a patient", async () => {
    await createAppointment(alice, pendingDoctor);
    const own = await createAppointment(pendingDoctor, treatingDoctor);
    const res = await call(pendingDoctor, "GET", "/appointments/my-appointments");
    assert.deepEqual(res.body.appointments.map((a) => a.id), [own.id]);
  });

  test("a pending doctor can't change an appointment's status", async () => {
    const appointment = await createAppointment(alice, pendingDoctor);
    const res = await call(pendingDoctor, "PATCH", `/appointments/${appointment.id}/status`, { status: "completed" });
    assert.equal(res.status, 403);
    assert.equal(await statusOf(appointment), "scheduled");
  });

  test("a pending doctor can still read their own records as a patient", async () => {
    await assertAll(pendingDoctor, [historyOf(pendingDoctor)], 200);
  });
});

// The doctor's login cookie stays valid here. Only the database changes.
const removals = {
  "isApproved set to false": () =>
    prisma.user.update({ where: { id: treatingDoctor.id }, data: { isApproved: false } }),
  "admin uses the reject endpoint": async () => {
    const res = await call(admin, "PATCH", `/admin/doctors/${treatingDoctor.id}/reject`);
    assert.equal(res.status, 200);
  },
};

for (const [how, removeApproval] of Object.entries(removals)) {
  describe(`approval removed while logged in (${how})`, () => {
    let upcoming;
    beforeEach(async () => {
      upcoming = await createAppointment(alice, treatingDoctor);
      await assertAll(treatingDoctor, [historyOf(alice)], 200);
      await removeApproval();
    });

    test("loses patient history", () => assertAll(treatingDoctor, [historyOf(alice)], 403));

    test("loses consultation by appointment", () =>
      assertAll(treatingDoctor, [`/consultations/appointment/${visit.id}`], 403));

    test("loses prescription and its PDF", () =>
      assertAll(treatingDoctor, [`/prescriptions/${prescription.id}`, `/prescriptions/${prescription.id}/pdf`], 403));

    test("loses certificate and its PDF", () =>
      assertAll(treatingDoctor, [`/certificates/${certificate.id}`, `/certificates/${certificate.id}/pdf`], 403));

    test("loses the daily list", () => assertAll(treatingDoctor, ["/appointments/today"], 403));

    test("no longer sees patients in the appointment list", async () => {
      const res = await call(treatingDoctor, "GET", "/appointments/my-appointments");
      assert.deepEqual(res.body.appointments, []);
    });

    test("can't change appointments or write records", async () => {
      const attempts = [
        ["PATCH", `/appointments/${upcoming.id}/status`, { status: "cancelled" }],
        ["POST", "/consultations", { appointmentId: upcoming.id, diagnosis: "x" }],
        ["PUT", `/consultations/${consultation.id}`, { diagnosis: "x" }],
        ["POST", "/prescriptions", { consultationId: consultation.id, medicines: [{ name: "x" }] }],
      ];
      for (const [method, path, body] of attempts) {
        assert.equal((await call(treatingDoctor, method, path, body)).status, 403, `${method} ${path}`);
      }
      assert.equal(await statusOf(upcoming), "scheduled");
    });
  });
}

describe("roles can't be changed through the request", () => {
  const forged = { role: "admin", isApproved: true, id: "someone-else" };

  test("profile update ignores role and approval", async () => {
    for (const role of ["admin", "doctor"]) {
      const res = await call(bob, "PUT", "/auth/profile", { ...forged, role, firstName: "Bobby" });
      assert.equal(res.status, 200);
      assert.equal((await prisma.user.findUnique({ where: { id: bob.id } })).role, "patient");
    }
    await call(pendingDoctor, "PUT", "/auth/profile", forged);
    assert.equal((await prisma.user.findUnique({ where: { id: pendingDoctor.id } })).isApproved, false);
  });

  test("doctor registration ignores role and approval", async () => {
    await call(bob, "POST", "/auth/register-doctor", {
      ...forged,
      specialization: "x",
      qualification: "x",
      licenseNumber: "x",
    });
    const user = await prisma.user.findUnique({ where: { id: bob.id } });
    assert.equal(user.role, "doctor");
    assert.equal(user.isApproved, false);
  });

  test("a role inside the login token is ignored", async () => {
    const token = jwt.sign({ id: bob.id, email: bob.email, role: "admin", isApproved: true }, JWT_SECRET);
    for (const path of ["/admin/users", historyOf(alice)]) {
      const res = await fetch(API + path, { headers: { cookie: `token=${token}` } });
      assert.equal(res.status, 403, path);
    }
  });

  test("only an admin can approve doctors", async () => {
    for (const user of [bob, pendingDoctor, treatingDoctor]) {
      const res = await call(user, "PATCH", `/admin/doctors/${pendingDoctor.id}/approve`);
      assert.equal(res.status, 403, user.firstName);
    }
  });

  test("an admin can't turn themselves into a doctor", async () => {
    const res = await call(admin, "POST", "/auth/register-doctor", {
      specialization: "x",
      qualification: "x",
      licenseNumber: "x",
    });
    assert.equal(res.status, 403);
    assert.equal((await prisma.user.findUnique({ where: { id: admin.id } })).role, "admin");
  });
});

describe("admins and signed-out visitors", () => {
  test("an admin can read patient records", async () => {
    await assertAll(admin, [...recordPaths, historyOf(alice)], 200);
  });

  test("signed-out visitors get nothing", async () => {
    for (const path of [...recordPaths, historyOf(alice), "/appointments/today"]) {
      assert.equal((await fetch(API + path)).status, 401, path);
    }
  });
});
