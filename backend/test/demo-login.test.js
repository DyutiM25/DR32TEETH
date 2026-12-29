// Demo login: fake accounts, kept apart from real users, reset once a day.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { startTestServer } from "./helpers/testServer.js";
import { clinicToday } from "../utils/clinicTime.js";

const FUTURE = { appointmentDate: "2099-01-05", startTime: "09:00" };
let app, realPatient, realDoctor;

before(async () => {
  app = await startTestServer({ port: 53993 });
});
after(() => app?.stop());
beforeEach(async () => {
  await app.clearData();
  realPatient = await app.createUser("real-patient");
  realDoctor = await app.createUser("real-doctor", { role: "doctor" });
});

const demo = (role) => app.call(null, "POST", "/auth/demo-login", { role });
const book = (user, doctorId, slot = FUTURE) => app.call(user, "POST", "/appointments/book", { doctorId, ...slot });

describe("demo login", () => {
  test("the patient demo opens an account with visits, a prescription and a certificate", async () => {
    const login = await demo("patient");
    assert.equal(login.status, 200);
    assert.equal(login.body.user.role, "patient");

    const { appointments } = (await app.call(login, "GET", "/appointments/my-appointments")).body;
    assert.ok(appointments.some((a) => a.status === "completed"));
    assert.ok(appointments.some((a) => a.status === "scheduled" && a.appointmentDate > clinicToday()));
    assert.ok((await app.call(login, "GET", "/consultations/my-history")).status === 200);
    assert.ok((await app.call(login, "GET", "/prescriptions/my/all")).body.prescriptions.length > 0);
    assert.ok((await app.call(login, "GET", "/certificates/my/all")).body.certificates.length > 0);
  });

  test("the doctor demo has a busy day and can treat a patient", async () => {
    const login = await demo("doctor");
    const { appointments } = (await app.call(login, "GET", "/appointments/today")).body;
    assert.equal(appointments.length, 6);
    assert.equal((await app.call(login, "GET", "/consultations/doctor-stats")).body.stats.todayAppointments, 6);

    const next = appointments.find((a) => a.status === "scheduled");
    const started = await app.call(login, "POST", "/consultations", { appointmentId: next.id, diagnosis: "Fake" });
    assert.equal(started.status, 201);
  });

  test("there is no demo admin, and other roles are refused", async () => {
    for (const role of ["admin", "demo-doctor", realDoctor.id, "__proto__", ["doctor"], undefined]) {
      const res = await demo(role);
      assert.equal(res.status, 400, String(role));
      assert.equal(res.cookie, undefined);
    }
  });

  test("ten first logins at once all work and create the data once", async () => {
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => demo(i % 2 ? "patient" : "doctor")));
    assert.deepEqual(results.map((r) => r.status), Array(10).fill(200));
    assert.equal(await app.prisma.appointment.count(), 15);
  });
});

describe("demo and real accounts are kept apart", () => {
  test("each sees only its own kind of doctor", async () => {
    const login = await demo("patient");
    const ids = async (user) => (await app.call(user, "GET", "/appointments/doctors")).body.doctors.map((d) => d.id).sort();
    assert.deepEqual(await ids(login), ["demo-doctor", "demo-doctor-2"]);
    assert.deepEqual(await ids(realPatient), [realDoctor.id]);
  });

  test("neither can book the other's doctors", async () => {
    const login = await demo("patient");
    assert.equal((await book(login, realDoctor.id)).status, 400);
    assert.equal((await book(realPatient, "demo-doctor")).status, 400);
    assert.equal((await book(login, "demo-doctor")).status, 201);
    assert.equal((await book(realPatient, realDoctor.id)).status, 201);
  });

  test("the demo doctor can't open a real patient's records or the admin pages", async () => {
    await book(realPatient, realDoctor.id);
    const login = await demo("doctor");
    assert.equal((await app.call(login, "GET", `/consultations/patient/${realPatient.id}/history`)).status, 403);
    assert.equal((await app.call(login, "GET", "/admin/users")).status, 403);
  });

  test("demo profiles can't be changed", async () => {
    const login = await demo("patient");
    assert.equal((await app.call(login, "PUT", "/auth/profile", { firstName: "Changed" })).status, 403);
    const doctor = { specialization: "x", qualification: "x", licenseNumber: "x" };
    assert.equal((await app.call(login, "POST", "/auth/register-doctor", doctor)).status, 403);
  });
});

