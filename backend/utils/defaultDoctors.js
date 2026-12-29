// Sample doctors that patients who sign up can book.
//
// They are separate from the demo doctors on purpose. Anyone can log in as the
// demo doctor and read its bookings, so real patients can't book that one.
// Nobody can log in as these: ".example" addresses never get a login code
// (see isEmail in loginCodes.js).
const sampleDoctor = (number, firstName, specialization, qualification) => ({
  id: `sample-doctor-${number}`,
  email: `sample-doctor-${number}@clinic.example`,
  firstName,
  lastName: "(Sample)",
  role: "doctor",
  isApproved: true,
  profileCompleted: true,
  specialization,
  qualification,
  licenseNumber: `SAMPLE-000${number}`,
});

export const DEFAULT_DOCTORS = [
  sampleDoctor(1, "Nisha", "General Dentistry", "BDS (sample)"),
  sampleDoctor(2, "Vikram", "Orthodontics", "BDS, MDS (sample)"),
  sampleDoctor(3, "Tara", "Root Canal Treatment", "BDS, MDS (sample)"),
];

// Runs at every server start. Only adds doctors that are missing, so it never
// changes an existing account or undoes an admin's edit.
export const addDefaultDoctors = (prisma) =>
  prisma.user.createMany({ data: DEFAULT_DOCTORS, skipDuplicates: true });
