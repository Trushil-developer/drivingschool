// Classes the school cancels itself: a car goes into maintenance (PATCH
// /api/cars/:id/maintenance) or an instructor is marked absent (POST
// /api/staff-attendance/mark). Finds the classes, cancels them, adds the lost
// days to the course validity and tells the students.
//
// A cancelled regular class is an attendance row with present=0 and
// change_source = the reason (the same shape an approved student cancel uses),
// so it doesn't count as a session and the apps stop offering it. A cancelled
// ad-hoc / make-up class is archived to schedule_slots_deletions and removed,
// like a manual delete.

import { dbPool, recomputeAndStoreAttendanceStatus } from "../server.js";
import { sendPushToPerson } from "../public/service/pushNotification.service.js";
import { sendClassesCancelledEmail, sendClassesRestoredEmail } from "../public/service/sesEmail.service.js";
import { notifyClassesCancelled } from "../public/service/whatsapp.service.js";
import { normalizeEmail, isPlaceholderEmail, resolveEmailOwner } from "./emailIdentity.js";
import { SCHOOL_CANCEL_REASONS, SCHOOL_CANCEL_SOURCES, SCHOOL_CANCEL_DELETED_BY, regularOccurrences, slotOverlaps, hasTripNear, hhmm, addDays, fmtDate, fmtTime } from "./carMaintenanceRules.js";

const pad = n => String(n).padStart(2, "0");
const localYmd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localHm = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

// Every class of a car (`carName`) or of an instructor (`instructorName`)
// overlapping [from, until) that hasn't been marked, started or moved to
// another car / instructor. from / until: 'YYYY-MM-DD HH:MM' (IST).
// Returns [{ kind: 'regular'|'adhoc', slotId, bookingId, date, time,
//            customerName, instructorName, branch }] sorted by date and time.
export async function findClassesToCancel(db, { schoolId, carName, instructorName, from, until, today = localYmd(new Date()) }) {
  // The column that says whose class it is, on bookings and on schedule_slots.
  const col = instructorName ? "instructor_name" : "car_name";
  const target = instructorName ? instructorName.trim() : carName;
  const fromDay = from.slice(0, 10);
  const untilDay = until.slice(0, 10);
  const classes = [];

  const [bookings] = await db.query(
    `SELECT id, customer_name, instructor_name, TRIM(branch) AS branch,
            allotted_time, allotted_time2, allotted_time3, allotted_time4,
            DATE_FORMAT(starting_from, '%Y-%m-%d') AS starting_from,
            training_days, present_days, school_cancelled_days, duration_minutes
     FROM bookings
     WHERE school_id = ? AND TRIM(${col}) = TRIM(?) AND attendance_status IN ('Active','Pending')
       AND COALESCE(hold_status, 0) = 0 AND starting_from IS NOT NULL`,
    [schoolId, target]
  );

  if (bookings.length) {
    const ids = bookings.map(b => b.id);
    const byId = new Map(bookings.map(b => [b.id, b]));

    const [marked] = await db.query(
      `SELECT booking_id, DATE_FORMAT(date, '%Y-%m-%d') AS date, time FROM attendance
       WHERE booking_id IN (?) AND date BETWEEN ? AND ?`,
      [ids, fromDay, untilDay]
    );
    // An ad-hoc slot at the same time with another car / instructor replaces
    // the regular one.
    const [moved] = await db.query(
      `SELECT booking_id, DATE_FORMAT(date, '%Y-%m-%d') AS date, time FROM schedule_slots
       WHERE booking_id IN (?) AND date BETWEEN ? AND ?
         AND NULLIF(TRIM(${col}), '') IS NOT NULL AND TRIM(${col}) <> TRIM(?)`,
      [ids, fromDay, untilDay, target]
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

  // Ad-hoc / make-up / replacement classes of this car / instructor (the
  // slot's own, or the booking's when the slot doesn't name one). present=1 means already done.
  const [adhoc] = await db.query(
    `SELECT ss.id, ss.booking_id, ss.change_request_id, ss.replaced_from_time, DATE_FORMAT(ss.date, '%Y-%m-%d') AS date, ss.time,
            COALESCE(NULLIF(ss.instructor_name, ''), b.instructor_name) AS instructor_name,
            b.customer_name, TRIM(b.branch) AS branch, b.duration_minutes
     FROM schedule_slots ss JOIN bookings b ON b.id = ss.booking_id
     WHERE b.school_id = ? AND ss.present = 0 AND ss.date BETWEEN ? AND ?
       AND b.attendance_status IN ('Active','Pending')
       AND TRIM(COALESCE(NULLIF(ss.${col}, ''), b.${col})) COLLATE utf8mb4_unicode_ci = TRIM(?)`,
    [schoolId, fromDay, untilDay, target]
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
      changeRequestId: s.change_request_id, replacedFromTime: s.replaced_from_time,
    });
  }

  return classes.sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
}