describe("daily reset", () => {
  test("a login on a new day removes what visitors added and leaves real data alone", async () => {
    const login = await demo("patient");
    const added = (await book(login, "demo-doctor")).body.appointment;
    const real = (await book(realPatient, realDoctor.id)).body.appointment;
    const exists = async (row) => (await app.prisma.appointment.count({ where: { id: row.id } })) === 1;

    await demo("patient");
    assert.ok(await exists(added), "same day: kept");

    const twoDaysAgo = new Date(Date.now() - 48 * 3600 * 1000);
    await app.prisma.$executeRaw`UPDATE "user" SET "updatedAt" = ${twoDaysAgo} WHERE id = 'demo-doctor'`;
    await demo("patient");
    assert.equal(await exists(added), false, "new day: removed");
    assert.ok(await exists(real), "real booking: untouched");
    assert.equal((await app.call(realPatient, "GET", "/auth/profile")).body.user.firstName, "real-patient");
  });

  const pretendItIsTomorrow = async () => {
    const twoDaysAgo = new Date(Date.now() - 48 * 3600 * 1000);
    await app.prisma.$executeRaw`UPDATE "user" SET "updatedAt" = ${twoDaysAgo} WHERE id = 'demo-doctor'`;
  };

  test("two people logging in at the same moment on a new day both get in, and the data is built once", async () => {
    await book(await demo("patient"), "demo-doctor");
    await pretendItIsTomorrow();
    const results = await Promise.all([demo("patient"), demo("doctor")]);
    assert.deepEqual(results.map((r) => r.status), [200, 200]);
    assert.equal(await app.prisma.appointment.count(), 15);
  });

  test("someone still logged in from yesterday can't read yesterday's text", async () => {
    const SECRET = "typed by an earlier visitor";
    const doctor = await demo("doctor");
    const patient = await demo("patient");
    await app.call(patient, "POST", "/appointments/book", { doctorId: "demo-doctor", ...FUTURE, reason: SECRET });
    const { appointments } = (await app.call(doctor, "GET", "/appointments/today")).body;
    const visit = appointments.find((a) => a.patient.id === "demo-patient");
    const { consultation } = (await app.call(doctor, "POST", "/consultations", {
      appointmentId: visit.id, diagnosis: SECRET, symptoms: SECRET, notes: SECRET, treatmentPlan: SECRET, vitalBP: SECRET,
    })).body;
    const medicines = [{ name: SECRET, dosage: SECRET }];
    assert.equal((await app.call(doctor, "POST", "/prescriptions", { consultationId: consultation.id, medicines, additionalNotes: SECRET })).status, 201);
    assert.equal((await app.call(doctor, "POST", "/certificates", {
      consultationId: consultation.id, reason: SECRET, validFrom: "2030-01-01", validTo: "2030-01-02", additionalNotes: SECRET,
    })).status, 201);

    const pages = async () => JSON.stringify(await Promise.all(
      ["/appointments/my-appointments", "/consultations/my-history", "/prescriptions/my/all", "/certificates/my/all"]
        .map(async (path) => (await app.call(patient, "GET", path)).body)
    ));
    assert.ok((await pages()).includes(SECRET), "same day: visible");

    await pretendItIsTomorrow(); // and nobody logs in again
    assert.ok(!(await pages()).includes(SECRET), "new day: gone from every page");

    const everything = JSON.stringify(await Promise.all(
      ["user", "appointment", "consultation", "prescription", "medicalCertificate"].map((table) => app.prisma[table].findMany())
    ));
    assert.ok(!everything.includes(SECRET), "new day: gone from the database");
  });

  test("a row that involves a real person is never deleted", async () => {
    await demo("patient");
    // The API refuses such bookings, so write them straight to the database.
    const rows = await Promise.all([
      [realPatient.id, "demo-doctor", "12:30"],
      ["demo-patient", realDoctor.id, "13:00"],
      [realPatient.id, realDoctor.id, "13:30"],
    ].map(([patientId, doctorId, startTime]) =>
      app.prisma.appointment.create({ data: { patientId, doctorId, startTime, appointmentDate: "2099-01-05" } })));
    await app.prisma.consultation.create({
      data: { appointmentId: rows[0].id, patientId: realPatient.id, doctorId: "demo-doctor", diagnosis: "Fake" },
    });
    await pretendItIsTomorrow();
    assert.equal((await demo("patient")).status, 200);
    assert.equal(await app.prisma.appointment.count({ where: { id: { in: rows.map((r) => r.id) } } }), 3);
    assert.equal(await app.prisma.consultation.count({ where: { appointmentId: rows[0].id } }), 1);
  });

  test("'today' is the clinic's date, not the UTC date", () => {
    // 20:00 UTC on 5 January is already 6 January in Hyderabad.
    const now = new Date("2030-01-05T20:00:00Z");
    assert.equal(clinicToday(now, "Asia/Kolkata"), "2030-01-06");
    assert.equal(clinicToday(now, "America/New_York"), "2030-01-05");
  });
});
