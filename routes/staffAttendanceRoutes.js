// Staff attendance register (Instructors → Attendance).
//
//   * Every instructor, manager and admin is listed per day with their phone
//     number; an admin/manager marks each one Present or Absent. Clock-in /
//     clock-out records (instructor_attendance) are shown as a hint only — a
//     person always makes the final call (staff_daily_status).
//   * Each person has duty times (1 full-day shift, or 2 split shifts) and a
//     salary. When a shift's start passes by 10 minutes with no clock-in — or
//     its end passes by 10 minutes and they're still clocked in — admins and
//     the branch managers get a push alarm (runStaffAttendanceAlarms, cron).
//     Instructors with no duty times set fall back to a 07:15 clock-in alarm.
//   * Marking an instructor absent for today cancels the classes they still have
//     today and tells those customers (push, email, WhatsApp). A class already
//     given to another instructor isn't theirs, so it goes ahead. Undoing the
//     mark brings back the classes that haven't started (classCancellation.js).
import express from "express";
import {
  dbPool, requireAdmin, logAudit, claimNotificationOnce,
} from "../server.js";
import { sendPushToPerson } from "../public/service/pushNotification.service.js";
import { toMin, hhmm, isYmd, alarmsFor } from "./staffAttendanceRules.js";
import { verifyLockPassword } from "./lockPassword.js";
import {
  findClassesToCancel, cancelClasses, restoreClasses, toCancelRecord, refreshStatuses,
  notifyCancellations, notifyRestored,
} from "./classCancellation.js";
import { addDays } from "./carMaintenanceRules.js";

const router = express.Router();

const isAdmin = req => req.session?.adminRole === "admin";
const canMark = req => ["admin", "manager"].includes(req.session?.adminRole);


// "Now" from the DB, which runs in IST — Node's clock may be UTC.
async function istNow() {
  const [[r]] = await dbPool.query(
    `SELECT DATE_FORMAT(NOW(), '%Y-%m-%d') AS d, DATE_FORMAT(NOW(), '%H:%i') AS t,
            DATE_FORMAT(NOW(), '%Y-%m-%d %H:%i:%s') AS ts, DAYOFWEEK(NOW()) AS dow`
  );
  return { date: r.d, moment: `${r.d} ${r.t}`, timestamp: r.ts, minutes: toMin(r.t), isSunday: Number(r.dow) === 1 };
}

// Everyone on the register: instructors + managers (instructors table) and
// admins (admins table). person_type is the table: 'instructor' | 'admin'.
async function loadStaff(schoolId) {
  const [inst] = await dbPool.query(
    `SELECT id, instructor_name AS name, role, mobile_no, branch, branch2,
            shift_count, shift1_start, shift1_end, shift2_start, shift2_end, salary
     FROM instructors WHERE school_id = ? AND is_active = 1
     ORDER BY FIELD(LOWER(role), 'manager', 'instructor'), instructor_name`,
    [schoolId]
  );
  const [adm] = await dbPool.query(
    `SELECT id, COALESCE(NULLIF(full_name, ''), username) AS name, mobile_no,
            shift_count, shift1_start, shift1_end, shift2_start, shift2_end, salary
     FROM admins WHERE school_id = ? AND is_active = 1 ORDER BY name`,
    [schoolId]
  );
  const shape = (r, personType, role) => ({
    person_type: personType,
    person_id: r.id,
    name: r.name,
    role,
    mobile_no: r.mobile_no || "",
    branch: r.branch || "",
    branch2: r.branch2 || "",
    shift_count: Number(r.shift_count) === 2 ? 2 : 1,
    shift1_start: hhmm(r.shift1_start),
    shift1_end: hhmm(r.shift1_end),
    shift2_start: hhmm(r.shift2_start),
    shift2_end: hhmm(r.shift2_end),
    salary: r.salary == null ? null : Number(r.salary),
  });
  return [
    ...inst.map(r => shape(r, "instructor", (r.role || "").toLowerCase() === "manager" ? "Manager" : "Instructor")),
    ...adm.map(r => shape(r, "admin", "Admin")),
  ];
}

// Clock rows key: instructor_attendance.person_type is 'instructor' or
// 'manager' for people in the instructors table, 'admin' for admins.
const clockKey = (personType, id) => `${personType === "admin" ? "admin" : "instructor"}:${id}`;

