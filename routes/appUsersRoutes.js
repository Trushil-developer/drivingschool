// Website admin: app users, the "Fix emails" list, and the website-login switch.
// Everyone now signs in with an email code, so each staff member and student
// needs their own real email; this is where the school finds and fixes the
// ones that are missing, fake or shared.
//
//   GET /api/admin/email-health           staff + active students whose email can't be used to log in
//   PUT /api/admin/staff-email            { type: 'admin'|'instructor', id, email }
//   GET /api/admin/app-users?q=&type=     registered app accounts
//   GET /api/admin/website-login          is password login still on, and is everyone ready
//   PUT /api/admin/website-login          { password_login: true|false }   admin only
//   POST /api/admin/email-reminders       push "add your email" to students with the app
import express from "express";
import { dbPool, requireAdmin, logAudit } from "../server.js";
import { sendPushToPerson } from "../public/service/pushNotification.service.js";
import { normalizeEmail, emailProblem, staffEmailError } from "./emailIdentity.js";

const router = express.Router();
export const PASSWORD_LOGIN_KEY = "website_password_login";

const isAdmin = req => req.session?.adminRole === "admin";
function requireOffice(req, res, next) {
  requireAdmin(req, res, () => {
    if (["admin", "manager"].includes(req.session.adminRole)) return next();
    res.status(403).json({ success: false, error: "Admins and managers only" });
  });
}

const digits = s => String(s ?? "").replace(/\D/g, "");
const personKey = b => digits(b.mobile_no) || `name:${String(b.customer_name ?? "").trim().toLowerCase()}`;

export async function passwordLoginOn() {
  const [[row]] = await dbPool.query("SELECT value FROM app_settings WHERE `key` = ?", [PASSWORD_LOGIN_KEY]);
  return row ? row.value !== "false" : true;
}

async function staffWithProblems(schoolId) {
  const [admins] = await dbPool.query(
    `SELECT id, COALESCE(NULLIF(full_name, ''), username) AS name, email, mobile_no
     FROM admins WHERE is_active = 1 AND school_id = ?`, [schoolId]);
  const [instructors] = await dbPool.query(
    `SELECT id, instructor_name AS name, employee_no, role, email, mobile_no, branch
     FROM instructors WHERE is_active = 1 AND school_id = ?`, [schoolId]);

  const staff = [
    ...admins.map(a => ({ ...a, type: "admin", role: "Admin" })),
    ...instructors.map(i => ({ ...i, type: "instructor", role: /manager/i.test(i.role) ? "Manager" : "Instructor" })),
  ];
  const uses = new Map();
  for (const s of staff) {
    const e = normalizeEmail(s.email);
    if (e) uses.set(e, (uses.get(e) || 0) + 1);
  }
  // A staff email also on someone else's booking is shared too.
  const emails = [...uses.keys()];
  if (emails.length) {
    const [bk] = await dbPool.query(
      "SELECT LOWER(TRIM(email)) AS email, mobile_no, customer_name FROM bookings WHERE LOWER(TRIM(email)) IN (?)", [emails]);
    const byEmail = new Map();
    for (const b of bk) (byEmail.get(b.email) || byEmail.set(b.email, []).get(b.email)).push(b);
    for (const s of staff) {
      const e = normalizeEmail(s.email);
      const others = (byEmail.get(e) || []).filter(b => personKey(b) !== digits(s.mobile_no));
      s.shared_with_bookings = new Set(others.map(personKey)).size;
    }
  }
  return staff
    .map(s => ({
      ...s,
      problem: emailProblem(s.email, (uses.get(normalizeEmail(s.email)) || 1) + (s.shared_with_bookings || 0)),
      used_by: (uses.get(normalizeEmail(s.email)) || 0) + (s.shared_with_bookings || 0),
    }))
    .filter(s => s.problem);
}

