import "dotenv/config";
import express from "express";
import connectDB, { prisma } from "./config/db.js";
import cookieParser from "cookie-parser";
import morgan from "morgan";
import cors from "cors";

import authRoutes from "./routes/authRoutes.js";
import appointmentRoutes from "./routes/appointmentRoutes.js";
import consultationRoutes from "./routes/consultationRoutes.js";
import prescriptionRoutes from "./routes/prescriptionRoutes.js";
import certificateRoutes from "./routes/certificateRoutes.js";
import adminRoutes from "./routes/adminRoutes.js";
import { clientIp } from "./utils/clientIp.js";
import { isDemoEnabled } from "./utils/demoData.js";
import { addDefaultDoctors } from "./utils/defaultDoctors.js";

await connectDB();
try {
  await addDefaultDoctors(prisma);
} catch (err) {
  // The rest of the app still works without them
  console.error("Couldn't add the default doctors:", err.message);
}

const app = express();
const port = process.env.PORT || 3000;

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use(
  cors({
    origin: [
      "https://dr32teeth.netlify.app",
      "http://localhost:5173",
      "http://127.0.0.1:5173",
    ],
    credentials: true,
  })
);
app.use(morgan("dev"));
app.use(cookieParser());

// Replies hold personal data: no proxy or browser may store them
app.use("/api", (req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});

// Lets the website see that the server is awake. It also shows visitors which IP
// address the login limits count them by, to check the proxy setup.
app.get("/api/health", (req, res) =>
  res.json({ status: "ok", demoLogin: isDemoEnabled(), ...clientIp(req) })
);

app.use("/api/auth", authRoutes);
app.use("/api/appointments", appointmentRoutes);
app.use("/api/consultations", consultationRoutes);
app.use("/api/prescriptions", prescriptionRoutes);
app.use("/api/certificates", certificateRoutes);
app.use("/api/admin", adminRoutes);

app.listen(port, () => {
  console.log(`Server is running on port ${port}`);
});