async function loadClocks(schoolId, date) {
  const [rows] = await dbPool.query(
    `SELECT instructor_id, person_type,
            DATE_FORMAT(clock_in, '%H:%i') AS clock_in, DATE_FORMAT(clock_out, '%H:%i') AS clock_out
     FROM instructor_attendance WHERE school_id = ? AND date = ? ORDER BY clock_in`,
    [schoolId, date]
  );
  const map = new Map();
  rows.forEach(r => {
    const key = clockKey(r.person_type, r.instructor_id);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push({ in: r.clock_in, out: r.clock_out });
  });
  return map;
}

async function loadStatuses(schoolId, date) {
  const [rows] = await dbPool.query(
    `SELECT person_type, person_id, status, note, marked_by_type, customers_notified,
            DATE_FORMAT(marked_at, '%H:%i') AS marked_at,
            DATE_FORMAT(customers_notified_at, '%H:%i') AS customers_notified_at
     FROM staff_daily_status WHERE school_id = ? AND date = ?`,
    [schoolId, date]
  );
  return new Map(rows.map(r => [`${r.person_type}:${r.person_id}`, r]));
}

async function loadLeaves(schoolId, date) {
  const [rows] = await dbPool.query(
    `SELECT instructor_id, leave_type FROM leave_requests
     WHERE school_id = ? AND status = 'Approved' AND leave_from <= ? AND leave_to >= ?`,
    [schoolId, date, date]
  );
  return new Map(rows.map(r => [r.instructor_id, r.leave_type]));
}

// Today's open alarms for a school. A missed clock-in is cleared once someone
// marks the person (present or absent) or they're on approved leave.
export async function computeStaffAlarms(schoolId) {
  const now = await istNow();
  if (now.isSunday) return { date: now.date, alarms: [] };
  const [staff, clocks, statuses, leaves] = await Promise.all([
    loadStaff(schoolId), loadClocks(schoolId, now.date), loadStatuses(schoolId, now.date), loadLeaves(schoolId, now.date),
  ]);
  const alarms = [];
  for (const p of staff) {
    if (p.person_type === "instructor" && leaves.has(p.person_id)) continue;
    const marked = statuses.get(`${p.person_type}:${p.person_id}`);
    const list = alarmsFor(p, clocks.get(clockKey(p.person_type, p.person_id)) || [], now.minutes, now.date)
      .filter(a => !(a.kind === "missed_clock_in" && marked));
    list.forEach(a => alarms.push({ ...a, person_type: p.person_type, person_id: p.person_id, name: p.name, role: p.role, mobile_no: p.mobile_no, branch: p.branch, branch2: p.branch2 }));
  }
  return { date: now.date, alarms };
}

// Cron entry point (every 5 min): push each new alarm once to every active
// admin and to the managers of the person's branch.
export async function runStaffAttendanceAlarms() {
  const [schools] = await dbPool.query(
    `SELECT DISTINCT school_id FROM instructors WHERE is_active = 1
     UNION SELECT DISTINCT school_id FROM admins WHERE is_active = 1`
  );
  for (const { school_id: schoolId } of schools) {
    const { date, alarms } = await computeStaffAlarms(schoolId);
    if (!alarms.length) continue;
    const [admins] = await dbPool.query(`SELECT id FROM admins WHERE school_id = ? AND is_active = 1`, [schoolId]);
    const [managers] = await dbPool.query(
      `SELECT id, TRIM(branch) AS branch, TRIM(COALESCE(branch2, '')) AS branch2
       FROM instructors WHERE school_id = ? AND is_active = 1 AND LOWER(role) = 'manager'`,
      [schoolId]
    );
    for (const a of alarms) {
      if (!(await claimNotificationOnce(a.ref_key))) continue;
      const title = a.kind === "missed_clock_in"
        ? `⏰ ${a.name} hasn't clocked in`
        : `⏰ ${a.name} hasn't clocked out`;
      const body = a.kind === "missed_clock_in"
        ? `${a.role}${a.branch ? ` · ${a.branch}` : ""} — ${a.default_rule ? "not clocked in by" : `shift ${a.shift} started at`} ${a.default_rule ? a.deadline : a.expected}. Tap to mark attendance.`
        : `${a.role}${a.branch ? ` · ${a.branch}` : ""} — shift ${a.shift} ended at ${a.expected} but still clocked in. Please review.`;
      const data = { screen: "StaffAttendance", date, person_type: a.person_type, person_id: a.person_id, kind: a.kind };
      const recipients = [
        ...admins.filter(ad => !(a.person_type === "admin" && ad.id === a.person_id)).map(ad => ["admin", ad.id]),
        ...managers
          .filter(m => !(a.person_type === "instructor" && m.id === a.person_id))
          .filter(m => a.person_type === "admin" || [a.branch, a.branch2].filter(Boolean).some(b => [m.branch, m.branch2].includes(b.trim())))
          .map(m => ["instructor", m.id]),
      ];
      for (const [type, id] of recipients) {
        await sendPushToPerson(type, id, { title, body, data })
          .catch(err => console.error("[STAFF ALARM] push failed", type, id, err.message));
      }
    }
  }
}

