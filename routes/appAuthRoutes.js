// One sign-in for everyone: email + a 6-digit code sent to that email.
//
//   POST /api/auth/email/send    { email, purpose: 'login'|'register', full_name?, client: 'app'|'web' }
//        register: only for an email the school doesn't know and nobody registered (else ALREADY_REGISTERED)
//        login:    staff/student emails sign in as that role; registered guests as a guest (else NO_ACCOUNT)
//   POST /api/auth/email/verify  { email, code, full_name?, client }
//   GET  /api/auth/me
//   POST /api/auth/student-booking  { booking_id }   student: switch to another of their bookings
//   POST /api/auth/delete-account                   customer: delete their own app account
//   POST /api/auth/change-email/send    { email }         customer: code to the new email
//   POST /api/auth/change-email/verify  { email, code }   customer: switch to it
//
// The server decides the role from the email (see emailIdentity.js), never
// the client. Registering always makes a normal customer; staff exist only
// once an admin adds them on the website. Sessions use the same shape as the
// old logins, so every existing endpoint keeps working:
//   staff    → adminLoggedIn / adminId / adminRole / school_id
//   customer → examUser { id, email, full_name, school_id, login_booking_id? }
import express from "express";
import crypto from "crypto";
import { sign as cookieSign } from "cookie-signature";
import { dbPool, logAudit } from "../server.js";
import { generateOTP } from "../public/utils/otpUtils.js";
import { sendOtpEmail, sendAppOtpEmail } from "../public/service/sesEmail.service.js";
import { deleteVehicleData } from "./vehicleReminders.js";
import { deleteCarLead } from "./carLeads.js";
import { normalizeEmail, isValidEmail, isPlaceholderEmail, resolveEmailOwner, BLOCKED_MESSAGES } from "./emailIdentity.js";

const router = express.Router();

const CODE_MINUTES = 10;
const MAX_SENDS_PER_HOUR = 5;      // per email
const MAX_SENDS_PER_IP_HOUR = 30;
const RESEND_AFTER_SECONDS = 30;
const MAX_TRIES = 5;
const ACTIVE_STATUSES = ["Active", "Pending", "Hold"];

// App Store / Play reviewers can't receive our emails: this one address gets a
// fixed code and no email. Customer accounts only; unset both to turn it off.
function reviewCode(email) {
  const e = normalizeEmail(process.env.APP_REVIEW_EMAIL);
  const code = String(process.env.APP_REVIEW_CODE || "");
  return e && /^\d{6}$/.test(code) && e === email ? code : null;
}

const fail = (res, error, extra = {}, status = 200) => res.status(status).json({ success: false, error, ...extra });

function sessionTokenFor(req) {
  const signed = "s:" + cookieSign(req.session.id, process.env.SESSION_SECRET);
  return `session_cookie=${encodeURIComponent(signed)}`;
}

const saveSession = req => new Promise((resolve, reject) => req.session.save(err => (err ? reject(err) : resolve())));
// A fresh session id on every sign-in, so an id someone saw before login is worthless after.
const regenerateSession = req => new Promise((resolve, reject) => req.session.regenerate(err => (err ? reject(err) : resolve())));

async function activeAccount(email) {
  const [[row]] = await dbPool.query(
    "SELECT id, email, full_name, mobile_no, school_id FROM exam_users WHERE email = ? AND deleted_at IS NULL LIMIT 1",
    [email]);
  return row || null;
}

function cleanName(name) {
  const n = String(name ?? "").replace(/\s+/g, " ").trim();
  return n.length >= 2 && n.length <= 100 ? n : null;
}

