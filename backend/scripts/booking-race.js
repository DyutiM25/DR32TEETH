// Simulated race: many fake patients request the same slot at the same moment.
//
//   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/dr32_test npm run race
//   npm run race -- 20 100     (20 trials of 100 patients)
//
// Local test database only. It is emptied before and after the run.
import { count, startTestServer } from "../test/helpers/testServer.js";

const [trials = 10, patientCount = 50] = process.argv.slice(2).map(Number);
if (![trials, patientCount].every((n) => Number.isInteger(n) && n > 0)) {
  throw new Error("Usage: booking-race.js [trials] [patients]");
}

const app = await startTestServer({ port: 53994 });
let failed = false;
try {
  const doctor = await app.createUser("doctor", { role: "doctor" });
  const patients = await Promise.all(
    Array.from({ length: patientCount }, (_, i) => app.createUser(`patient${i}`))
  );

  console.log(`${trials} trials, ${patientCount} patients per trial, one slot each (simulated)\n`);
  console.log("trial  booked  409  other errors");

  for (let trial = 1; trial <= trials; trial++) {
    const appointmentDate = new Date(Date.UTC(2099, 0, trial)).toISOString().slice(0, 10);
    const results = await Promise.all(
      patients.map((p) =>
        app
          .call(p, "POST", "/appointments/book", { doctorId: doctor.id, appointmentDate, startTime: "09:00" })
          .catch((error) => ({ status: error.cause?.code || error.message }))
      )
    );

    const others = {};
    for (const { status } of results) {
      if (status !== 201 && status !== 409) others[status] = (others[status] || 0) + 1;
    }
    const booked = count(results, 201);
    // Check the database too, not only what the server said.
    const saved = await app.prisma.appointment.count({ where: { appointmentDate, status: { not: "cancelled" } } });
    const ok = booked === 1 && saved === 1 && Object.keys(others).length === 0;
    if (!ok) failed = true;

    const errors = Object.entries(others).map(([status, n]) => `${n} x ${status}`).join(", ") || "0";
    console.log(
      `${String(trial).padStart(5)}  ${String(booked).padStart(6)}  ${String(count(results, 409)).padStart(3)}  ${errors}` +
        (saved === booked ? "" : `  (database has ${saved})`)
    );
  }
  console.log(failed ? "\nFAILED: expected exactly 1 booking and no other errors in every trial" : "\nPASSED: exactly 1 booking in every trial");
} finally {
  await app.stop();
}
process.exitCode = failed ? 1 : 0;
