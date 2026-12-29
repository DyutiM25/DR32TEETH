import { prisma } from "../config/db.js";
import { isApprovedDoctor } from "../middleware/patientAccess.js";
import { clinicToday, generateStandardSlots, isPastSlot, isValidDate, slotProblem } from "../utils/clinicTime.js";
import { isDemoId } from "../utils/demoData.js";

const ACTIVE = { not: 'cancelled' };
const SLOT_COLUMNS = ['doctorId', 'appointmentDate', 'startTime'];

// True only when Postgres refused a second active booking for one slot, using the
// index in the "one_active_booking_per_slot" migration. Any other database error
// must not be reported as a taken slot.
const isSlotConflict = (error) =>
    error.code === 'P2002' &&
    error.meta?.modelName === 'Appointment' &&
    Array.isArray(error.meta.target) &&
    error.meta.target.length === SLOT_COLUMNS.length &&
    SLOT_COLUMNS.every((column) => error.meta.target.includes(column));

const findSlotHolder = ({ doctorId, appointmentDate, startTime }) =>
    prisma.appointment.findFirst({
        where: { doctorId, appointmentDate, startTime, status: ACTIVE },
        select: { patientId: true }
    });

const sendSlotConflict = (res, holder, patientId) =>
    holder?.patientId === patientId
        ? res.status(409).json({ code: 'ALREADY_BOOKED', message: "You already booked this slot" })
        : res.status(409).json({ code: 'SLOT_TAKEN', message: "This slot was just taken. Please choose another time." });

export const getDoctors = async (req, res) => {
    try {
        const doctors = await prisma.user.findMany({
            // Demo accounts see only demo doctors, and real accounts only real ones
            where: {
                role: 'doctor',
                isApproved: true,
                ...(isDemoId(req.user.id) ? { id: { startsWith: 'demo-' } } : { NOT: { id: { startsWith: 'demo-' } } })
            },
            select: {
                id: true,
                firstName: true,
                lastName: true,
                specialization: true,
                qualification: true
            }
        });
        res.status(200).json({ doctors });
    } catch (error) {
        console.error("Error fetching doctors:", error);
        res.status(500).json({ message: "Internal server error" });
    }
};

export const getAvailableSlots = async (req, res) => {
    try {
        const { doctorId, date } = req.query;
        if (!doctorId || !date) {
            return res.status(400).json({ message: "doctorId and date are required" });
        }
        if (!isValidDate(date)) {
            return res.status(400).json({ message: "Please choose a valid date." });
        }

        const bookedAppointments = await prisma.appointment.findMany({
            where: {
                doctorId,
                appointmentDate: date,
                status: ACTIVE
            },
            select: { startTime: true }
        });

        const bookedTimes = bookedAppointments.map(app => app.startTime);
        const availableSlots = generateStandardSlots().filter(
            slot => !bookedTimes.includes(slot) && !isPastSlot(date, slot)
        );

        res.status(200).json({ availableSlots });
    } catch (error) {
        console.error("Error fetching available slots:", error);
        res.status(500).json({ message: "Internal server error" });
    }
};

export const bookAppointment = async (req, res) => {
    try {
        const patientId = req.user.id;
        const { doctorId, appointmentDate, startTime, reason } = req.body;

        if (!doctorId || !appointmentDate || !startTime) {
            return res.status(400).json({ message: "Missing required fields" });
        }

        // Anyone can log in as the demo doctor, so real patients must never book them
        if (isDemoId(patientId) !== isDemoId(doctorId)) {
            return res.status(400).json({ message: "Please choose a doctor from the list." });
        }

        const problem = slotProblem(appointmentDate, startTime);
        if (problem) {
            return res.status(400).json({ message: problem });
        }

        // A quick answer for the usual case. It can't stop two requests that arrive
        // together; the database index does that when we create the row below.
        const slot = { doctorId, appointmentDate, startTime };
        const holder = await findSlotHolder(slot);
        if (holder) return sendSlotConflict(res, holder, patientId);

        // Auto-assign token number (sequential per doctor per date)
        const lastToken = await prisma.appointment.findFirst({
            where: { doctorId, appointmentDate },
            orderBy: { tokenNumber: 'desc' },
            select: { tokenNumber: true }
        });

        const tokenNumber = (lastToken?.tokenNumber || 0) + 1;

        let appointment;
        try {
            appointment = await prisma.appointment.create({
                data: { ...slot, patientId, reason, tokenNumber }
            });
        } catch (error) {
            if (!isSlotConflict(error)) throw error;
            return sendSlotConflict(res, await findSlotHolder(slot), patientId);
        }

        res.status(201).json({ message: "Appointment booked successfully", appointment });
    } catch (error) {
        console.error("Error booking appointment:", error);
        res.status(500).json({ message: "Internal server error" });
    }
};

