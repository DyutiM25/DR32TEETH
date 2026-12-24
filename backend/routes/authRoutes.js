import express from "express";
import {
  sendOtp,
  verifyOtp,
  demoLogin,
  getProfile,
  updateProfile,
  registerAsDoctor,
  logout,
} from "../controllers/authController.js";
import { verifyAccessToken } from "../middleware/authMiddleware.js";

const router = express.Router();

router.post("/send-otp", sendOtp);
router.post("/verify-otp", verifyOtp);
router.post("/demo-login", demoLogin);
router.get("/profile", verifyAccessToken, getProfile);
router.put("/profile", verifyAccessToken, updateProfile);
router.post("/register-doctor", verifyAccessToken, registerAsDoctor);
router.post("/logout", logout);

export default router;
