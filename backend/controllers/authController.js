import { createClient } from "redis";
import jwt from "jsonwebtoken";
import { prisma } from "../config/db.js";
import { sendOtpEmail } from "../utils/email.js";
import { checkCode, countAttempt, createCode, deleteCode, isEmail } from "../utils/loginCodes.js";
import { DEMO_ACCOUNTS, isDemoEnabled, isDemoId, refreshDemoData } from "../utils/demoData.js";
import dotenv from "dotenv";

dotenv.config();

// Setup Redis client
const redisClient = createClient({
  url: process.env.REDIS_URL || "redis://localhost:6379",
});
redisClient.on("error", (err) => console.error("Redis Client Error:", err));

await redisClient.connect();

console.log("Connected to Redis");

// helpers
// create JWT
function createAccessToken(user) {
  return jwt.sign(
    { id: user.id, email: user.email },
    process.env.JWT_ACCESS_SECRET,
    { expiresIn: process.env.ACCESS_TOKEN_EXPIRES_IN || "1d" },
  );
}

// log the user in by setting the session cookie
function setLoginCookie(res, user) {
  const production = process.env.NODE_ENV === "production";
  res.cookie("token", createAccessToken(user), {
    httpOnly: true,
    secure: production,
    sameSite: "lax", // the API shares the website's address, see netlify.toml
    maxAge: 1000 * 60 * 60 * 24,
  });
}

// the user fields the frontend needs after login
const publicUser = (user) => ({
  id: user.id,
  email: user.email,
  firstName: user.firstName,
  lastName: user.lastName,
  role: user.role,
  profileCompleted: user.profileCompleted,
  isApproved: user.isApproved,
});

// Demo accounts are shared by all visitors, so their profiles are fixed.
const refuseDemoChange = (res) => {
  const message = "Demo accounts can't be changed";
  return res.status(403).json({ error: message, message });
};

const refuseTooMany = (res, seconds) => {
  const minutes = Math.ceil(seconds / 60);
  return res
    .status(429)
    .set("Retry-After", String(seconds))
    .json({ error: `Too many attempts. Please try again in ${minutes} minute${minutes === 1 ? "" : "s"}.` });
};