// Classes an instructor still has today: not finished, started or marked, and
// not covered by another instructor.
const remainingClassesOf = (db, schoolId, instructorName, now) => findClassesToCancel(db, {
  schoolId, instructorName, from: now.moment, until: `${addDays(now.date, 1)} 00:00`, today: now.date,
});

// One entry per student, for the confirm dialog.
function customersOf(classes) {
  const byBooking = new Map();
  for (const c of classes) {
    if (!byBooking.has(c.bookingId)) byBooking.set(c.bookingId, { booking_id: c.bookingId, name: c.customerName, times: [] });
    byBooking.get(c.bookingId).times.push(c.time);
  }
  return [...byBooking.values()].map(c => ({ ...c, times: [...new Set(c.times)].sort() }));
}

const parseRecords = raw => { try { return JSON.parse(raw || "[]") || []; } catch { return []; } };

// Runs `work(conn)` in a transaction and returns its result.
async function inTransaction(work) {
  const conn = await dbPool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await work(conn);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
}

const KEY_SQL = "school_id = ? AND person_type = ? AND person_id = ? AND date = ?";

// Brings back what marking this person absent had cancelled. Locks the row.
async function undoCancellations(conn, schoolId, personType, personId, date, now) {
  const [[row]] = await conn.query(`SELECT cancelled_classes FROM staff_daily_status WHERE ${KEY_SQL} FOR UPDATE`,
    [schoolId, personType, personId, date]);
  const records = parseRecords(row?.cancelled_classes);
  if (!records.length) return { restored: [], kept: [] };
  return restoreClasses(conn, records, { schoolId, reason: "instructor_absent", now: now.moment });
}

// After the undo has committed: statuses, customer messages, audit. Returns
// the part of the response that tells the office what happened.
async function finishUndo(req, personType, personId, date, { restored, kept }) {
  if (!restored.length && !kept.length) return { restored: 0, kept: 0 };
  await refreshStatuses([...restored, ...kept]);
  const informed = await notifyRestored(req.schoolId, restored);
  await logAudit(req, { action: "staff_attendance.classes_restored", entityType: personType, entityId: personId, details: { date, restored: restored.length, kept: kept.length, informed } });
  return { restored: restored.length, kept: kept.length, informed };
}

/* ───────────────────────── Routes ───────────────────────── */

// The register for one day.
router.get("/day", requireAdmin, async (req, res, next) => {
  try {
    const now = await istNow();
    const date = isYmd(req.query.date) ? req.query.date : now.date;
    const [staff, clocks, statuses, leaves] = await Promise.all([
      loadStaff(req.schoolId), loadClocks(req.schoolId, date), loadStatuses(req.schoolId, date), loadLeaves(req.schoolId, date),
    ]);
    const showSalary = isAdmin(req);
    const rows = staff.map(p => {
      const c = clocks.get(clockKey(p.person_type, p.person_id)) || [];
      const leave = p.person_type === "instructor" ? leaves.get(p.person_id) || null : null;
      const st = statuses.get(`${p.person_type}:${p.person_id}`) || null;
      return {
        ...p,
        salary: showSalary ? p.salary : undefined,
        clocks: c,
        on_leave: leave,
        status: st?.status || null,
        status_note: st?.note || null,
        marked_at: st?.marked_at || null,
        customers_notified: st?.customers_notified || 0,
        customers_notified_at: st?.customers_notified_at || null,
        // What the clock data suggests — the admin still decides.
        suggestion: c.length ? "present" : (leave ? "leave" : "absent"),
        alarms: date === now.date && !now.isSunday ? alarmsFor(p, c, now.minutes, date).filter(a => !(a.kind === "missed_clock_in" && st)) : [],
      };
    });
    res.json({ success: true, date, today: now.date, can_mark: canMark(req), can_edit_duty: isAdmin(req), staff: rows });
  } catch (err) { next(err); }
});