/* ── Send a code ─────────────────────────────────────────────────────────── */
router.post("/email/send", async (req, res, next) => {
  try {
    const email = normalizeEmail(req.body?.email);
    const purpose = req.body?.purpose === "register" ? "register" : "login";
    const client = req.body?.client === "web" ? "web" : "app";
    if (!isValidEmail(email)) return fail(res, "Enter a valid email address");

    const owner = await resolveEmailOwner(email);
    if (owner.kind === "blocked") return fail(res, BLOCKED_MESSAGES[owner.reason], { code: "BLOCKED" });

    if (client === "web") {
      if (owner.kind !== "admin" && owner.kind !== "manager") {
        return fail(res, "This email isn't an admin or manager account.", { code: "NOT_STAFF" });
      }
    } else {
      // Staff and students already have an account (the school made it), and
      // so does anyone who registered before: Register sends them to Login.
      const account = owner.kind === "customer" ? await activeAccount(email) : null;
      const exists = owner.kind !== "customer" || !!account;
      if (purpose === "register" && exists) {
        return fail(res, "Your account is already created. Please log in.", { code: "ALREADY_REGISTERED" });
      }
      if (purpose === "login" && !exists) {
        return fail(res, "No account found for this email. Please register.", { code: "NO_ACCOUNT" });
      }
      if (purpose === "register" && !cleanName(req.body?.full_name)) {
        return fail(res, "Enter your full name");
      }
    }

    const [[byEmail]] = await dbPool.query(
      `SELECT COUNT(*) AS cnt, MAX(created_at) AS last_at,
              TIMESTAMPDIFF(SECOND, MAX(created_at), NOW()) AS secs_since
       FROM email_otps WHERE email = ? AND created_at > NOW() - INTERVAL 1 HOUR`, [email]);
    if (byEmail.cnt >= MAX_SENDS_PER_HOUR) return fail(res, "Too many codes sent to this email. Try again in an hour.", { code: "RATE_LIMIT" }, 429);
    if (byEmail.last_at && byEmail.secs_since < RESEND_AFTER_SECONDS) {
      return fail(res, `Wait ${RESEND_AFTER_SECONDS - byEmail.secs_since} seconds before asking for a new code.`, { code: "RATE_LIMIT", retry_after: RESEND_AFTER_SECONDS - byEmail.secs_since }, 429);
    }
    const [[byIp]] = await dbPool.query(
      "SELECT COUNT(*) AS cnt FROM email_otps WHERE ip_address = ? AND created_at > NOW() - INTERVAL 1 HOUR", [req.ip]);
    if (byIp.cnt >= MAX_SENDS_PER_IP_HOUR) return fail(res, "Too many codes requested. Try again later.", { code: "RATE_LIMIT" }, 429);

    const fixed = owner.kind === "customer" && client === "app" ? reviewCode(email) : null;
    const code = fixed || generateOTP(6);

    // Only the newest code works.
    await dbPool.query("UPDATE email_otps SET expires_at = NOW() WHERE email = ? AND verified = 0 AND expires_at > NOW()", [email]);
    await dbPool.query(
      `INSERT INTO email_otps (email, otp, purpose, expires_at, attempts, resend_count, last_sent_at, ip_address, school_id)
       VALUES (?, ?, ?, NOW() + INTERVAL ${CODE_MINUTES} MINUTE, 0, 0, NOW(), ?, ?)`,
      [email, code, `${client}_${purpose}`, req.ip, owner.schoolId || owner.admin?.school_id || owner.instructor?.school_id || 1]);

    if (fixed) {
      // review account: no email
    } else if (process.env.NODE_ENV !== "production" && process.env.AUTH_DEV_LOG_CODES === "1") {
      console.log(`[auth] dev code for ${email}: ${code}`);   // local testing only
    } else {
      try {
        if (client === "web") await sendOtpEmail(email, code);
        else await sendAppOtpEmail(email, code);
      } catch (err) {
        console.error("AUTH SEND EMAIL ERROR:", err);
        // Not sent: drop it so it doesn't count against the user's limit.
        await dbPool.query("DELETE FROM email_otps WHERE email = ? AND otp = ? AND verified = 0", [email, code]);
        return fail(res, "We couldn't send the email right now. Please try again in a minute.", { code: "SEND_FAILED" }, 503);
      }
    }
    res.json({ success: true, expires_in: CODE_MINUTES * 60, resend_after: RESEND_AFTER_SECONDS });
  } catch (err) {
    console.error("AUTH SEND CODE ERROR:", err);
    next(err);
  }
});