// 1) send OTP
export const sendOtp = async (req, res) => {
  try {
    const { email } = req.body;
    if (!isEmail(email)) return res.status(400).json({ error: "Please enter a valid email address" });

    const wait = await countAttempt(redisClient, "send", email, req);
    if (wait) return refuseTooMany(res, wait);

    const otp = await createCode(redisClient, email);
    try {
      await sendOtpEmail(email, otp);
    } catch (err) {
      console.error("OTP email failed:", err.message);
      // The user never got this code, so it must not stay valid.
      await deleteCode(redisClient, email, otp);
      const error = isDemoEnabled()
        ? "Couldn't send the code, try the demo login"
        : "Couldn't send the code. Please try again later.";
      return res.status(503).json({ error });
    }

    res.json({ message: "OTP sent" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to send OTP" });
  }
};

const CODE_ERRORS = {
  missing: "OTP expired or not found",
  wrong: "Invalid OTP",
  locked: "Too many wrong guesses. Please request a new code.",
};

// 2) verify OTP -> authenticate, set cookie
export const verifyOtp = async (req, res) => {
  try {
    const { email, otp } = req.body;

    if (!isEmail(email) || typeof otp !== "string" || !otp)
      return res.status(400).json({ error: "Email and OTP are required" });

    const wait = await countAttempt(redisClient, "guess", email, req);
    if (wait) return refuseTooMany(res, wait);

    // A right guess uses the code up, so it can't log in twice
    const result = await checkCode(redisClient, email, otp);
    if (result !== "ok") return res.status(400).json({ error: CODE_ERRORS[result] });

    // OTP valid -> find or create user
    let user = await prisma.user.findUnique({ where: { email } });
    let isNewUser = false;

    // If user doesn't exist -> auto-create with just email
    if (!user) {
      user = await prisma.user.create({
        data: {
          email,
          role: "patient",
        },
      });
      isNewUser = true;
    }

    setLoginCookie(res, user);

    res.json({
      message: isNewUser
        ? "Account created successfully"
        : "Logged in successfully",
      user: publicUser(user),
      isNewUser,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Verify failed" });
  }
};

// 2b) demo login: a fixed fake account, no email needed
export const demoLogin = async (req, res) => {
  try {
    if (!isDemoEnabled()) return res.status(403).json({ error: "The demo is turned off" });

    const id = DEMO_ACCOUNTS.get(req.body.role);
    if (!id) return res.status(400).json({ error: "Choose the patient or doctor demo" });

    await refreshDemoData(prisma);
    const user = await prisma.user.findUnique({ where: { id } });

    setLoginCookie(res, user);
    res.json({ message: "Logged in to the demo", user: publicUser(user) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Couldn't start the demo. Please try again." });
  }
};

// 3) get profile (protected)
export const getProfile = async (req, res) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    if (!user) return res.status(404).json({ error: "User not found" });

    res.json({
      user: {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        gender: user.gender,
        bloodGroup: user.bloodGroup,
        phone: user.phone,
        role: user.role,
        profileCompleted: user.profileCompleted,
        isApproved: user.isApproved,
        specialization: user.specialization,
        qualification: user.qualification,
        licenseNumber: user.licenseNumber,
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to fetch profile" });
  }
};

// 4) update profile (protected)
export const updateProfile = async (req, res) => {
  try {
    if (isDemoId(req.user.id)) return refuseDemoChange(res);

    const {
      firstName,
      lastName,
      gender,
      bloodGroup,
      phone,
      specialization,
      qualification,
      licenseNumber,
    } = req.body;

    const existingUser = await prisma.user.findUnique({
      where: { id: req.user.id },
    });
    if (!existingUser) return res.status(404).json({ error: "User not found" });

    // Mark profile as completed if key fields are filled
    const isCompleted =
      !!(firstName && lastName && phone) || existingUser.profileCompleted;

    const updateData = {
      firstName: firstName !== undefined ? firstName : undefined,
      lastName: lastName !== undefined ? lastName : undefined,
      gender: gender !== undefined ? gender : undefined,
      bloodGroup: bloodGroup !== undefined ? bloodGroup : undefined,
      phone: phone !== undefined ? phone : undefined,
      profileCompleted: isCompleted,
    };

    // Doctor-specific fields
    if (existingUser.role === "doctor") {
      if (specialization !== undefined)
        updateData.specialization = specialization;
      if (qualification !== undefined) updateData.qualification = qualification;
      if (licenseNumber !== undefined) updateData.licenseNumber = licenseNumber;
    }

    const user = await prisma.user.update({
      where: { id: req.user.id },
      data: updateData,
    });

    res.json({
      message: "Profile updated successfully",
      user: {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        gender: user.gender,
        bloodGroup: user.bloodGroup,
        phone: user.phone,
        role: user.role,
        profileCompleted: user.profileCompleted,
        isApproved: user.isApproved,
        specialization: user.specialization,
        qualification: user.qualification,
        licenseNumber: user.licenseNumber,
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to update profile" });
  }
};

// 5) Register as doctor (patient requests role change)
export const registerAsDoctor = async (req, res) => {
  try {
    if (isDemoId(req.user.id)) return refuseDemoChange(res);

    const { specialization, qualification, licenseNumber } = req.body;

    if (!specialization || !qualification || !licenseNumber) {
      return res.status(400).json({
        error: "Specialization, qualification, and license number are required",
      });
    }

    const existingUser = await prisma.user.findUnique({
      where: { id: req.user.id },
    });
    if (!existingUser) return res.status(404).json({ error: "User not found" });

    if (existingUser.role === "doctor") {
      return res.status(400).json({ error: "Already registered as a doctor" });
    }
    if (existingUser.role !== "patient") {
      return res.status(403).json({ error: "Only patients can apply to be a doctor" });
    }

    const user = await prisma.user.update({
      where: { id: req.user.id },
      data: {
        role: "doctor",
        isApproved: false,
        specialization,
        qualification,
        licenseNumber,
      },
    });

    res.json({
      message: "Doctor registration submitted. Pending admin approval.",
      user: {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        role: user.role,
        isApproved: user.isApproved,
        specialization: user.specialization,
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to register as doctor" });
  }
};

// 6) logout
export const logout = async (req, res) => {
  try {
    const cookieName = process.env.COOKIE_NAME || "token";
    const cookieOptions = {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
    };

    res.clearCookie(cookieName, cookieOptions);
    res.json({ message: "Logged out" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Logout failed" });
  }
};
