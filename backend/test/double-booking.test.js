// Booking tests: one slot, one patient. Setup is described in
// patient-access.test.js. The server really runs and really gets raced.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { count, startTestServer } from "./helpers/testServer.js";

const PATIENTS = 50;
const DATE = "2099-01-05";
const TAKEN = "This slot was just taken. Please choose another time.";
const YOURS = "You already booked this slot";

let app, patients, alice, bob, doctor, otherDoctor;

before(async () => {
  app = await startTestServer({ port: 53995 });
});
after(() => app?.stop());

beforeEach(async () => {
  await app.clearData();
  doctor = await app.createUser("doctor", { role: "doctor" });
  otherDoctor = await app.createUser("other-doctor", { role: "doctor" });
  patients = await Promise.all(Array.from({ length: PATIENTS }, (_, i) => app.createUser(`patient${i}`)));
  [alice, bob] = patients;
});

const book = (patient, changes = {}) =>
  app.call(patient, "POST", "/appointments/book", {
    doctorId: doctor.id,
    appointmentDate: DATE,
    startTime: "09:00",
    ...changes,
  });
const setStatus = (user, appointment, status) =>
  app.call(user, "PATCH", `/appointments/${appointment.id}/status`, { status });
const slots = async () =>
  (await app.call(alice, "GET", `/appointments/available-slots?doctorId=${doctor.id}&date=${DATE}`)).body.availableSlots;
const activeBookings = () => app.prisma.appointment.count({ where: { status: { not: "cancelled" } } });

describe("one slot, one booking", () => {
  test("50 patients request one slot at once: exactly 1 succeeds, 49 get a 409", async () => {
    const results = await Promise.all(patients.map((p) => book(p)));
    assert.equal(count(results, 201), 1);
    assert.equal(count(results, 409), PATIENTS - 1);
    assert.ok(results.filter((r) => r.status === 409).every((r) => r.body.message === TAKEN && r.body.code === "SLOT_TAKEN"));
    assert.equal(await activeBookings(), 1);
  });

  test("one patient sends the same booking 10 times at once: 1 succeeds, the rest say it's theirs", async () => {
    const results = await Promise.all(Array.from({ length: 10 }, () => book(alice)));
    assert.equal(count(results, 201), 1);
    assert.equal(results.filter((r) => r.status === 409 && r.body.message === YOURS).length, 9);
  });

  test("different doctors can be booked at the same time", async () => {
    const results = await Promise.all([book(alice), book(bob, { doctorId: otherDoctor.id })]);
    assert.deepEqual(results.map((r) => r.status), [201, 201]);
  });

  test("different slots with one doctor can be booked at the same time", async () => {
    const results = await Promise.all([book(alice), book(bob, { startTime: "09:30" })]);
    assert.deepEqual(results.map((r) => r.status), [201, 201]);
  });
});

describe("clear messages", () => {
  test("another patient's slot says it was taken", async () => {
    await book(alice);
    const res = await book(bob);
    assert.equal(res.status, 409);
    assert.equal(res.body.message, TAKEN);
    assert.equal(res.body.code, "SLOT_TAKEN");
  });

  test("your own slot says you already booked it", async () => {
    await book(alice);
    const res = await book(alice);
    assert.equal(res.status, 409);
    assert.equal(res.body.message, YOURS);
    assert.equal(res.body.code, "ALREADY_BOOKED");
  });

  test("a foreign key error isn't reported as a taken slot", async () => {
    const res = await book(alice, { doctorId: "no-such-doctor" });
    assert.equal(res.status, 500);
  });

  test("a different unique index isn't reported as a taken slot", async () => {
    await app.prisma.$executeRawUnsafe('CREATE UNIQUE INDEX unrelated_test_key ON appointment (reason)');
    try {
      assert.equal((await book(alice, { reason: "same" })).status, 201);
      const res = await book(bob, { startTime: "09:30", reason: "same" });
      assert.equal(res.status, 500);
    } finally {
      await app.prisma.$executeRawUnsafe("DROP INDEX unrelated_test_key");
    }
  });
});