/* ── Check a code and sign in ────────────────────────────────────────────── */
async function checkCode(email, code) {
  const [[row]] = await dbPool.query(
    `SELECT id, otp, attempts FROM email_otps
     WHERE email = ? AND verified = 0 AND expires_at > NOW()
     ORDER BY id DESC LIMIT 1`, [email]);
  if (!row) return { ok: false, error: "This code has expired. Ask for a new one.", code: "EXPIRED" };
  if (row.attempts >= MAX_TRIES) return { ok: false, error: "Too many wrong codes. Ask for a new one.", code: "EXPIRED" };

  const given = Buffer.from(String(code ?? "").trim());
  const want = Buffer.from(String(row.otp));
  const match = given.length === want.length && crypto.timingSafeEqual(given, want);
  if (!match) {
    await dbPool.query("UPDATE email_otps SET attempts = attempts + 1 WHERE id = ?", [row.id]);
    const left = MAX_TRIES - row.attempts - 1;
    if (left <= 0) {
      await dbPool.query("UPDATE email_otps SET expires_at = NOW() WHERE id = ?", [row.id]);
      return { ok: false, error: "Too many wrong codes. Ask for a new one.", code: "EXPIRED" };
    }
    return { ok: false, error: `Wrong code (${left} ${left === 1 ? "try" : "tries"} left)`, code: "WRONG_CODE" };
  }
  // Mark used in the same statement that checks it's still unused, so one code signs in once.
  const [r] = await dbPool.query("UPDATE email_otps SET verified = 1 WHERE id = ? AND verified = 0", [row.id]);
  if (!r.affectedRows) return { ok: false, error: "This code has already been used. Ask for a new one.", code: "EXPIRED" };
  return { ok: true };
}

const studentBookingList = bookings => bookings.map(b => ({
  id: b.id, customer_name: b.customer_name, branch: b.branch, attendance_status: b.attendance_status,
}));

function pickBooking(bookings) {
  return bookings.find(b => ACTIVE_STATUSES.includes(b.attendance_status)) || bookings[0];
}

// Customer row for a verified email. A student who used the old booking-ID
// login has their exam history on a placeholder row (booking{id}@student.local):
// move it to their real email instead of starting over.
async function upsertCustomer(email, { fullName, mobile, schoolId, bookings }) {
  let account = await activeAccount(email);
  if (!account && bookings?.length) {
    const legacy = bookings.map(b => `booking${b.id}@student.local`);
    const [[old]] = await dbPool.query(
      "SELECT id FROM exam_users WHERE email IN (?) AND deleted_at IS NULL ORDER BY last_seen_at DESC LIMIT 1", [legacy]);
    if (old) {
      await dbPool.query("UPDATE exam_users SET email = ? WHERE id = ?", [email, old.id]);
      account = await activeAccount(email);
    }
  }
  if (!account) {
    await dbPool.query(
      `INSERT INTO exam_users (email, full_name, mobile_no, school_id, source, app_registered_at, first_verified_at, last_seen_at, last_login_at)
       VALUES (?, ?, ?, ?, ?, NOW(), NOW(), NOW(), NOW())`,
      [email, fullName, mobile || null, schoolId, bookings?.length ? "student" : "app_register"]);
  } else {
    await dbPool.query(
      `UPDATE exam_users SET last_seen_at = NOW(), last_login_at = NOW(),
              app_registered_at = COALESCE(app_registered_at, NOW()),
              source = ?,
              full_name = COALESCE(?, full_name), mobile_no = COALESCE(mobile_no, ?), school_id = ?
       WHERE id = ?`,
      [bookings?.length ? "student" : "app_register",
       bookings?.length ? fullName : (account.full_name ? null : fullName), mobile || null, schoolId, account.id]);
  }
  return activeAccount(email);
}