// Active students whose booking email can't be used to sign in, with whether
// their phone can get a push (the app registered a token for the booking).
async function studentsWithProblems(schoolId) {
  const [active] = await dbPool.query(
    `SELECT b.id, b.customer_name, b.mobile_no, b.email, b.branch, b.attendance_status, b.created_at, b.email_reminder_at,
            EXISTS (SELECT 1 FROM device_push_tokens t WHERE t.person_type = 'student' AND t.person_id = b.id) AS has_app
     FROM bookings b WHERE b.school_id = ? AND b.attendance_status IN ('Active','Pending','Hold')
     ORDER BY b.created_at DESC`, [schoolId]);
  const emails = [...new Set(active.map(b => normalizeEmail(b.email)).filter(Boolean))];
  const people = new Map();
  if (emails.length) {
    const [all] = await dbPool.query(
      "SELECT LOWER(TRIM(email)) AS email, mobile_no, customer_name FROM bookings WHERE school_id = ? AND LOWER(TRIM(email)) IN (?)",
      [schoolId, emails]);
    for (const b of all) (people.get(b.email) || people.set(b.email, new Set()).get(b.email)).add(personKey(b));
  }
  const students = active
    .map(b => {
      const used_by = people.get(normalizeEmail(b.email))?.size || 0;
      return {
        booking_id: b.id, name: b.customer_name, mobile_no: b.mobile_no, email: b.email, branch: b.branch,
        status: b.attendance_status, used_by, problem: emailProblem(b.email, used_by),
        has_app: !!b.has_app, reminded_at: b.email_reminder_at,
      };
    })
    .filter(s => s.problem);
  return { active, students };
}

router.get("/email-health", requireOffice, async (req, res, next) => {
  try {
    const staff = await staffWithProblems(req.schoolId);

    const { active, students } = await studentsWithProblems(req.schoolId);

    res.json({
      success: true,
      staff: staff.map(({ shared_with_bookings, ...s }) => s),
      students,
      can_edit_admins: isAdmin(req),
      summary: { staff: staff.length, students: students.length, active_students: active.length, students_with_app: students.filter(s => s.has_app).length },
    });
  } catch (err) { next(err); }
});

router.put("/staff-email", requireOffice, async (req, res, next) => {
  try {
    const type = req.body?.type === "admin" ? "admin" : req.body?.type === "instructor" ? "instructor" : null;
    const id = Number(req.body?.id);
    const email = normalizeEmail(req.body?.email);
    if (!type || !id) return res.json({ success: false, error: "Pick a staff member" });
    if (!email) return res.json({ success: false, error: "Enter an email" });
    if (type === "admin" && !isAdmin(req)) return res.status(403).json({ success: false, error: "Only an admin can change an admin's email" });

    const err = await staffEmailError(email, { type, id });
    if (err) return res.json({ success: false, error: err });

    const table = type === "admin" ? "admins" : "instructors";
    const [[before]] = await dbPool.query(`SELECT email FROM ${table} WHERE id = ? AND school_id = ?`, [id, req.schoolId]);
    if (!before) return res.json({ success: false, error: "Staff member not found" });
    await dbPool.query(`UPDATE ${table} SET email = ? WHERE id = ? AND school_id = ?`, [email, id, req.schoolId]);
    await logAudit(req, { action: "staff.email_change", entityType: type, entityId: id, details: { from: before.email || null, to: email } });
    res.json({ success: true, email });
  } catch (err) { next(err); }
});