// Open alarms right now — the web panel polls this for its alarm banner.
router.get("/alarms", requireAdmin, async (req, res, next) => {
  try {
    const { date, alarms } = await computeStaffAlarms(req.schoolId);
    res.json({ success: true, date, alarms });
  } catch (err) { next(err); }
});

// Whose classes would be cancelled if this instructor were marked absent now.
router.get("/absence-impact/:personId", requireAdmin, async (req, res, next) => {
  try {
    const [[inst]] = await dbPool.query(
      `SELECT instructor_name FROM instructors WHERE id = ? AND school_id = ?`,
      [req.params.personId, req.schoolId]
    );
    if (!inst) return res.json({ success: true, customers: [] });
    res.json({ success: true, customers: customersOf(await remainingClassesOf(dbPool, req.schoolId, inst.instructor_name, await istNow())) });
  } catch (err) { next(err); }
});

// Mark present / absent. An instructor marked absent for today has their
// remaining classes cancelled and the customers told, always: older app builds
// send notify_customers=false for "No, just mark absent", but a class that
// isn't happening must not stay on the customer's schedule. Changing absent to
// present undoes it.
router.post("/mark", requireAdmin, async (req, res, next) => {
  if (!canMark(req)) return res.status(403).json({ success: false, error: "Only an admin or manager can mark attendance" });
  const { person_type, person_id, status, note } = req.body || {};
  try {
    const now = await istNow();
    const date = isYmd(req.body?.date) ? req.body.date : now.date;
    if (!["instructor", "admin"].includes(person_type)) return res.json({ success: false, error: "Invalid person type" });
    if (!["present", "absent"].includes(status)) return res.json({ success: false, error: "Status must be present or absent" });
    if (date > now.date) return res.json({ success: false, error: "Can't mark attendance for a future date" });

    const [[person]] = person_type === "admin"
      ? await dbPool.query(`SELECT id, COALESCE(NULLIF(full_name, ''), username) AS name FROM admins WHERE id = ? AND school_id = ?`, [person_id, req.schoolId])
      : await dbPool.query(`SELECT id, instructor_name AS name FROM instructors WHERE id = ? AND school_id = ?`, [person_id, req.schoolId]);
    if (!person) return res.json({ success: false, error: "Person not found" });

    // Lock: once someone is marked present/absent for a day, changing it
    // needs the admin lock password.
    const [[existing]] = await dbPool.query(
      `SELECT status FROM staff_daily_status WHERE school_id = ? AND person_type = ? AND person_id = ? AND date = ?`,
      [req.schoolId, person_type, person.id, date]
    );
    if (existing && existing.status !== status) {
      const pw = await verifyLockPassword(req, req.body?.password);
      if (!pw.ok) {
        return res.json({
          success: false, locked: true,
          error: pw.missing ? `${person.name} is already marked ${existing.status}. Enter the admin password to change it.` : pw.error,
        });
      }
    }

    const cancelling = status === "absent" && person_type === "instructor" && date === now.date;
    const key = [req.schoolId, person_type, person.id, date];
    const { cancelled, undone } = await inTransaction(async conn => {
      await conn.query(
        `INSERT INTO staff_daily_status (school_id, person_type, person_id, person_name, date, status, note, marked_by_id, marked_by_type, marked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())
         ON DUPLICATE KEY UPDATE status = VALUES(status), note = VALUES(note), person_name = VALUES(person_name),
           marked_by_id = VALUES(marked_by_id), marked_by_type = VALUES(marked_by_type), marked_at = NOW()`,
        [req.schoolId, person_type, person.id, person.name, date, status, (note || "").trim().slice(0, 255) || null,
         req.session.adminId, req.session.adminRole]
      );
      if (status === "present") {
        const undone = await undoCancellations(conn, req.schoolId, person_type, person.id, date, now);
        await conn.query(
          `UPDATE staff_daily_status SET cancelled_classes = NULL, customers_notified = 0, customers_notified_at = NULL WHERE ${KEY_SQL}`, key
        );
        return { cancelled: [], undone };
      }
      if (!cancelling) return { cancelled: [], undone: null };
      const cancelled = await cancelClasses(conn, await remainingClassesOf(conn, req.schoolId, person.name, now), {
        schoolId: req.schoolId, actorId: req.session.adminId, actorType: req.session.adminRole, reason: "instructor_absent",
      });
      if (cancelled.length) {
        const [[row]] = await conn.query(`SELECT cancelled_classes FROM staff_daily_status WHERE ${KEY_SQL}`, key);
        const records = [...parseRecords(row?.cancelled_classes), ...cancelled.map(c => toCancelRecord(c, now.timestamp))];
        await conn.query(`UPDATE staff_daily_status SET cancelled_classes = ? WHERE ${KEY_SQL}`, [JSON.stringify(records), ...key]);
      }
      return { cancelled, undone: null };
    });
    await logAudit(req, { action: `staff_attendance.${status}`, entityType: person_type, entityId: person.id, details: { date, cancelled: cancelled.length } });

    if (undone) {
      return res.json({ success: true, notified: 0, cancelled: 0, ...await finishUndo(req, person_type, person.id, date, undone) });
    }
    if (!cancelled.length) return res.json({ success: true, notified: 0, cancelled: 0 });

    await refreshStatuses(cancelled);
    const informed = await notifyCancellations(req.schoolId, cancelled, { reason: "instructor_absent" });
    await dbPool.query(
      `UPDATE staff_daily_status SET customers_notified_at = NOW(), customers_notified = customers_notified + ? WHERE ${KEY_SQL}`,
      [informed.reached, ...key]
    );
    await logAudit(req, { action: "staff_attendance.customers_informed", entityType: person_type, entityId: person.id, details: { date, ...informed } });
    // `notified` = customers a message really reached (what older apps show).
    res.json({ success: true, notified: informed.reached, cancelled: cancelled.length, informed });
  } catch (err) { next(err); }
});