// Cancels `classes` (from findClassesToCancel) inside the caller's transaction
// and gives the students those days back on their course validity. Returns the
// classes actually cancelled — one marked by an instructor in the meantime is
// left as it is.
export async function cancelClasses(conn, classes, { schoolId, actorId, actorType, reason }) {
  const cancelled = [];
  for (const c of classes) {
    if (c.kind === "regular") {
      const [r] = await conn.query(
        `INSERT IGNORE INTO attendance
           (school_id, booking_id, date, time, present, marked_at, marked_by_id, marked_by_type, approval_status, change_source)
         VALUES (?, ?, ?, ?, 0, NOW(), ?, ?, 'approved', ?)`,
        [schoolId, c.bookingId, c.date, c.time, actorId, actorType, reason]
      );
      if (r.affectedRows) cancelled.push(c);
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
         actorId, SCHOOL_CANCEL_REASONS[reason], actorType === "admin" ? "admin" : "instructor", schoolId]
      );
      await conn.query(`DELETE FROM schedule_slots WHERE id = ?`, [slot.id]);
      cancelled.push(c);
    }
  }
  await refreshCancelledDays(conn, cancelled.map(c => c.bookingId));
  return cancelled;
}

// The days each booking lost to school-side cancellations.
// Returns Map(bookingId → ['YYYY-MM-DD', …]).
export async function loadCancelledDays(db, bookingIds) {
  const days = new Map();
  if (!bookingIds.length) return days;
  const [rows] = await db.query(
    `SELECT booking_id, DATE_FORMAT(date, '%Y-%m-%d') AS day FROM attendance
     WHERE booking_id IN (?) AND present = 0 AND change_source IN (?)
     UNION
     SELECT booking_id, DATE_FORMAT(date, '%Y-%m-%d') AS day FROM schedule_slots_deletions
     WHERE booking_id IN (?) AND deleted_by_name IN (?)`,
    [bookingIds, SCHOOL_CANCEL_SOURCES, bookingIds, SCHOOL_CANCEL_DELETED_BY]
  );
  for (const r of rows) {
    if (!days.has(r.booking_id)) days.set(r.booking_id, []);
    days.get(r.booking_id).push(r.day);
  }
  return days;
}

// bookings.school_cancelled_days: one extra day of validity per day the school
// cancelled. Recounted from the cancellations each time, so cancelling, undoing
// and repeating can't drift.
async function refreshCancelledDays(conn, bookingIds) {
  const ids = [...new Set(bookingIds)];
  const days = await loadCancelledDays(conn, ids);
  for (const id of ids) {
    await conn.query(`UPDATE bookings SET school_cancelled_days = ? WHERE id = ?`, [days.get(id)?.length || 0, id]);
  }
}

// Validity changed, so the booking may no longer be (or may now be) expired.
// Call after the transaction that cancelled / restored has committed.
export async function refreshStatuses(classes) {
  for (const id of new Set(classes.map(c => c.bookingId))) {
    await recomputeAndStoreAttendanceStatus(id)
      .catch(err => console.error("[CLASS CANCEL] status update failed for booking", id, err.message));
  }
}

