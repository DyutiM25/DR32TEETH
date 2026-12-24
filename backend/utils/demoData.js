// Fake accounts and records for the one-click demo login.
//
// Anyone can log in as these accounts, so they are kept apart from real users:
// every demo id starts with "demo-" (real ids are UUIDs), and demo accounts and
// real accounts can't see or book each other.
import { clinicToday, generateStandardSlots } from "./clinicTime.js";

const PREFIX = "demo-";
const LOCK_ID = 320032; // any fixed number; stops two resets running at once

// Off switch: set DEMO_LOGIN_ENABLED to false and restart the server.
export const isDemoEnabled = () =>
  !["false", "off", "no", "0"].includes((process.env.DEMO_LOGIN_ENABLED ?? "").trim().toLowerCase());

export const isDemoId = (id) => typeof id === "string" && id.startsWith(PREFIX);

// There is no demo admin on purpose: admins can list every real user.
export const DEMO_ACCOUNTS = new Map([
  ["patient", "demo-patient"],
  ["doctor", "demo-doctor"],
]);

const person = (id, firstName, gender, bloodGroup, extra = {}) => ({
  id: PREFIX + id,
  email: `${id}@demo.example`, // ".example" can never receive email
  firstName,
  lastName: "Demo",
  gender,
  bloodGroup,
  phone: "555-0100",
  role: "patient",
  isApproved: true,
  profileCompleted: true,
  specialization: null,
  qualification: null,
  licenseNumber: null,
  ...extra,
});

const USERS = [
  person("doctor", "Asha", "Female", "O+", {
    role: "doctor", specialization: "General Dentistry", qualification: "BDS (demo)", licenseNumber: "DEMO-0001",
  }),
  person("doctor-2", "Rohan", "Male", "A+", {
    role: "doctor", specialization: "Orthodontics", qualification: "BDS, MDS (demo)", licenseNumber: "DEMO-0002",
  }),
  person("patient", "Priya", "Female", "B+"),
  person("patient-2", "Arjun", "Male", "O+"),
  person("patient-3", "Meera", "Female", "AB+"),
  person("patient-4", "Kabir", "Male", "A-"),
  person("patient-5", "Leela", "Female", "O-"),
  person("patient-6", "Dev", "Male", "B-"),
];

const NOTES = {
  cleaning: { diagnosis: "Mild gingivitis", symptoms: "Bleeding gums when brushing", treatmentPlan: "Scaling and polishing" },
  filling: { diagnosis: "Dental caries", symptoms: "Sensitivity to cold drinks", treatmentPlan: "Composite filling" },
  rootCanal: { diagnosis: "Irreversible pulpitis", symptoms: "Severe toothache at night", treatmentPlan: "Root canal, then a crown" },
  wisdom: { diagnosis: "Impacted wisdom tooth", symptoms: "Jaw pain and swelling", treatmentPlan: "Surgical extraction" },
};
const PAINKILLER = { name: "Ibuprofen", dosage: "400 mg", frequency: "Twice a day", duration: "3 days", instructions: "After food" };
const MOUTHWASH = { name: "Chlorhexidine mouthwash", dosage: "10 ml", frequency: "Twice a day", duration: "7 days", instructions: "Don't swallow" };

