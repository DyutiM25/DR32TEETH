// Default doctors: sample doctors that patients who sign up can book.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { startTestServer } from "./helpers/testServer.js";
import { DEFAULT_DOCTORS, addDefaultDoctors } from "../utils/defaultDoctors.js";

const SLOT = { appointmentDate: "2099-01-05", startTime: "09:00" };
const IDS = DEFAULT_DOCTORS.map((d) => d.id).sort();
let app, patient, otherPatient;

// The server adds the doctors when it starts, so the data is not cleared between tests
before(async () => {
  app = await startTestServer({ port: 53987 });
  patient = await app.createUser("new-patient");
  otherPatient = await app.createUser("other-patient");
});
after(() => app?.stop());

const doctorIds = async (user) =>
  (await app.call(user, "GET", "/appointments/doctors")).body.doctors.map((d) => d.id).sort();
const book = (user, doctorId) => app.call(user, "POST", "/appointments/book", { doctorId, ...SLOT });

describe("default doctors", () => {
  test("a new patient sees them as soon as the server is up", async () => {
    assert.equal(IDS.length, 3);
    assert.deepEqual(await doctorIds(patient), IDS);
  });

  test("a new patient can book one, and the slot is then taken", async () => {
    assert.equal((await book(patient, IDS[0])).status, 201);
    assert.equal((await book(otherPatient, IDS[0])).status, 409);
  });

  test("demo accounts can't see or book them", async () => {
    const demo = await app.call(null, "POST", "/auth/demo-login", { role: "patient" });
    assert.ok((await doctorIds(demo)).every((id) => !IDS.includes(id)));
    assert.equal((await book(demo, IDS[1])).status, 400);
  });

  test("nobody can ask for a login code for one, or use one", async () => {
    for (const { email } of DEFAULT_DOCTORS) {
      for (const address of [email, email.toUpperCase()]) {
        assert.equal((await app.call(null, "POST", "/auth/send-otp", { email: address })).status, 400);
        assert.equal((await app.call(null, "POST", "/auth/verify-otp", { email: address, otp: "123456" })).status, 400);
      }
    }
  });

  test("adding them again changes nothing", async () => {
    // An admin edit must survive the next restart
    await app.prisma.user.update({ where: { id: IDS[2] }, data: { isApproved: false } });
    const users = () => app.prisma.user.findMany({ orderBy: { id: "asc" } });
    const before = await users();
    await Promise.all([addDefaultDoctors(app.prisma), addDefaultDoctors(app.prisma)]);
    assert.deepEqual(await users(), before);
  });
});