// What staff_daily_status.cancelled_classes keeps, so the cancellation can be
// undone. `at` is when it was cancelled ('YYYY-MM-DD HH:MM:SS').
export const toCancelRecord = (c, at) => ({
  kind: c.kind, slotId: c.slotId, bookingId: c.bookingId, date: c.date, time: c.time, at,
  changeRequestId: c.changeRequestId ?? null, replacedFromTime: c.replacedFromTime ?? null,
});

// Undoes cancelClasses for `records` (toCancelRecord) inside the caller's
// transaction. Only classes that start after `now` ('YYYY-MM-DD HH:MM') come
// back: the students were told not to come to the earlier ones. A class whose
// place was given away since, or that already got a new class that day, stays
// cancelled too. Returns { restored, kept }.
export async function restoreClasses(conn, records, { schoolId, reason, now }) {
  const restored = [], kept = [];
  for (const c of records) {
    const [[b]] = await conn.query(
      `SELECT customer_name, car_name FROM bookings WHERE id = ? AND school_id = ?`, [c.bookingId, schoolId]
    );
    const archive = c.kind === "adhoc" && (await conn.query(
      `SELECT * FROM schedule_slots_deletions WHERE original_slot_id = ? AND booking_id = ? AND deleted_by_name = ?
       ORDER BY id DESC LIMIT 1 FOR UPDATE`,
      [c.slotId, c.bookingId, SCHOOL_CANCEL_REASONS[reason]]
    ))[0][0];
    let ok = !!b && `${c.date} ${c.time}` > now && (c.kind === "regular" || !!archive);
    if (ok) {
      const [[taken]] = await conn.query(
        `SELECT id FROM schedule_slots
         WHERE school_id = ? AND date = ?
           AND ((booking_id = ? AND created_at >= ?) OR (booking_id <> ? AND car_name = ? AND LEFT(time, 5) = ?))
         LIMIT 1`,
        [schoolId, c.date, c.bookingId, c.at, c.bookingId, archive?.car_name || b.car_name, c.time]
      );
      ok = !taken;
    }
    if (ok && c.kind === "regular") {
      const [r] = await conn.query(
        `DELETE FROM attendance WHERE booking_id = ? AND date = ? AND time = ? AND present = 0 AND change_source = ?`,
        [c.bookingId, c.date, c.time, reason]
      );
      ok = r.affectedRows > 0;
    } else if (ok) {
      await conn.query(
        `INSERT INTO schedule_slots
           (id, school_id, booking_id, date, time, car_name, instructor_name, present, source,
            change_request_id, replaced_from_time, created_by_admin_id, created_by_name, created_by_role, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`,
        [archive.original_slot_id, schoolId, c.bookingId, c.date, archive.time, archive.car_name, archive.instructor_name,
         archive.source || "adhoc", c.changeRequestId, c.replacedFromTime,
         archive.created_by_admin_id, archive.created_by_name, archive.created_by_role, archive.created_at]
      );
      await conn.query(`DELETE FROM schedule_slots_deletions WHERE id = ?`, [archive.id]);
    }
    (ok ? restored : kept).push({ ...c, customerName: b?.customer_name });
  }
  await refreshCancelledDays(conn, records.map(c => c.bookingId));
  return { restored, kept };
}