router.post("/email/verify", async (req, res, next) => {
  try {
    const email = normalizeEmail(req.body?.email);
    const client = req.body?.client === "web" ? "web" : "app";
    if (!isValidEmail(email)) return fail(res, "Enter a valid email address");
    if (!/^\d{6}$/.test(String(req.body?.code ?? "").trim())) return fail(res, "Enter the 6-digit code from the email", { code: "WRONG_CODE" });

    // Resolve again: the school's records may have changed since the code was sent.
    const owner = await resolveEmailOwner(email);
    if (owner.kind === "blocked") return fail(res, BLOCKED_MESSAGES[owner.reason], { code: "BLOCKED" });
    if (client === "web" && owner.kind !== "admin" && owner.kind !== "manager") {
      return fail(res, "This email isn't an admin or manager account.", { code: "NOT_STAFF" });
    }
    const existing = owner.kind === "customer" ? await activeAccount(email) : null;
    if (owner.kind === "customer" && !existing && !cleanName(req.body?.full_name)) {
      return fail(res, "No account found for this email. Please register.", { code: "NO_ACCOUNT" });
    }

    const check = await checkCode(email, req.body.code);
    if (!check.ok) return fail(res, check.error, { code: check.code });

    await regenerateSession(req);
    req.session.loginMethod = "email_otp";
    let body;

    if (owner.kind === "admin") {
      const a = owner.admin;
      Object.assign(req.session, { adminLoggedIn: true, adminId: a.id, adminRole: "admin", school_id: a.school_id || 1 });
      body = { role: "admin", user: { id: a.id, name: a.full_name || a.username, email, mobile_no: a.mobile_no } };
    } else if (owner.kind === "manager" || owner.kind === "instructor") {
      const i = owner.instructor;
      Object.assign(req.session, { adminLoggedIn: true, adminId: i.id, school_id: i.school_id || 1 });
      if (owner.kind === "manager") req.session.adminRole = "manager";
      body = {
        role: owner.kind,
        user: { id: i.id, name: i.instructor_name, email, mobile_no: i.mobile_no, branch: i.branch },
        // Same shape /api/driver-login returns, for the instructor app.
        instructor: {
          id: i.id, name: i.instructor_name, branch: i.branch, employee_no: i.employee_no,
          mobile_no: i.mobile_no, email: i.email, drivers_license: i.drivers_license, address: i.address,
        },
      };
    } else {
      const student = owner.kind === "student";
      const anchor = student ? pickBooking(owner.bookings) : null;
      const fullName = student ? anchor.customer_name : (existing?.full_name ? null : cleanName(req.body?.full_name));
      const row = await upsertCustomer(email, {
        fullName, mobile: anchor?.mobile_no, schoolId: student ? owner.schoolId : 1,
        bookings: student ? owner.bookings : null,
      });
      req.session.examUser = {
        id: row.id, email: row.email, full_name: row.full_name || null, school_id: row.school_id || 1,
        ...(student ? { login_booking_id: anchor.id, student_booking_ids: owner.bookings.map(b => b.id) } : {}),
      };
      body = {
        role: "customer",
        user: { id: row.id, name: row.full_name, email: row.email, mobile_no: row.mobile_no },
        is_student: student,
        ...(student ? { active_booking_id: anchor.id, bookings: studentBookingList(owner.bookings) } : {}),
      };
    }

    await saveSession(req);
    res.json({ success: true, sessionToken: sessionTokenFor(req), ...body });
  } catch (err) {
    console.error("AUTH VERIFY CODE ERROR:", err);
    next(err);
  }
});

/* ── Who am I (app start-up) ─────────────────────────────────────────────── */
router.get("/me", async (req, res, next) => {
  try {
    const s = req.session;
    if (s?.adminLoggedIn) {
      const role = s.adminRole === "admin" ? "admin" : s.adminRole === "manager" ? "manager" : "instructor";
      return res.json({ success: true, loggedIn: true, role, id: s.adminId });
    }
    if (s?.examUser) {
      const row = await activeAccount(s.examUser.email);
      if (!row) return res.json({ success: true, loggedIn: false });
      return res.json({
        success: true, loggedIn: true, role: "customer",
        user: { id: row.id, name: row.full_name, email: row.email, mobile_no: row.mobile_no },
        is_student: !!s.examUser.login_booking_id,
        active_booking_id: s.examUser.login_booking_id || null,
        email_needs_update: await emailNeedsUpdate(s.examUser),
      });
    }
    res.json({ success: true, loggedIn: false });
  } catch (err) { next(err); }
});

/* ── Student: switch between their own bookings (siblings on one email) ── */
router.post("/student-booking", async (req, res, next) => {
  try {
    const eu = req.session?.examUser;
    const id = Number(req.body?.booking_id);
    if (!eu?.student_booking_ids?.includes(id)) return fail(res, "That booking isn't linked to your account", {}, 403);
    eu.login_booking_id = id;
    await saveSession(req);
    res.json({ success: true, active_booking_id: id });
  } catch (err) { next(err); }
});

/* ── Customer: delete my account (required by Apple and Google) ──────────── */
// Staff accounts belong to the school and are removed by an admin. A student's
// bookings are the school's records and stay; only the app account goes.
router.post("/delete-account", async (req, res, next) => {
  try {
    if (req.session?.adminLoggedIn) return fail(res, "Staff accounts are managed by your admin. Ask them to remove it.", {}, 403);
    const eu = req.session?.examUser;
    if (!eu) return fail(res, "Not logged in", {}, 401);
    await deleteVehicleData(eu.login_booking_id);
    await deleteCarLead(eu.login_booking_id);
    await dbPool.query(
      `UPDATE exam_users
       SET email = CONCAT('deleted-', id, '-', UNIX_TIMESTAMP(), '@deleted.local'),
           full_name = NULL, mobile_no = NULL, ip_address = NULL, user_agent = NULL, deleted_at = NOW()
       WHERE id = ? AND deleted_at IS NULL`, [eu.id]);
    if (req.body?.device_token) {
      await dbPool.query("DELETE FROM device_push_tokens WHERE token = ?", [String(req.body.device_token)]);
    }
    req.session.destroy(err => {
      if (err) console.error("DELETE ACCOUNT SESSION ERROR:", err);
      res.json({ success: true });
    });
  } catch (err) { next(err); }
});


