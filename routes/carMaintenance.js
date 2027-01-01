// Car maintenance: find and cancel every class a car has in a time window, and
// tell the students (push, email, WhatsApp) and their instructors (push).
// Used by PATCH /api/cars/:id/maintenance in routes/carsRoutes.js.
//
// A cancelled regular class is an attendance row with present=0 and
// change_source='car_maintenance' (the same shape an approved student cancel
// uses), so it doesn't count as a session and the apps stop offering it. A
// cancelled ad-hoc / make-up class is archived to schedule_slots_deletions and
// removed, like a manual delete.

import { dbPool } from "../server.js";
import { sendPushToPerson } from "../public/service/pushNotification.service.js";
import { sendClassesCancelledEmail } from "../public/service/sesEmail.service.js";
import { notifyClassesCancelled } from "../public/service/whatsapp.service.js";
import { normalizeEmail, isPlaceholderEmail, resolveEmailOwner } from "./emailIdentity.js";
import { MAINTENANCE_DELETED_BY, regularOccurrences, slotOverlaps, hasTripNear, hhmm, addDays, fmtDate, fmtTime } from "./carMaintenanceRules.js";

const pad = n => String(n).padStart(2, "0");
const localYmd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localHm = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

// Every class of `carName` overlapping [from, until) that hasn't been marked,
// started or moved to another car. from / until: 'YYYY-MM-DD HH:MM' (IST).
// Returns [{ kind: 'regular'|'adhoc', slotId, bookingId, date, time,
//            customerName, instructorName, branch }] sorted by date and time.
export async function findClassesToCancel(db, { schoolId, carName, from, until }) {
  const today = localYmd(new Date());
  const fromDay = from.slice(0, 10);
  const untilDay = until.slice(0, 10);
  const classes = [];

  const [bookings] = await db.query(
    `SELECT id, customer_name, instructor_name, TRIM(branch) AS branch,
            allotted_time, allotted_time2, allotted_time3, allotted_time4,
            DATE_FORMAT(starting_from, '%Y-%m-%d') AS starting_from,
            training_days, present_days, duration_minutes
     FROM bookings
     WHERE school_id = ? AND car_name = ? AND attendance_status IN ('Active','Pending')
       AND COALESCE(hold_status, 0) = 0 AND starting_from IS NOT NULL`,
    [schoolId, carName]
  );

  if (bookings.length) {
    const ids = bookings.map(b => b.id);
    const byId = new Map(bookings.map(b => [b.id, b]));

    const [marked] = await db.query(
      `SELECT booking_id, DATE_FORMAT(date, '%Y-%m-%d') AS date, time FROM attendance
       WHERE booking_id IN (?) AND date BETWEEN ? AND ?`,
      [ids, fromDay, untilDay]
    );
    // An ad-hoc slot at the same time on another car replaces the regular one.
    const [moved] = await db.query(
      `SELECT booking_id, DATE_FORMAT(date, '%Y-%m-%d') AS date, time FROM schedule_slots
       WHERE booking_id IN (?) AND date BETWEEN ? AND ?
         AND NULLIF(car_name, '') IS NOT NULL AND car_name <> ?`,
      [ids, fromDay, untilDay, carName]
    );
    const [tripRows] = await db.query(
      `SELECT booking_id, started_at FROM driver_trips
       WHERE booking_id IN (?) AND started_at >= ? AND started_at < DATE(?) + INTERVAL 1 DAY`,
      [ids, fromDay, untilDay]
    );
    const trips = tripRows.map(t => {
      const d = new Date(t.started_at);
      return { booking_id: t.booking_id, date: localYmd(d), time: localHm(d) };
    });

    const same = (r, o) => r.booking_id === o.bookingId && r.date === o.date;
    for (const occ of regularOccurrences(bookings, { from, until, today })) {
      if (marked.some(r => same(r, occ) && (!r.time || hhmm(r.time) === occ.time))) continue;
      if (moved.some(r => same(r, occ) && hhmm(r.time) === occ.time)) continue;
      if (hasTripNear(trips, occ.bookingId, occ.date, occ.time)) continue;
      const b = byId.get(occ.bookingId);
      classes.push({
        kind: "regular", slotId: null, bookingId: b.id, date: occ.date, time: occ.time,
        customerName: b.customer_name, instructorName: b.instructor_name, branch: b.branch,
      });
    }
  }

  // Ad-hoc / make-up / replacement classes on this car (their own car, or the
  // booking's when the slot doesn't name one). present=1 means already done.
  const [adhoc] = await db.query(
    `SELECT ss.id, ss.booking_id, DATE_FORMAT(ss.date, '%Y-%m-%d') AS date, ss.time,
            COALESCE(NULLIF(ss.instructor_name, ''), b.instructor_name) AS instructor_name,
            b.customer_name, TRIM(b.branch) AS branch, b.duration_minutes
     FROM schedule_slots ss JOIN bookings b ON b.id = ss.booking_id
     WHERE b.school_id = ? AND ss.present = 0 AND ss.date BETWEEN ? AND ?
       AND b.attendance_status IN ('Active','Pending')
       AND COALESCE(NULLIF(ss.car_name, ''), b.car_name) COLLATE utf8mb4_unicode_ci = ?`,
    [schoolId, fromDay, untilDay, carName]
  );
  const slotIds = adhoc.map(s => s.id);
  let startedSlots = new Set();
  if (slotIds.length) {
    const [rows] = await db.query(
      `SELECT DISTINCT schedule_slot_id FROM driver_trips WHERE schedule_slot_id IN (?)`, [slotIds]
    );
    startedSlots = new Set(rows.map(r => r.schedule_slot_id));
  }
  for (const s of adhoc) {
    const time = hhmm(s.time);
    if (!time || startedSlots.has(s.id)) continue;
    if (!slotOverlaps(s.date, time, s.duration_minutes, from, until)) continue;
    classes.push({
      kind: "adhoc", slotId: s.id, bookingId: s.booking_id, date: s.date, time,
      customerName: s.customer_name, instructorName: s.instructor_name, branch: s.branch,
    });
  }

  return classes.sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
}