// [days from today, time, doctor, patient, status, reason, notes, medicines, certificate]
const VISITS = [
  [-45, "10:00", "doctor", "patient", "completed", "Bleeding gums", "cleaning", [MOUTHWASH]],
  [-24, "11:30", "doctor", "patient", "completed", "Severe toothache", "rootCanal", [PAINKILLER, MOUTHWASH], true],
  [-20, "09:30", "doctor", "patient-2", "completed", "Sensitive tooth", "filling", [PAINKILLER]],
  [-12, "14:00", "doctor", "patient-3", "completed", "Jaw pain", "wisdom", [PAINKILLER], true],
  [-5, "15:30", "doctor", "patient-4", "completed", "Checkup", "cleaning", [MOUTHWASH]],
  [-3, "10:30", "doctor", "patient", "completed", "Filling", "filling", [PAINKILLER]],
  [-2, "12:00", "doctor", "patient-5", "cancelled", "Checkup"],
  [0, "09:00", "doctor", "patient-2", "completed", "Follow-up", "filling", [MOUTHWASH]],
  [0, "09:30", "doctor", "patient-3", "completed", "Stitches check", "wisdom", [PAINKILLER]],
  [0, "10:30", "doctor", "patient-4", "in_progress", "Toothache", "rootCanal"],
  [0, "11:30", "doctor", "patient-5", "scheduled", "Broken filling"],
  [0, "14:00", "doctor", "patient-6", "scheduled", "First visit"],
  [0, "16:30", "doctor", "patient", "scheduled", "Crown fitting"],
  [4, "10:00", "doctor-2", "patient", "scheduled", "Braces consultation"],
  [11, "15:00", "doctor", "patient", "scheduled", "Six-month cleaning"],
];

const addDays = (date, days) => {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + days);
  return day;
};

function buildRecords(today) {
  const slots = generateStandardSlots();
  const records = { appointments: [], consultations: [], prescriptions: [], certificates: [] };

  VISITS.forEach(([days, startTime, doctor, patient, status, reason, notes, medicines, certificate], i) => {
    const day = addDays(today, days);
    const ids = { doctorId: PREFIX + doctor, patientId: PREFIX + patient };
    const appointmentId = `demo-appointment-${i + 1}`;
    records.appointments.push({
      ...ids, id: appointmentId, startTime, status, reason,
      appointmentDate: day.toISOString().slice(0, 10),
      tokenNumber: slots.indexOf(startTime) + 1,
    });
    if (!notes) return;

    const consultationId = `demo-consultation-${i + 1}`;
    records.consultations.push({
      ...ids, ...NOTES[notes], id: consultationId, appointmentId, createdAt: day,
      vitalBP: "120/80", vitalTemp: "98.6", vitalPulse: "72",
    });
    if (medicines) records.prescriptions.push({ consultationId, medicines, createdAt: day });
    if (certificate) {
      records.certificates.push({
        consultationId, reason: "Rest after dental treatment", validFrom: day, validTo: addDays(today, days + 2), createdAt: day,
      });
    }
  });
  return records;
}

// The demo doctor's row is rewritten by every reset, so it says when that was.
async function isFresh(db, now) {
  const doctor = await db.user.findUnique({ where: { id: "demo-doctor" } });
  return doctor?.role === "doctor" && doctor.isApproved && clinicToday(doctor.updatedAt) === clinicToday(now);
}

// Rebuilds the demo data once per clinic day, so its dates stay current and
// anything visitors typed is removed. Called on demo login and on every request
// from a demo account, so nobody can still read text from an earlier day.
export async function refreshDemoData(prisma, { force = false, now = new Date() } = {}) {
  if (!force && (await isFresh(prisma, now))) return false;

  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_ID}::bigint)`;
      // Another login may have done it while we waited.
      if (!force && (await isFresh(tx, now))) return false;

      // Both people must be demo accounts, so a row with a real person in it is
      // never deleted.
      const demoOnly = { doctorId: { startsWith: PREFIX }, patientId: { startsWith: PREFIX } };
      await tx.prescription.deleteMany({ where: { consultation: demoOnly } });
      await tx.medicalCertificate.deleteMany({ where: { consultation: demoOnly } });
      await tx.consultation.deleteMany({ where: demoOnly });
      await tx.appointment.deleteMany({ where: demoOnly });

      for (const user of USERS) {
        await tx.user.upsert({ where: { id: user.id }, create: user, update: user });
      }
      const records = buildRecords(clinicToday(now));
      await tx.appointment.createMany({ data: records.appointments });
      await tx.consultation.createMany({ data: records.consultations });
      await tx.prescription.createMany({ data: records.prescriptions });
      await tx.medicalCertificate.createMany({ data: records.certificates });
      return true;
    },
    { maxWait: 10_000, timeout: 20_000 }
  );
}