// The app registers a phone under whichever of the student's bookings they
// signed in with, so push to all of that student's bookings.
export async function pushToStudent(schoolId, bookingId, message) {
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

async function emailStudent(bookingId, classes, sendEmail) {
  const [[b]] = await dbPool.query(`SELECT customer_name, email FROM bookings WHERE id = ?`, [bookingId]);
  const email = normalizeEmail(b?.email);
  if (!email || isPlaceholderEmail(email)) return false;
  if ((await resolveEmailOwner(email)).kind !== "student") return false;
  await sendEmail(email, {
    customerName: b.customer_name,
    classes: classes.map(c => ({ date: fmtDate(c.date), time: fmtTime(c.time) })),
  });
  return true;
}

const REASON_TEXT = {
  car_maintenance: "the car is under maintenance",
  instructor_absent: "your instructor is not available",
};

function studentMessage(classes, reason) {
  const why = `because ${REASON_TEXT[reason]}. ${classes.length === 1 ? "It doesn't" : "They don't"} use up your sessions, and your course validity is extended. Sorry for the trouble.`;
  if (classes.length === 1) {
    const [c] = classes;
    return `Your driving class on ${fmtDate(c.date)} at ${fmtTime(c.time)} is cancelled ${why}`;
  }
  const first = fmtDate(classes[0].date);
  const last = fmtDate(classes[classes.length - 1].date);
  const span = first === last
    ? `on ${first} (${classes.map(c => fmtTime(c.time)).join(", ")})`
    : `from ${first} to ${last}`;
  return `Your ${classes.length} driving classes ${span} are cancelled ${why}`;
}

function groupByBooking(classes) {
  const byBooking = new Map();
  for (const c of classes) {
    if (!byBooking.has(c.bookingId)) byBooking.set(c.bookingId, []);
    byBooking.get(c.bookingId).push(c);
  }
  return byBooking;
}

// Runs each channel for each student on its own, so one failing doesn't stop
// the others. `reached` = students at least one channel actually got to.
async function notifyStudents(byBooking, channels) {
  const result = { students: byBooking.size, reached: 0, pushed: 0, emailed: 0, whatsapp: 0 };
  for (const [bookingId, list] of byBooking) {
    let reached = false;
    for (const [name, send] of Object.entries(channels)) {
      try {
        if (await send(bookingId, list)) { result[name]++; reached = true; }
      } catch (err) {
        console.error(`[CLASS CANCEL] ${name} failed for booking`, bookingId, err.message);
      }
    }
    if (reached) result.reached++;
  }
  return result;
}

// Tells each student (push + email + WhatsApp) about their cancelled classes
// and, for car maintenance, each instructor (push). Never throws. Returns
// counts for the admin.
export async function notifyCancellations(schoolId, classes, { reason, carName }) {
  const result = {
    ...await notifyStudents(groupByBooking(classes), {
      pushed: (id, list) => pushToStudent(schoolId, id, {
        title: "Class cancelled", body: studentMessage(list, reason), data: { type: "class_cancelled", reason, bookingId: id },
      }),
      emailed: (id, list) => emailStudent(id, list, (to, d) => sendClassesCancelledEmail(to, { ...d, reason })),
      whatsapp: async (id, list) => (await notifyClassesCancelled(schoolId, id, list, reason))?.ok,
    }),
    instructors: 0,
  };
  if (reason !== "car_maintenance") return result;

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
      console.error("[CLASS CANCEL] instructor push failed for", name, err.message);
    }
  }
  return result;
}

// Tells students their cancelled classes are back on (push + email; there is no
// WhatsApp template for this). Never throws.
export function notifyRestored(schoolId, classes) {
  return notifyStudents(groupByBooking(classes), {
    pushed: (id, list) => pushToStudent(schoolId, id, {
      title: "Your class is back on",
      body: `Good news: your driving class on ${fmtDate(list[0].date)} at ${list.map(c => fmtTime(c.time)).join(", ")} will run as planned. Please ignore the earlier cancellation.`,
      data: { type: "class_restored", bookingId: id },
    }),
    emailed: (id, list) => emailStudent(id, list, sendClassesRestoredEmail),
  });
}

// For the admin dialog: longest window one action may cover.
export const MAX_WINDOW_DAYS = 31;
export const windowTooLong = (from, until) => until.slice(0, 10) > addDays(from.slice(0, 10), MAX_WINDOW_DAYS);
