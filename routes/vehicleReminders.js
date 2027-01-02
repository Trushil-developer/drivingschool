// "My Vehicle" in the student app: students (past ones too) save their own
// vehicles and get a notification before insurance, PUC, service, licence or
// EMI dates. A student's rows are found through all their bookings (same name +
// mobile), like /api/student/bookings. Date rules: vehicleReminderRules.js.

import express from "express";
import { dbPool, requireExamUser, isAppFeatureEnabled, claimNotificationOnce } from "../server.js";
import { pushToStudent } from "./classCancellation.js";
import { fmtDate } from "./carMaintenanceRules.js";
import {
  REMINDER_TYPES, REPEAT_MONTHS, VEHICLE_KINDS, isValidDate, dayOf, daysBetween, nextDueDate, noticeDays,
} from "./vehicleReminderRules.js";

const router = express.Router();
const FEATURE = "feature_vehicle_reminders";
const MAX_VEHICLES = 10;
const MAX_REMINDERS = 50;

const fail = (res, error) => res.json({ success: false, error });
const text = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "") || null;

async function istToday() {
  const [[r]] = await dbPool.query(`SELECT DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS d`);
  return r.d;
}

// Ids of every booking of the signed-in student.
export async function ownBookingIds(loginBookingId) {
  const [rows] = await dbPool.query(
    `SELECT b.id FROM bookings a
     JOIN bookings b ON b.school_id = a.school_id AND b.customer_name = a.customer_name AND b.mobile_no = a.mobile_no
     WHERE a.id = ?`,
    [loginBookingId]
  );
  return [...new Set([loginBookingId, ...rows.map(r => r.id)])];
}

// Called when a student deletes their app account.
export async function deleteVehicleData(loginBookingId) {
  if (!loginBookingId) return;
  const ids = await ownBookingIds(loginBookingId);
  await dbPool.query(`DELETE FROM vehicle_reminders WHERE booking_id IN (?)`, [ids]);
  await dbPool.query(`DELETE FROM student_vehicles WHERE booking_id IN (?)`, [ids]);
}

router.use(requireExamUser, async (req, res, next) => {
  try {
    if (!req.session.examUser.login_booking_id) return fail(res, "Only students of the school can use this");
    if (!(await isAppFeatureEnabled(FEATURE))) return fail(res, "This feature is currently unavailable");
    req.bookingIds = await ownBookingIds(req.session.examUser.login_booking_id);
    next();
  } catch (err) { next(err); }
});

router.get("/", async (req, res, next) => {
  try {
    const today = await istToday();
    const [vehicles] = await dbPool.query(
      `SELECT id, kind, name, number_plate FROM student_vehicles WHERE booking_id IN (?) ORDER BY id`, [req.bookingIds]
    );
    const [reminders] = await dbPool.query(
      `SELECT id, vehicle_id, type, title, DATE_FORMAT(due_date, '%Y-%m-%d') AS due_date, repeat_months
       FROM vehicle_reminders WHERE booking_id IN (?) ORDER BY due_date, id`, [req.bookingIds]
    );
    res.json({
      success: true, today, vehicles,
      reminders: reminders.map(r => ({ ...r, days_left: daysBetween(today, r.due_date) })),
    });
  } catch (err) { next(err); }
});

/* ── Vehicles ── */

function readVehicle(body) {
  const v = {
    kind: VEHICLE_KINDS.includes(body?.kind) ? body.kind : "car",
    name: text(body?.name, 60),
    number_plate: text(body?.number_plate, 15)?.toUpperCase() ?? null,
  };
  return v.name ? v : null;
}

router.post("/vehicles", async (req, res, next) => {
  try {
    const v = readVehicle(req.body);
    if (!v) return fail(res, "Vehicle name is required");
    const [[{ n }]] = await dbPool.query(`SELECT COUNT(*) AS n FROM student_vehicles WHERE booking_id IN (?)`, [req.bookingIds]);
    if (n >= MAX_VEHICLES) return fail(res, `You can save up to ${MAX_VEHICLES} vehicles`);
    const [r] = await dbPool.query(
      `INSERT INTO student_vehicles (school_id, booking_id, kind, name, number_plate) VALUES (?, ?, ?, ?, ?)`,
      [req.schoolId, req.session.examUser.login_booking_id, v.kind, v.name, v.number_plate]
    );
    res.json({ success: true, id: r.insertId });
  } catch (err) { next(err); }
});