router.get("/app-users", requireOffice, async (req, res, next) => {
  try {
    const q = String(req.query.q ?? "").trim();
    const type = String(req.query.type ?? "");
    const where = ["u.deleted_at IS NULL", "u.app_registered_at IS NOT NULL", "u.school_id = ?"];
    const params = [req.schoolId];
    if (q) {
      where.push("(u.email LIKE ? OR u.full_name LIKE ? OR u.mobile_no LIKE ?)");
      params.push(`%${q}%`, `%${q}%`, `%${q}%`);
    }
    if (type === "student") where.push("u.source = 'student'");
    if (type === "public") where.push("u.source = 'app_register'");
    const [rows] = await dbPool.query(
      `SELECT u.id, u.full_name, u.email, u.mobile_no, u.source, u.app_registered_at, u.last_login_at,
              u.last_seen_at, u.total_attempts, u.best_score, u.last_result
       FROM exam_users u WHERE ${where.join(" AND ")}
       ORDER BY u.app_registered_at DESC LIMIT 500`, params);
    const [[counts]] = await dbPool.query(
      `SELECT COUNT(*) AS total, SUM(source = 'student') AS students, SUM(source = 'app_register') AS public_users,
              SUM(app_registered_at >= NOW() - INTERVAL 7 DAY) AS last_7_days
       FROM exam_users WHERE deleted_at IS NULL AND app_registered_at IS NOT NULL AND school_id = ?`, [req.schoolId]);
    res.json({ success: true, users: rows, counts });
  } catch (err) { next(err); }
});

router.get("/website-login", requireOffice, async (req, res, next) => {
  try {
    const blockers = (await staffWithProblems(req.schoolId))
      .filter(s => s.role !== "Instructor")      // only admins and managers use the website
      .map(s => ({ name: s.name, role: s.role, problem: s.problem }));
    res.json({ success: true, password_login: await passwordLoginOn(), blockers, can_change: isAdmin(req) });
  } catch (err) { next(err); }
});

router.put("/website-login", requireOffice, async (req, res, next) => {
  try {
    if (!isAdmin(req)) return res.status(403).json({ success: false, error: "Only an admin can change how the website login works" });
    const on = req.body?.password_login !== false;
    if (!on) {
      const blockers = (await staffWithProblems(req.schoolId)).filter(s => s.role !== "Instructor");
      if (blockers.length) {
        return res.json({ success: false, error: `${blockers.length} admin/manager ${blockers.length === 1 ? "account doesn't" : "accounts don't"} have their own email yet. Fix them first, or they'll be locked out.` });
      }
    }
    await dbPool.query(
      "INSERT INTO app_settings (`key`, value, label, updated_at) VALUES (?, ?, 'Website password login', NOW()) ON DUPLICATE KEY UPDATE value = VALUES(value), updated_at = NOW()",
      [PASSWORD_LOGIN_KEY, on ? "true" : "false"]);
    await logAudit(req, { action: on ? "website_login.password_on" : "website_login.password_off", entityType: "school", entityId: req.schoolId });
    res.json({ success: true, password_login: on });
  } catch (err) { next(err); }
});


const REMIND_EVERY_DAYS = 7;

router.post("/email-reminders", requireOffice, async (req, res, next) => {
  try {
    const { students } = await studentsWithProblems(req.schoolId);
    const withApp = students.filter(s => s.has_app);
    const due = withApp.filter(s => !s.reminded_at || Date.now() - new Date(s.reminded_at).getTime() > REMIND_EVERY_DAYS * 86400000);
    let sent = 0, failed = 0;
    for (const s of due) {
      try {
        const r = await sendPushToPerson("student", s.booking_id, {
          title: "Add your email",
          body: "Your email on file isn't correct. Open Profile in the app and add your own email so you can keep signing in.",
          data: { screen: "UpdateEmail" },
        });
        if (r.sent > 0) {
          sent++;
          await dbPool.query("UPDATE bookings SET email_reminder_at = NOW() WHERE id = ? AND school_id = ?", [s.booking_id, req.schoolId]);
        } else failed++;
      } catch (e) {
        failed++;
        console.error("EMAIL REMINDER PUSH ERROR:", e.message);
      }
    }
    await logAudit(req, { action: "students.email_reminder", entityType: "school", entityId: req.schoolId, details: { sent, failed } });
    res.json({
      success: true, sent, failed,
      no_app: students.length - withApp.length,
      recently_reminded: withApp.length - due.length,
    });
  } catch (err) { next(err); }
});

export default router;