/* ── Customer: change my email ───────────────────────────────────────────── */
// Many students' bookings carry a fake or shared email, so they can't sign in
// with a code. From Profile they add their own: a code goes to the new
// address, and on success both their app account and their bookings switch
// to it, so email sign-in finds them from then on.

// A student session's own bookings: same name + mobile as the booking they
// signed in with (the same rule /api/student/bookings uses).
async function personBookingIds(eu) {
  if (!eu?.login_booking_id) return [];
  const [[anchor]] = await dbPool.query(
    "SELECT customer_name, mobile_no, school_id FROM bookings WHERE id = ? LIMIT 1", [eu.login_booking_id]);
  if (!anchor) return [];
  const [rows] = await dbPool.query(
    "SELECT id FROM bookings WHERE customer_name = ? AND mobile_no = ? AND school_id = ?",
    [anchor.customer_name, anchor.mobile_no, anchor.school_id]);
  return [...new Set([eu.login_booking_id, ...rows.map(r => r.id), ...(eu.student_booking_ids || [])])];
}

// True when this customer can't sign in with their email: it's fake, or (for
// a student) it doesn't lead back to their own booking.
async function emailNeedsUpdate(eu) {
  const email = normalizeEmail(eu?.email);
  if (isPlaceholderEmail(email)) return true;
  if (!eu.login_booking_id) return false;
  const owner = await resolveEmailOwner(email);
  return owner.kind !== "student" || !owner.bookings.some(b => b.id === eu.login_booking_id);
}

async function newEmailError(email, eu) {
  if (!isValidEmail(email)) return "Enter a valid email address";
  if (isPlaceholderEmail(email)) return "Enter your own real email address";
  if (email === normalizeEmail(eu.email)) return "This is already your email";
  const taken = "This email is already used by another account.";
  const owner = await resolveEmailOwner(email);
  if (owner.kind !== "customer" && owner.kind !== "student") return taken;
  if (owner.sharedBookingEmail) return taken;
  if (owner.kind === "student") {
    const mine = await personBookingIds(eu);
    if (!owner.bookings.every(b => mine.includes(b.id))) return taken;
  }
  const account = await activeAccount(email);
  // A website-only theory-test record (never used the app) isn't someone's
  // app account: it's retired on verify so this customer can take the email.
  if (account && account.id !== eu.id && !(await isWebOnlyRecord(account.id))) return taken;
  return null;
}

async function isWebOnlyRecord(id) {
  const [[r]] = await dbPool.query("SELECT app_registered_at, source FROM exam_users WHERE id = ?", [id]);
  return !!r && !r.app_registered_at && !r.source;
}

function requireCustomer(req, res) {
  if (req.session?.adminLoggedIn) { fail(res, "Staff emails are changed by your admin.", {}, 403); return null; }
  const eu = req.session?.examUser;
  if (!eu) { fail(res, "Not logged in", {}, 401); return null; }
  return eu;
}

