// Forgotten lock password? Run on the server, from the drivingschool folder:
//
//   node scripts/resetLockPassword.js            # school 1
//   node scripts/resetLockPassword.js <schoolId>
//
// Deletes the password set in App Settings, so the ADMIN_LOCK_PASSWORD value
// in .env works again (no restart needed). Then set a new one in
// App Settings → Lock password.
import dotenv from "dotenv";
import mysql from "mysql2/promise";

dotenv.config();

const schoolId = Number(process.argv[2] || 1);
if (!Number.isInteger(schoolId) || schoolId <= 0) {
  console.error("Usage: node scripts/resetLockPassword.js [schoolId]");
  process.exit(1);
}

const conn = await mysql.createConnection({
  host: process.env.DB_HOST,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
});
try {
  const [r] = await conn.query("DELETE FROM lock_passwords WHERE school_id = ?", [schoolId]);
  if (!r.affectedRows) {
    console.log(`School ${schoolId} has no App Settings lock password — the .env ADMIN_LOCK_PASSWORD is already in use.`);
  } else {
    console.log(`Lock password for school ${schoolId} reset.`);
  }
  console.log(process.env.ADMIN_LOCK_PASSWORD
    ? "The ADMIN_LOCK_PASSWORD from .env now works. Set a new password in App Settings → Lock password."
    : "Warning: ADMIN_LOCK_PASSWORD is not set in .env, so nothing will unlock until an admin sets a password in App Settings.");
} finally {
  await conn.end();
}