// Undo a mark, bringing back any classes it cancelled (back to "not marked").
router.delete("/mark", requireAdmin, async (req, res, next) => {
  if (!canMark(req)) return res.status(403).json({ success: false, error: "Only an admin or manager can change attendance" });
  const { person_type, person_id, date } = req.body || {};
  try {
    if (!isYmd(date)) return res.json({ success: false, error: "Date required" });
    const pw = await verifyLockPassword(req, req.body?.password);
    if (!pw.ok) {
      return res.json({
        success: false, locked: true,
        error: pw.missing ? "Enter the admin password to clear a marked attendance." : pw.error,
      });
    }
    const now = await istNow();
    const undone = await inTransaction(async conn => {
      const result = await undoCancellations(conn, req.schoolId, person_type, person_id, date, now);
      await conn.query(`DELETE FROM staff_daily_status WHERE ${KEY_SQL}`, [req.schoolId, person_type, person_id, date]);
      return result;
    });
    await logAudit(req, { action: "staff_attendance.clear", entityType: person_type, entityId: person_id, details: { date } });
    res.json({ success: true, ...await finishUndo(req, person_type, person_id, date, undone) });
  } catch (err) { next(err); }
});

router.get("/duty/:personType/:personId", requireAdmin, async (req, res, next) => {
  try {
    const staff = await loadStaff(req.schoolId);
    const p = staff.find(s => s.person_type === req.params.personType && String(s.person_id) === String(req.params.personId));
    if (!p) return res.json({ success: false, error: "Person not found" });
    res.json({ success: true, person: { ...p, salary: isAdmin(req) ? p.salary : undefined }, can_edit: isAdmin(req) });
  } catch (err) { next(err); }
});

