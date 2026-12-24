// Resets the demo accounts right now: npm run seed:demo
// Optional, because demo login does this by itself once a day. Uses
// DATABASE_URL, and only touches accounts whose id starts with "demo-".
import "dotenv/config";
import { prisma } from "../config/db.js";
import { refreshDemoData } from "../utils/demoData.js";

try {
  await refreshDemoData(prisma, { force: true });
  console.log("Demo data reset");
} finally {
  await prisma.$disconnect();
}
