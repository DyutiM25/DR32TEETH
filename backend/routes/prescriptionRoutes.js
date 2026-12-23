import express from "express";
import { verifyAccessToken, requireApprovedDoctor } from "../middleware/authMiddleware.js";
import { requireRecordAccess } from "../middleware/patientAccess.js";
import {
  createPrescription,
  getPrescription,
  getMyPrescriptions,
  downloadPrescriptionPDF
} from "../controllers/prescriptionController.js";

const router = express.Router();

// Doctor creates prescription
router.post("/", verifyAccessToken, requireApprovedDoctor, createPrescription);

// Get single prescription
router.get("/:id", verifyAccessToken, requireRecordAccess("prescription"), getPrescription);

// Patient: get all my prescriptions
router.get("/my/all", verifyAccessToken, getMyPrescriptions);

// Download PDF
router.get("/:id/pdf", verifyAccessToken, requireRecordAccess("prescription"), downloadPrescriptionPDF);

export default router;