router.put("/vehicles/:id", async (req, res, next) => {
  try {
    const v = readVehicle(req.body);
    if (!v) return fail(res, "Vehicle name is required");
    const [r] = await dbPool.query(
      `UPDATE student_vehicles SET kind = ?, name = ?, number_plate = ? WHERE id = ? AND booking_id IN (?)`,
      [v.kind, v.name, v.number_plate, Number(req.params.id), req.bookingIds]
    );
    if (!r.affectedRows) return fail(res, "Vehicle not found");
    res.json({ success: true });
  } catch (err) { next(err); }
});

// Its reminders go with it (foreign key).
router.delete("/vehicles/:id", async (req, res, next) => {
  try {
    await dbPool.query(`DELETE FROM student_vehicles WHERE id = ? AND booking_id IN (?)`, [Number(req.params.id), req.bookingIds]);
    res.json({ success: true });
  } catch (err) { next(err); }
});

/* ── Reminders ── */

// Resolves to { value } or { error }. `currentDue` = the date being edited: an
// overdue reminder can be saved without moving its date.
async function readReminder(req, currentDue = null) {
  const b = req.body || {};
  const r = {
    type: b.type, title: text(b.title, 60), due_date: b.due_date,
    repeat_months: Number(b.repeat_months ?? 0), vehicle_id: b.vehicle_id ? Number(b.vehicle_id) : null,
  };
  if (!REMINDER_TYPES.includes(r.type)) return { error: "Choose what to be reminded about" };
  if (r.type === "custom" && !r.title) return { error: "Give the reminder a name" };
  if (r.type !== "custom") r.title = null;
  if (!REPEAT_MONTHS.includes(r.repeat_months)) return { error: "Invalid repeat" };
  if (!isValidDate(r.due_date)) return { error: "Choose a valid date" };
  if (r.due_date !== currentDue) {
    const today = await istToday();
    if (r.due_date < today) return { error: "The date can't be in the past" };
    if (daysBetween(today, r.due_date) > 366 * 40) return { error: "Choose a valid date" };
  }
  if (r.vehicle_id) {
    const [[v]] = await dbPool.query(`SELECT id FROM student_vehicles WHERE id = ? AND booking_id IN (?)`, [r.vehicle_id, req.bookingIds]);
    if (!v) return { error: "Vehicle not found" };
  }
  return { value: r };
}

async function findReminder(req) {
  const [[r]] = await dbPool.query(
    `SELECT id, DATE_FORMAT(due_date, '%Y-%m-%d') AS due_date, due_day, repeat_months
     FROM vehicle_reminders WHERE id = ? AND booking_id IN (?)`,
    [Number(req.params.id), req.bookingIds]
  );
  return r;
}