// Cancels `classes` (from findClassesToCancel) inside the caller's
// transaction. Returns how many were actually cancelled — a class marked by an
// instructor in the meantime is left as it is.
export async function cancelClasses(conn, classes, { schoolId, actorId, actorType }) {
  let cancelled = 0;
  for (const c of classes) {
    if (c.kind === "regular") {
      const [r] = await conn.query(
        `INSERT IGNORE INTO attendance
           (school_id, booking_id, date, time, present, marked_at, marked_by_id, marked_by_type, approval_status, change_source)
         VALUES (?, ?, ?, ?, 0, NOW(), ?, ?, 'approved', 'car_maintenance')`,
        [schoolId, c.bookingId, c.date, c.time, actorId, actorType]
      );
      cancelled += r.affectedRows;
    } else {
      const [[slot]] = await conn.query(`SELECT * FROM schedule_slots WHERE id = ? AND present = 0 FOR UPDATE`, [c.slotId]);
      if (!slot) continue;
      await conn.query(
        `INSERT INTO schedule_slots_deletions
           (original_slot_id, booking_id, date, time, car_name, instructor_name, present, source,
            created_by_admin_id, created_by_name, created_by_role, created_at,
            deleted_by_admin_id, deleted_by_name, deleted_by_role, school_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [slot.id, slot.booking_id, slot.date, slot.time, slot.car_name, slot.instructor_name, slot.present, slot.source,
         slot.created_by_admin_id, slot.created_by_name, slot.created_by_role, slot.created_at,
         actorId, MAINTENANCE_DELETED_BY, actorType === "admin" ? "admin" : "instructor", schoolId]
      );
      await conn.query(`DELETE FROM schedule_slots WHERE id = ?`, [slot.id]);
      cancelled++;
    }
  }
  return cancelled;
}

// The app registers a phone under whichever of the student's bookings they
// signed in with, so push to all of that student's bookings.
async function pushToStudent(schoolId, bookingId, message) {
  const [[b]] = await dbPool.query(`SELECT customer_name, mobile_no FROM bookings WHERE id = ?`, [bookingId]);
  if (!b) return 0;
  const [own] = await dbPool.query(
    `SELECT id FROM bookings WHERE school_id = ? AND customer_name = ? AND mobile_no = ?`,
    [schoolId, b.customer_name, b.mobile_no]
  );
  let sent = 0;
  for (const id of new Set([bookingId, ...own.map(r => r.id)])) sent += (await sendPushToPerson("student", id, message)).sent;
  return sent;
}

async function emailStudent(bookingId, classes) {
  const [[b]] = await dbPool.query(`SELECT customer_name, email FROM bookings WHERE id = ?`, [bookingId]);
  const email = normalizeEmail(b?.email);
  if (!email || isPlaceholderEmail(email)) return false;
  if ((await resolveEmailOwner(email)).kind !== "student") return false;
  await sendClassesCancelledEmail(email, {
    customerName: b.customer_name,
    classes: classes.map(c => ({ date: fmtDate(c.date), time: fmtTime(c.time) })),
  });
  return true;
}

function studentMessage(classes) {
  if (classes.length === 1) {
    const [c] = classes;
    return `Your driving class on ${fmtDate(c.date)} at ${fmtTime(c.time)} is cancelled because the car is under maintenance. Sorry for the trouble.`;
  }
  const first = fmtDate(classes[0].date);
  const last = fmtDate(classes[classes.length - 1].date);
  const span = first === last ? `on ${first}` : `from ${first} to ${last}`;
  return `Your ${classes.length} driving classes ${span} are cancelled because the car is under maintenance. Sorry for the trouble.`;
}

// Tells each student (push + email + WhatsApp, each on its own so one failing
// doesn't stop the others) and each instructor (push) about their cancelled
// classes. Never throws. Returns counts for the admin.
export async function notifyCancellations(schoolId, carName, classes) {
  const result = { students: 0, pushed: 0, emailed: 0, whatsapp: 0, instructors: 0 };
  const byBooking = new Map();
  for (const c of classes) {
    if (!byBooking.has(c.bookingId)) byBooking.set(c.bookingId, []);
    byBooking.get(c.bookingId).push(c);
  }
  result.students = byBooking.size;

  for (const [bookingId, list] of byBooking) {
    const message = { title: "Class cancelled", body: studentMessage(list), data: { type: "class_cancelled", bookingId } };
    try {
      if (await pushToStudent(schoolId, bookingId, message)) result.pushed++;
    } catch (err) {
      console.error("[CAR MAINTENANCE] push failed for booking", bookingId, err.message);
    }
    try {
      if (await emailStudent(bookingId, list)) result.emailed++;
    } catch (err) {
      console.error("[CAR MAINTENANCE] email failed for booking", bookingId, err.message);
    }
    try {
      if (await notifyClassesCancelled(schoolId, bookingId, list)) result.whatsapp++;
    } catch (err) {
      console.error("[CAR MAINTENANCE] WhatsApp failed for booking", bookingId, err.message);
    }
  }

  const byInstructor = new Map();
  for (const c of classes) {
    const name = (c.instructorName || "").trim();
    if (!name) continue;
    byInstructor.set(name, (byInstructor.get(name) || 0) + 1);
  }
  for (const [name, count] of byInstructor) {
    try {
      const [[inst]] = await dbPool.query(
        `SELECT id FROM instructors WHERE school_id = ? AND instructor_name = ? AND is_active = 1 LIMIT 1`,
        [schoolId, name]
      );
      if (!inst) continue;
      await sendPushToPerson("instructor", inst.id, {
        title: "Classes cancelled",
        body: `${count} of your ${count === 1 ? "class has" : "classes have"} been cancelled — ${carName} is under maintenance.`,
        data: { type: "class_cancelled" },
      });
      result.instructors++;
    } catch (err) {
      console.error("[CAR MAINTENANCE] instructor push failed for", name, err.message);
    }
  }
  return result;
}

// For the admin dialog: longest window one action may cover.
export const MAX_WINDOW_DAYS = 31;
export const windowTooLong = (from, until) => until.slice(0, 10) > addDays(from.slice(0, 10), MAX_WINDOW_DAYS);
