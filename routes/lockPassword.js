// The owner's "lock" password: unlocks the dashboard, changes a staff
// attendance mark once it's been made, edits a bill number and reveals
// revenue.
//
// Where it lives, per school:
//   1. lock_passwords.password_hash — set by an admin in App Settings
//      (bcrypt; the password itself is never stored).
//   2. Otherwise the server's ADMIN_LOCK_PASSWORD env value — the starting
//      password, and the fallback after scripts/resetLockPassword.js.
// This repo is public, so no password is ever written in code.
//
// Wrong guesses: after MAX_FAILS wrong passwords a user is blocked for
// BLOCK_MS. Counted in memory (the app runs as a single PM2 instance), so a
// restart clears it.
import bcrypt from "bcrypt";
import { dbPool } from "../server.js";

const MAX_FAILS = 5;
const BLOCK_MS = 15 * 60 * 1000;
const fails = new Map(); // "school:role:id" → { count, blockedUntil }

const attemptKey = req =>
  `${req.schoolId}:${req.session?.adminRole || "?"}:${req.session?.adminId || "?"}`;

export async function lockPasswordSource(schoolId) {
  const [[row]] = await dbPool.query(
    `SELECT password_hash, updated_at FROM lock_passwords WHERE school_id = ?`, [schoolId]
  );
  if (row) return { source: "app", hash: row.password_hash, updated_at: row.updated_at };
  if (process.env.ADMIN_LOCK_PASSWORD) return { source: "env" };
  return { source: "none" };
}

async function matches(schoolId, password) {
  const src = await lockPasswordSource(schoolId);
  if (src.source === "app") return bcrypt.compare(password, src.hash);
  if (src.source === "env") return password === process.env.ADMIN_LOCK_PASSWORD;
  return false;
}

// Resolves to { ok: true } or { ok: false, missing?, error }. `missing` means
// no password was typed, so callers can show their own "enter the password
// to …" message.
export async function verifyLockPassword(req, password) {
  const key = attemptKey(req);
  const entry = fails.get(key);
  if (entry?.blockedUntil > Date.now()) {
    const mins = Math.ceil((entry.blockedUntil - Date.now()) / 60000);
    return { ok: false, error: `Too many wrong passwords. Try again in ${mins} minute${mins === 1 ? "" : "s"}.` };
  }
  if (typeof password !== "string" || !password) {
    return { ok: false, missing: true, error: "Enter the admin password" };
  }
  if (await matches(req.schoolId, password)) {
    fails.delete(key);
    return { ok: true };
  }
  const count = (entry?.blockedUntil ? 0 : entry?.count || 0) + 1;
  if (count >= MAX_FAILS) {
    fails.set(key, { count: 0, blockedUntil: Date.now() + BLOCK_MS });
    return { ok: false, error: `Incorrect password. Too many wrong tries — blocked for ${BLOCK_MS / 60000} minutes.` };
  }
  fails.set(key, { count, blockedUntil: 0 });
  const left = MAX_FAILS - count;
  return { ok: false, error: `Incorrect password (${left} tr${left === 1 ? "y" : "ies"} left)` };
}

export const LOCK_PASSWORD_MIN = 8;

// Save a new password for the school (bcrypt; max 72 bytes is bcrypt's limit).
export async function setLockPassword(req, newPassword) {
  const hash = await bcrypt.hash(newPassword, 10);
  await dbPool.query(
    `INSERT INTO lock_passwords (school_id, password_hash, updated_by_id, updated_by_type)
     VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash),
       updated_by_id = VALUES(updated_by_id), updated_by_type = VALUES(updated_by_type), updated_at = NOW()`,
    [req.schoolId, hash, req.session?.adminId ?? null, req.session?.adminRole ?? null]
  );
}
