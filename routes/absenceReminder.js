// Reminder for students who stop coming: on the 4th class day in a row without
// a lesson they get one app notification and one email saying the course is
// only valid for 28 days. Coming back and stopping again earns a new reminder.
// Run daily by a cron in server.js; the rules are in absenceReminderRules.js.
import { dbPool, claimNotificationOnce } from "../server.js";
import { sendPushToPerson } from "../public/service/pushNotification.service.js";
import { sendAbsenceReminderEmail } from "../public/service/sesEmail.service.js";
import { normalizeEmail, isPlaceholderEmail, resolveEmailOwner } from "./emailIdentity.js";
import { MAINTENANCE_DELETED_BY } from "./carMaintenanceRules.js";
import { absentSince, isReminderDue, COURSE_VALIDITY_DAYS } from "./absenceReminderRules.js";

const PUSH = {
  title: "We miss you in class! 🚗",
  body: `Your course is valid for only ${COURSE_VALIDITY_DAYS} days. Please come regularly. ` +
        `કોર્સની વેલિડિટી માત્ર ${COURSE_VALIDITY_DAYS} દિવસની જ છે, નિયમિત આવો.`,
  data: { screen: "Classes" },
};

// Days the school cancelled a class because the car was in maintenance
// (cancelClasses in carMaintenance.js): the student isn't absent on those.
async function loadMaintenanceDays(bookingIds) {
  const days = new Map();
  if (!bookingIds.length) return days;
  const [rows] = await dbPool.query(
    `SELECT booking_id, DATE_FORMAT(date, '%Y-%m-%d') AS day FROM attendance
     WHERE booking_id IN (?) AND present = 0 AND change_source = 'car_maintenance'
     UNION
     SELECT booking_id, DATE_FORMAT(date, '%Y-%m-%d') AS day FROM schedule_slots_deletions
     WHERE booking_id IN (?) AND deleted_by_name = ?`,
    [bookingIds, bookingIds, MAINTENANCE_DELETED_BY]
  );
  for (const r of rows) {
    if (!days.has(r.booking_id)) days.set(r.booking_id, []);
    days.get(r.booking_id).push(r.day);
  }
  return days;
}

// Active = approved, started, not on hold, completed or expired. A lesson
// counts from any source: marked attendance, an extra slot, or a started trip
// (which may still be waiting for a manager's approval).
async function loadActiveBookings() {
  const [rows] = await dbPool.query(
    `SELECT b.id, b.school_id, b.customer_name, b.mobile_no, b.email, b.extended_days,
            DATE_FORMAT(b.starting_from, '%Y-%m-%d') AS starting_from,
            DATE_FORMAT(b.resume_from, '%Y-%m-%d') AS resume_from,
            DATE_FORMAT(b.approved_at, '%Y-%m-%d') AS approved_on,
            (SELECT DATE_FORMAT(MAX(a.date), '%Y-%m-%d') FROM attendance a
             WHERE a.booking_id = b.id AND a.present = 1 AND a.date <= CURDATE()) AS last_attendance,
            (SELECT DATE_FORMAT(MAX(ss.date), '%Y-%m-%d') FROM schedule_slots ss
             WHERE ss.booking_id = b.id AND ss.present = 1 AND ss.date <= CURDATE()) AS last_slot,
            (SELECT DATE_FORMAT(MAX(t.started_at), '%Y-%m-%d') FROM driver_trips t
             WHERE t.booking_id = b.id) AS last_trip,
            DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS today
     FROM bookings b
     WHERE b.attendance_status = 'Active' AND b.hold_status = 0 AND b.starting_from <= CURDATE()`
  );
  const cancelled = await loadMaintenanceDays(rows.map(r => r.id));
  return rows.map(r => ({
    ...r,
    cancelled_days: cancelled.get(r.id) ?? [],
    last_present: [r.last_attendance, r.last_slot, r.last_trip].filter(Boolean).sort().pop() ?? null,
  }));
}

// Sends at most once per absence. A failed send gives its claim back so the
// next day's run can try again.
async function sendOnce(refKey, send) {
  if (!(await claimNotificationOnce(refKey))) return false;
  try {
    return await send();
  } catch (err) {
    await dbPool.query(`DELETE FROM notification_log WHERE ref_key = ?`, [refKey]);
    throw err;
  }
}

// The app registers a phone under whichever of the student's bookings they
// signed in with, so try all of that student's bookings.
async function pushToStudent(b, push) {
  const [own] = await dbPool.query(
    `SELECT id FROM bookings WHERE school_id = ? AND customer_name = ? AND mobile_no = ?`,
    [b.school_id, b.customer_name, b.mobile_no]
  );
  const ids = new Set([b.id, ...own.map(r => r.id)]);
  let sent = 0;
  for (const id of ids) sent += (await push("student", id, PUSH)).sent;
  return sent > 0;
}

// Skips made-up addresses and ones shared by several people.
async function emailStudent(b, sendEmail) {
  const email = normalizeEmail(b.email);
  if (isPlaceholderEmail(email)) return false;
  if ((await resolveEmailOwner(email)).kind !== "student") return false;
  await sendEmail(email, { customerName: b.customer_name, lastPresent: b.last_present });
  return true;
}

export async function runAbsenceReminders({ push = sendPushToPerson, sendEmail = sendAbsenceReminderEmail } = {}) {
  // Set to "off" on development machines so they never message real students.
  if (process.env.ABSENCE_REMINDERS === "off") return null;

  const due = (await loadActiveBookings()).filter(b => isReminderDue(b, b.today));
  const result = { due: due.length, pushed: 0, emailed: 0 };
  for (const b of due) {
    const ref = `absent|${b.id}|${absentSince(b)}`;
    try {
      if (await sendOnce(`${ref}|push`, () => pushToStudent(b, push))) result.pushed++;
    } catch (err) {
      console.error("[ABSENCE REMINDER] push failed for booking", b.id, err.message);
    }
    try {
      if (await sendOnce(`${ref}|email`, () => emailStudent(b, sendEmail))) result.emailed++;
    } catch (err) {
      console.error("[ABSENCE REMINDER] email failed for booking", b.id, err.message);
    }
  }
  console.log(`[ABSENCE REMINDER] ${result.due} due, ${result.pushed} notified, ${result.emailed} emailed`);
  return result;
}