router.post("/reminders", async (req, res, next) => {
  try {
    const { value: r, error } = await readReminder(req);
    if (error) return fail(res, error);
    const [[{ n }]] = await dbPool.query(`SELECT COUNT(*) AS n FROM vehicle_reminders WHERE booking_id IN (?)`, [req.bookingIds]);
    if (n >= MAX_REMINDERS) return fail(res, `You can save up to ${MAX_REMINDERS} reminders`);
    const [ins] = await dbPool.query(
      `INSERT INTO vehicle_reminders (school_id, booking_id, vehicle_id, type, title, due_date, due_day, repeat_months)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [req.schoolId, req.session.examUser.login_booking_id, r.vehicle_id, r.type, r.title, r.due_date, dayOf(r.due_date), r.repeat_months]
    );
    res.json({ success: true, id: ins.insertId });
  } catch (err) { next(err); }
});

router.put("/reminders/:id", async (req, res, next) => {
  try {
    const old = await findReminder(req);
    if (!old) return fail(res, "Reminder not found");
    const { value: r, error } = await readReminder(req, old.due_date);
    if (error) return fail(res, error);
    const day = r.due_date === old.due_date ? old.due_day : dayOf(r.due_date);
    await dbPool.query(
      `UPDATE vehicle_reminders SET vehicle_id = ?, type = ?, title = ?, due_date = ?, due_day = ?, repeat_months = ? WHERE id = ?`,
      [r.vehicle_id, r.type, r.title, r.due_date, day, r.repeat_months, old.id]
    );
    res.json({ success: true });
  } catch (err) { next(err); }
});

// Done: a repeating reminder moves to its next date, any other is removed. The
// app sends the date it was showing, so a second tap can't skip a period.
router.post("/reminders/:id/done", async (req, res, next) => {
  try {
    const r = await findReminder(req);
    if (!r || r.due_date !== req.body?.due_date) return res.json({ success: true });
    if (!r.repeat_months) {
      await dbPool.query(`DELETE FROM vehicle_reminders WHERE id = ? AND due_date = ?`, [r.id, r.due_date]);
      return res.json({ success: true, next_due_date: null });
    }
    const next_due_date = nextDueDate(r.due_date, r.repeat_months, r.due_day, await istToday());
    await dbPool.query(`UPDATE vehicle_reminders SET due_date = ? WHERE id = ? AND due_date = ?`, [next_due_date, r.id, r.due_date]);
    res.json({ success: true, next_due_date });
  } catch (err) { next(err); }
});

router.delete("/reminders/:id", async (req, res, next) => {
  try {
    await dbPool.query(`DELETE FROM vehicle_reminders WHERE id = ? AND booking_id IN (?)`, [Number(req.params.id), req.bookingIds]);
    res.json({ success: true });
  } catch (err) { next(err); }
});

/* ── Notifications (cron in server.js) ── */

const LABEL = {
  insurance: ["Insurance", "વીમો"],
  puc: ["PUC", "PUC"],
  service: ["Service", "સર્વિસ"],
  licence: ["Driving licence", "ડ્રાઇવિંગ લાઇસન્સ"],
  emi: ["Loan EMI", "લોન EMI"],
};

export function reminderMessage(r, daysLeft) {
  const [en, gu] = LABEL[r.type] ?? [r.title, r.title];
  const vehicle = r.vehicle_name ? ` (${r.vehicle_name})` : "";
  const when = daysLeft === 0 ? "today" : daysLeft === 1 ? "tomorrow" : `in ${daysLeft} days`;
  const whenGu = daysLeft === 0 ? "આજે" : daysLeft === 1 ? "આવતીકાલે" : `${daysLeft} દિવસમાં`;
  return {
    title: `🔔 ${en}${vehicle}: due ${when}`,
    body: `Due on ${fmtDate(r.due_date)}. Tap Done in the app once it's sorted. ${gu}: ${whenGu} છેલ્લી તારીખ.`,
    data: { screen: "VehicleReminders", reminderId: r.id },
  };
}

// Each notice goes out once (claimed in notification_log). A failed one gives
// its claim back, so the cron's next run that morning tries again.
export async function runVehicleReminders({ push = pushToStudent } = {}) {
  // "off" on development machines, so they never message real students.
  if (process.env.ABSENCE_REMINDERS === "off") return null;
  if (!(await isAppFeatureEnabled(FEATURE))) return null;
  const [rows] = await dbPool.query(
    `SELECT r.id, r.school_id, r.booking_id, r.type, r.title, r.repeat_months, v.name AS vehicle_name,
            DATE_FORMAT(r.due_date, '%Y-%m-%d') AS due_date, DATEDIFF(r.due_date, CURDATE()) AS days_left
     FROM vehicle_reminders r LEFT JOIN student_vehicles v ON v.id = r.vehicle_id
     WHERE r.due_date BETWEEN CURDATE() AND CURDATE() + INTERVAL 30 DAY`
  );
  const result = { due: 0, pushed: 0 };
  for (const r of rows) {
    if (!noticeDays(r.repeat_months).includes(r.days_left)) continue;
    result.due++;
    const ref = `vehicle|${r.id}|${r.due_date}|${r.days_left}`;
    try {
      if (!(await claimNotificationOnce(ref))) continue;
      try {
        if (await push(r.school_id, r.booking_id, reminderMessage(r, r.days_left))) result.pushed++;
      } catch (err) {
        await dbPool.query(`DELETE FROM notification_log WHERE ref_key = ?`, [ref]);
        throw err;
      }
    } catch (err) {
      console.error("[VEHICLE REMINDER] failed for reminder", r.id, err.message);
    }
  }
  console.log(`[VEHICLE REMINDER] ${result.due} due, ${result.pushed} notified`);
  return result;
}

export default router;
