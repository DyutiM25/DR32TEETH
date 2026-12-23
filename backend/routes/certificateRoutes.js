import express from "express";
import { verifyAccessToken, requireApprovedDoctor } from "../middleware/authMiddleware.js";
import { requireRecordAccess } from "../middleware/patientAccess.js";
import {
  issueCertificate,
  getCertificate,
  getMyCertificates,
  downloadCertificatePDF
} from "../controllers/certificateController.js";

const router = express.Router();

// Doctor issues certificate
router.post("/", verifyAccessToken, requireApprovedDoctor, issueCertificate);

// Get single certificate
router.get("/:id", verifyAccessToken, requireRecordAccess("certificate"), getCertificate);

// Patient: get all my certificates
router.get("/my/all", verifyAccessToken, getMyCertificates);

// Download PDF
router.get("/:id/pdf", verifyAccessToken, requireRecordAccess("certificate"), downloadCertificatePDF);

export default router;