describe("cancelled and completed slots", () => {
  test("a cancelled slot can be rebooked, but only once", async () => {
    const first = (await book(alice)).body.appointment;
    assert.ok(!(await slots()).includes("09:00"));
    assert.equal((await setStatus(alice, first, "cancelled")).status, 200);
    assert.ok((await slots()).includes("09:00"));

    const results = await Promise.all(patients.map((p) => book(p)));
    assert.equal(count(results, 201), 1);
    assert.equal(count(results, 409), PATIENTS - 1);
  });

  test("a patient can't reopen a cancelled booking once someone else has the slot", async () => {
    const first = (await book(alice)).body.appointment;
    await setStatus(alice, first, "cancelled");
    assert.equal((await book(bob)).status, 201);

    const res = await setStatus(alice, first, "scheduled");
    assert.equal(res.status, 409);
    assert.equal(res.body.message, TAKEN);
    assert.equal(await activeBookings(), 1);
  });

  test("a patient can reopen a cancelled booking if the slot is still free", async () => {
    const first = (await book(alice)).body.appointment;
    await setStatus(alice, first, "cancelled");
    assert.equal((await setStatus(alice, first, "scheduled")).status, 200);
  });

  test("a completed visit still holds its slot", async () => {
    const visit = (await book(alice)).body.appointment;
    await app.prisma.appointment.update({ where: { id: visit.id }, data: { status: "completed" } });
    assert.ok(!(await slots()).includes("09:00"));
    assert.equal((await book(bob)).status, 409);
  });
});

describe("only real, future slots", () => {
  test("times that aren't on the schedule are rejected", async () => {
    for (const startTime of ["9:00", "09:15", "09:00 ", "17:00", "25:99", ["09:00"]]) {
      assert.equal((await book(alice, { startTime })).status, 400, JSON.stringify(startTime));
    }
    assert.equal(await activeBookings(), 0);
  });

  test("invalid dates are rejected", async () => {
    for (const appointmentDate of ["banana", "2099-1-5", "2099-02-30", "2099-01-05T00:00", ["2099-01-05"]]) {
      assert.equal((await book(alice, { appointmentDate })).status, 400, JSON.stringify(appointmentDate));
    }
  });

  test("past slots can't be booked, listed or reopened", async () => {
    const past = "2020-01-06";
    const res = await book(alice, { appointmentDate: past });
    assert.equal(res.status, 400);
    assert.equal(res.body.message, "This time has already passed. Please choose another.");

    const list = await app.call(alice, "GET", `/appointments/available-slots?doctorId=${doctor.id}&date=${past}`);
    assert.deepEqual(list.body.availableSlots, []);

    const old = await app.prisma.appointment.create({
      data: { patientId: alice.id, doctorId: doctor.id, appointmentDate: past, startTime: "09:00", status: "cancelled" },
    });
    assert.equal((await setStatus(alice, old, "scheduled")).status, 400);
  });

  test("'past' is judged by the clinic's clock, not the server's", async () => {
    const { isPastSlot } = await import("../utils/clinicTime.js");
    // 20:00 UTC on 5 January is 01:30 on 6 January in Hyderabad.
    const now = new Date("2030-01-05T20:00:00Z");
    const india = "Asia/Kolkata";
    assert.equal(isPastSlot("2030-01-05", "16:30", now, india), true);
    assert.equal(isPastSlot("2030-01-06", "09:00", now, india), false);
    // The same moment is still 15:00 on 5 January in New York.
    assert.equal(isPastSlot("2030-01-05", "16:30", now, "America/New_York"), false);
    // A slot is gone once it starts. 03:30 UTC is 09:00 in Hyderabad.
    assert.equal(isPastSlot("2030-01-05", "09:00", new Date("2030-01-05T03:30:00Z"), india), true);
    assert.equal(isPastSlot("2030-01-05", "09:00", new Date("2030-01-05T03:29:00Z"), india), false);
  });
});