export const getMyAppointments = async (req, res) => {
    try {
        const userId = req.user.id;
        
        const user = await prisma.user.findUnique({ where: { id: userId } });
        if (!user) return res.status(404).json({ message: "User not found" });

        const isDoctor = isApprovedDoctor(user);
        
        const appointments = await prisma.appointment.findMany({
            where: isDoctor ? { doctorId: userId } : { patientId: userId },
            include: isDoctor 
                ? {
                    patient: { select: { id: true, firstName: true, lastName: true, phone: true, gender: true, bloodGroup: true } },
                    consultation: { select: { id: true } }
                  }
                : {
                    doctor: { select: { id: true, firstName: true, lastName: true, specialization: true } },
                    consultation: { select: { id: true } }
                  },
            orderBy: [
                { appointmentDate: 'desc' },
                { startTime: 'asc' }
            ]
        });

        res.status(200).json({ appointments });
    } catch (error) {
        console.error("Error fetching appointments:", error);
        res.status(500).json({ message: "Internal server error" });
    }
};

export const updateAppointmentStatus = async (req, res) => {
    try {
        const { id } = req.params;
        const { status } = req.body;
        const userId = req.user.id;

        const validStatuses = ['scheduled', 'in_progress', 'completed', 'cancelled'];
        if (!validStatuses.includes(status)) {
            return res.status(400).json({ message: "Invalid status" });
        }

        const appointment = await prisma.appointment.findUnique({ where: { id } });
        if (!appointment) return res.status(404).json({ message: "Appointment not found" });

        // A doctor's access to patient records depends on appointment status, so:
        // completed visits are final, and only the patient can reopen a cancelled one.
        if (appointment.status === 'completed' && status !== 'completed') {
            return res.status(409).json({ message: "A completed appointment can't be changed" });
        }
        if (appointment.status === 'cancelled' && status !== 'cancelled' && appointment.patientId !== userId) {
            return res.status(409).json({ message: "Only the patient can reopen a cancelled appointment" });
        }

        // Reopening takes the slot again, so it follows the same rules as booking
        if (appointment.status === 'cancelled' && status !== 'cancelled') {
            const problem = slotProblem(appointment.appointmentDate, appointment.startTime);
            if (problem) return res.status(400).json({ message: problem });
        }

        // Update only if the status is still the one we just checked
        let count;
        try {
            ({ count } = await prisma.appointment.updateMany({
                where: { id, status: appointment.status },
                data: { status }
            }));
        } catch (error) {
            if (!isSlotConflict(error)) throw error;
            return sendSlotConflict(res, await findSlotHolder(appointment), userId);
        }
        if (count === 0) {
            return res.status(409).json({ message: "This appointment was just changed. Please try again." });
        }
        const updated = await prisma.appointment.findUnique({ where: { id } });

        res.status(200).json({ message: "Status updated", appointment: updated });
    } catch (error) {
        console.error("Error updating appointment status:", error);
        res.status(500).json({ message: "Internal server error" });
    }
};

export const getTodayAppointments = async (req, res) => {
    try {
        const userId = req.user.id;
        const today = clinicToday();

        const appointments = await prisma.appointment.findMany({
            where: {
                doctorId: userId,
                appointmentDate: today
            },
            include: {
                patient: { select: { id: true, firstName: true, lastName: true, phone: true, gender: true, bloodGroup: true } },
                consultation: { select: { id: true } }
            },
            orderBy: [
                { tokenNumber: 'asc' },
                { startTime: 'asc' }
            ]
        });

        res.status(200).json({ appointments });
    } catch (error) {
        console.error("Error fetching today's appointments:", error);
        res.status(500).json({ message: "Internal server error" });
    }
};
