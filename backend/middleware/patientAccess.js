// Decides who can see or change patient data. Everything is denied unless a
// rule below allows it. Role and approval are read from the database on every
// request, so removing a doctor's approval takes effect immediately.
import { prisma } from "../config/db.js";

const deny = (res) => res.status(403).json({ message: "Not authorized" });

// A pending doctor has role "doctor" but isApproved false: not a doctor yet.
export const isApprovedDoctor = (user) => user?.role === "doctor" && user.isApproved === true;

const currentUser = (req) => prisma.user.findUnique({ where: { id: req.user.id } });

// Who owns each kind of record: { patientId, doctorId }, or null if not found.
const owners = { patientId: true, doctorId: true };
const viaConsultation = { consultation: { select: owners } };

const findOwners = {
  appointment: (id) => prisma.appointment.findUnique({ where: { id }, select: owners }),
  consultationByAppointment: (appointmentId) =>
    prisma.consultation.findUnique({ where: { appointmentId }, select: owners }),
  prescription: async (id) =>
    (await prisma.prescription.findUnique({ where: { id }, select: viaConsultation }))?.consultation,
  certificate: async (id) =>
    (await prisma.medicalCertificate.findUnique({ where: { id }, select: viaConsultation }))?.consultation,
};

// For routes about a whole patient. Allowed: the patient, an admin, or an
// approved doctor who has an appointment with them that isn't cancelled.
export async function requirePatientAccess(req, res, next) {
  try {
    const { patientId } = req.params;
    const user = await currentUser(req);
    if (!user) return deny(res);

    if (user.id === patientId || user.role === "admin") return next();

    if (isApprovedDoctor(user)) {
      const appointment = await prisma.appointment.findFirst({
        where: { doctorId: user.id, patientId, status: { not: "cancelled" } },
        select: { id: true },
      });
      if (appointment) return next();
    }

    return deny(res);
  } catch (error) {
    console.error("Patient access check error:", error);
    return res.status(500).json({ message: "Authorization check failed" });
  }
}

// For routes about one record. Allowed: the patient it belongs to, the approved
// doctor on it, and an admin unless allowAdmin is false.
export function requireRecordAccess(type, { param = "id", allowAdmin = true } = {}) {
  const find = findOwners[type];
  if (!find) throw new Error(`Unknown record type: ${type}`);

  return async (req, res, next) => {
    try {
      const [user, record] = await Promise.all([currentUser(req), find(req.params[param])]);
      if (!user) return deny(res);
      if (!record) return res.status(404).json({ message: "Record not found" });

      if (record.patientId === user.id) return next();
      if (record.doctorId === user.id && isApprovedDoctor(user)) return next();
      if (allowAdmin && user.role === "admin") return next();

      return deny(res);
    } catch (error) {
      console.error("Record access check error:", error);
      return res.status(500).json({ message: "Authorization check failed" });
    }
  };
}
