const DEFAULT_TIMEZONE = "Asia/Kolkata"; // the clinic is in Hyderabad, India

// Working hours are 09:00 to 17:00, in 30-minute slots
export const generateStandardSlots = () => {
  const slots = [];
  for (let hour = 9; hour < 17; hour++) {
    const hourStr = String(hour).padStart(2, "0");
    slots.push(`${hourStr}:00`, `${hourStr}:30`);
  }
  return slots;
};

// True only for a real date written as YYYY-MM-DD (not "2030-02-30")
export const isValidDate = (date) => {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(date);
};

// True once the slot has started, by the clock on the clinic's wall.
// Both sides are "YYYY-MM-DD HH:MM", so comparing text compares time.
export const isPastSlot = (
  date,
  time,
  now = new Date(),
  timeZone = process.env.CLINIC_TIMEZONE || DEFAULT_TIMEZONE
) => {
  const clinicNow = now.toLocaleString("sv-SE", { timeZone, dateStyle: "short", timeStyle: "short" });
  return `${date} ${time}` <= clinicNow;
};

// Why this slot can't be booked, or null if it can
export const slotProblem = (date, time) => {
  if (!isValidDate(date)) return "Please choose a valid date.";
  if (!generateStandardSlots().includes(time)) return "Please choose a time from the list.";
  if (isPastSlot(date, time)) return "This time has already passed. Please choose another.";
  return null;
};