// Duty times + salary (admins only — salary is private).
router.put("/duty/:personType/:personId", requireAdmin, async (req, res, next) => {
  if (!isAdmin(req)) return res.status(403).json({ success: false, error: "Only an admin can change duty times and salary" });
  const { personType, personId } = req.params;
  const table = personType === "admin" ? "admins" : personType === "instructor" ? "instructors" : null;
  if (!table) return res.json({ success: false, error: "Invalid person type" });
  const b = req.body || {};
  const shiftCount = Number(b.shift_count) === 2 ? 2 : 1;
  const t = v => {
    if (v == null || v === "") return null;
    return /^\d{2}:\d{2}$/.test(v) ? `${v}:00` : undefined;
  };
  const times = { s1: t(b.shift1_start), e1: t(b.shift1_end), s2: shiftCount === 2 ? t(b.shift2_start) : null, e2: shiftCount === 2 ? t(b.shift2_end) : null };
  if (Object.values(times).some(v => v === undefined)) return res.json({ success: false, error: "Times must be HH:MM" });
  if (!times.s1 || !times.e1) return res.json({ success: false, error: "Shift 1 start and end time are required" });
  if (times.e1 <= times.s1) return res.json({ success: false, error: "Shift 1 must end after it starts" });
  if (shiftCount === 2) {
    if (!times.s2 || !times.e2) return res.json({ success: false, error: "Shift 2 start and end time are required" });
    if (times.s2 < times.e1) return res.json({ success: false, error: "Shift 2 must start after shift 1 ends" });
    if (times.e2 <= times.s2) return res.json({ success: false, error: "Shift 2 must end after it starts" });
  }
  const salary = b.salary === "" || b.salary == null ? null : Number(b.salary);
  if (salary != null && (!Number.isFinite(salary) || salary < 0)) return res.json({ success: false, error: "Salary must be a positive number" });
  try {
    const [r] = await dbPool.query(
      `UPDATE ${table} SET shift_count = ?, shift1_start = ?, shift1_end = ?, shift2_start = ?, shift2_end = ?, salary = ?
       WHERE id = ? AND school_id = ?`,
      [shiftCount, times.s1, times.e1, times.s2, times.e2, salary, personId, req.schoolId]
    );
    if (!r.affectedRows) return res.json({ success: false, error: "Person not found" });
    await logAudit(req, { action: "staff.duty_update", entityType: personType, entityId: Number(personId), details: { shift_count: shiftCount, ...times, salary } });
    res.json({ success: true });
  } catch (err) { next(err); }
});

// Month summary: present / absent / unmarked days per person, with salary.
router.get("/summary", requireAdmin, async (req, res, next) => {
  try {
    const now = await istNow();
    const month = /^\d{4}-\d{2}$/.test(req.query.month || "") ? req.query.month : now.date.slice(0, 7);
    const first = `${month}-01`;
    const [[{ last }]] = await dbPool.query(`SELECT DATE_FORMAT(LAST_DAY(?), '%Y-%m-%d') AS last`, [first]);
    const until = last < now.date ? last : now.date;
    // Working days so far (Mon–Sat) in the month.
    let workingDays = 0;
    if (first <= until) {
      for (let d = new Date(`${first}T00:00:00Z`); d.toISOString().slice(0, 10) <= until; d.setUTCDate(d.getUTCDate() + 1)) {
        if (d.getUTCDay() !== 0) workingDays++;
      }
    }
    const staff = await loadStaff(req.schoolId);
    const [rows] = await dbPool.query(
      `SELECT person_type, person_id, SUM(status = 'present') AS present, SUM(status = 'absent') AS absent
       FROM staff_daily_status WHERE school_id = ? AND date BETWEEN ? AND ?
       GROUP BY person_type, person_id`,
      [req.schoolId, first, last]
    );
    const counts = new Map(rows.map(r => [`${r.person_type}:${r.person_id}`, r]));
    const showSalary = isAdmin(req);
    res.json({
      success: true, month, working_days: workingDays,
      staff: staff.map(p => {
        const c = counts.get(`${p.person_type}:${p.person_id}`) || {};
        const present = Number(c.present) || 0, absent = Number(c.absent) || 0;
        return {
          person_type: p.person_type, person_id: p.person_id, name: p.name, role: p.role, mobile_no: p.mobile_no,
          shift_count: p.shift_count, salary: showSalary ? p.salary : undefined,
          present, absent, unmarked: Math.max(0, workingDays - present - absent),
        };
      }),
    });
  } catch (err) { next(err); }
});

export default router;