router.post("/change-email/send", async (req, res, next) => {
  try {
    const eu = requireCustomer(req, res);
    if (!eu) return;
    const email = normalizeEmail(req.body?.email);
    const err = await newEmailError(email, eu);
    if (err) return fail(res, err);

    const [[byEmail]] = await dbPool.query(
      `SELECT COUNT(*) AS cnt, TIMESTAMPDIFF(SECOND, MAX(created_at), NOW()) AS secs_since
       FROM email_otps WHERE email = ? AND created_at > NOW() - INTERVAL 1 HOUR`, [email]);
    if (byEmail.cnt >= MAX_SENDS_PER_HOUR) return fail(res, "Too many codes sent to this email. Try again in an hour.", { code: "RATE_LIMIT" }, 429);
    if (byEmail.secs_since !== null && byEmail.secs_since < RESEND_AFTER_SECONDS) {
      const wait = RESEND_AFTER_SECONDS - byEmail.secs_since;
      return fail(res, `Wait ${wait} seconds before asking for a new code.`, { code: "RATE_LIMIT", retry_after: wait }, 429);
    }
    const [[byIp]] = await dbPool.query(
      "SELECT COUNT(*) AS cnt FROM email_otps WHERE ip_address = ? AND created_at > NOW() - INTERVAL 1 HOUR", [req.ip]);
    if (byIp.cnt >= MAX_SENDS_PER_IP_HOUR) return fail(res, "Too many codes requested. Try again later.", { code: "RATE_LIMIT" }, 429);

    const code = generateOTP(6);
    await dbPool.query("UPDATE email_otps SET expires_at = NOW() WHERE email = ? AND verified = 0 AND expires_at > NOW()", [email]);
    await dbPool.query(
      `INSERT INTO email_otps (email, otp, purpose, expires_at, attempts, resend_count, last_sent_at, ip_address, school_id)
       VALUES (?, ?, 'app_change_email', NOW() + INTERVAL ${CODE_MINUTES} MINUTE, 0, 0, NOW(), ?, ?)`,
      [email, code, req.ip, eu.school_id || 1]);
    if (process.env.NODE_ENV !== "production" && process.env.AUTH_DEV_LOG_CODES === "1") {
      console.log(`[auth] dev code for ${email}: ${code}`);
    } else {
      try {
        await sendAppOtpEmail(email, code);
      } catch (e) {
        console.error("CHANGE EMAIL SEND ERROR:", e);
        await dbPool.query("DELETE FROM email_otps WHERE email = ? AND otp = ? AND verified = 0", [email, code]);
        return fail(res, "We couldn't send the email right now. Please try again in a minute.", { code: "SEND_FAILED" }, 503);
      }
    }
    res.json({ success: true, expires_in: CODE_MINUTES * 60, resend_after: RESEND_AFTER_SECONDS });
  } catch (err) { next(err); }
});

router.post("/change-email/verify", async (req, res, next) => {
  try {
    const eu = requireCustomer(req, res);
    if (!eu) return;
    const email = normalizeEmail(req.body?.email);
    if (!/^\d{6}$/.test(String(req.body?.code ?? "").trim())) return fail(res, "Enter the 6-digit code from the email", { code: "WRONG_CODE" });
    const err = await newEmailError(email, eu);
    if (err) return fail(res, err);
    const check = await checkCode(email, req.body.code);
    if (!check.ok) return fail(res, check.error, { code: check.code });

    const from = eu.email;
    const schoolId = eu.school_id || 1;
    const bookingIds = await personBookingIds(eu);
    // Old booking-ID logins with a fake or shared booking email all share one
    // exam_users row (keyed by that email). Never rename the shared row — it
    // would move everyone on it; give this person their own row instead.
    const ownRow = !(await emailNeedsUpdate(eu));
    const other = await activeAccount(email);
    if (other && other.id !== eu.id) {
      await dbPool.query(
        "UPDATE exam_users SET email = CONCAT('merged-', id, '-', UNIX_TIMESTAMP(), '@deleted.local'), deleted_at = NOW() WHERE id = ?",
        [other.id]);
    }
    if (ownRow) {
      await dbPool.query("UPDATE exam_users SET email = ?, last_seen_at = NOW() WHERE id = ? AND deleted_at IS NULL", [email, eu.id]);
    } else {
      const [[b]] = bookingIds.length
        ? await dbPool.query("SELECT customer_name, mobile_no FROM bookings WHERE id = ?", [eu.login_booking_id])
        : [[null]];
      const [ins] = await dbPool.query(
        `INSERT INTO exam_users (email, full_name, mobile_no, school_id, source, app_registered_at, first_verified_at, last_seen_at, last_login_at)
         VALUES (?, ?, ?, ?, ?, NOW(), NOW(), NOW(), NOW())`,
        [email, b?.customer_name || eu.full_name || null, b?.mobile_no || null, schoolId, bookingIds.length ? "student" : "app_register"]);
      eu.id = ins.insertId;
      if (b?.customer_name) eu.full_name = b.customer_name;
    }
    if (bookingIds.length) {
      await dbPool.query("UPDATE bookings SET email = ? WHERE id IN (?) AND school_id = ?", [email, bookingIds, schoolId]);
      eu.student_booking_ids = bookingIds;
    }
    eu.email = email;
    req.schoolId = schoolId;
    await logAudit(req, { action: "customer.email_change", entityType: "exam_user", entityId: eu.id, details: { from, to: email, bookings: bookingIds } });
    await saveSession(req);
    res.json({ success: true, email });
  } catch (err) { next(err); }
});

export default router;
