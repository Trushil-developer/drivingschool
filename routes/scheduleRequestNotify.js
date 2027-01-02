// Pushes for a student's cancel / reschedule request (schedule_change_requests).
// A new one goes to the class's own instructor and to the office (admins and
// that branch's managers) together; whoever answers first settles it. The
// endpoints are in server.js (/api/student|admin/schedule-requests).

import { dbPool } from "../server.js";
import { sendPushToPerson } from "../public/service/pushNotification.service.js";
import { pushToStudent } from "./classCancellation.js";
import { fmtDate, fmtTime } from "./carMaintenanceRules.js";

async function loadRequest(requestId) {
  const [[r]] = await dbPool.query(
    `SELECT scr.id, scr.school_id, scr.booking_id, scr.request_type, scr.original_time, scr.new_time, scr.admin_note,
            DATE_FORMAT(scr.occurrence_date, '%Y-%m-%d') AS day,
            b.customer_name, TRIM(COALESCE(b.branch, '')) AS branch, b.instructor_name
     FROM schedule_change_requests scr JOIN bookings b ON b.id = scr.booking_id
     WHERE scr.id = ?`,
    [requestId]
  );
  return r;
}

async function instructorIdOf(r) {
  const [[inst]] = await dbPool.query(
    `SELECT id FROM instructors WHERE school_id = ? AND TRIM(instructor_name) = TRIM(?) AND is_active = 1 LIMIT 1`,
    [r.school_id, r.instructor_name || ""]
  );
  return inst?.id ?? null;
}

const push = (type, id, message) => sendPushToPerson(type, id, message)
  .catch(err => console.error("[SCHEDULE REQUEST] push failed for", type, id, err.message));

// Never throws: a failed push must not fail the student's request.
export async function notifyNewScheduleRequest(requestId) {
  try {
    const r = await loadRequest(requestId);
    if (!r) return;
    const instructorId = await instructorIdOf(r);
    const [admins] = await dbPool.query(`SELECT id FROM admins WHERE school_id = ? AND is_active = 1`, [r.school_id]);
    const [managers] = await dbPool.query(
      `SELECT id FROM instructors
       WHERE school_id = ? AND is_active = 1 AND LOWER(role) = 'manager'
         AND ? <> '' AND ? IN (TRIM(COALESCE(branch, '')), TRIM(COALESCE(branch2, '')))`,
      [r.school_id, r.branch, r.branch]
    );

    const who = r.customer_name || "A student";
    const move = r.request_type === "Replacement";
    const message = {
      title: move ? "Reschedule request" : "Cancel request",
      body: move
        ? `${who} wants to move the class on ${fmtDate(r.day)} from ${fmtTime(r.original_time)} to ${fmtTime(r.new_time)}. Tap to accept or reject.`
        : `${who} wants to cancel the class on ${fmtDate(r.day)} at ${fmtTime(r.original_time)}. Tap to accept or reject.`,
      data: { screen: "ScheduleRequests", requestId: r.id },
    };
    // A Set, as a manager can also be the class's instructor.
    const staff = new Set([instructorId, ...managers.map(m => m.id)].filter(Boolean));
    await Promise.all([
      ...[...staff].map(id => push("instructor", id, message)),
      ...admins.map(a => push("admin", a.id, message)),
    ]);
  } catch (err) {
    console.error("[SCHEDULE REQUEST] notify failed for request", requestId, err.message);
  }
}

// Tells the student the answer, and the instructor too when the office gave it.
// Never throws.
export async function notifyScheduleRequestDecided(requestId, status, { byInstructor }) {
  try {
    const r = await loadRequest(requestId);
    if (!r) return;
    const move = r.request_type === "Replacement";
    const approved = status === "Approved";
    const at = `${fmtDate(r.day)} at ${fmtTime(r.original_time)}`;
    const title = `${move ? "Reschedule" : "Cancel"} request ${approved ? "accepted" : "rejected"}`;
    const data = { screen: "ScheduleRequestDecided", requestId: r.id, status };

    let forStudent, forInstructor;
    const who = r.customer_name || "Your student";
    if (!approved) {
      forStudent = `Your class on ${at} stays as it was.${r.admin_note ? ` Note: ${r.admin_note}` : ""}`;
      forInstructor = `${who}'s class on ${at} stays as it was.`;
    } else if (move) {
      forStudent = `Your class on ${fmtDate(r.day)} is now at ${fmtTime(r.new_time)} instead of ${fmtTime(r.original_time)}.`;
      forInstructor = `${who}'s class on ${fmtDate(r.day)} is now at ${fmtTime(r.new_time)} instead of ${fmtTime(r.original_time)}.`;
    } else {
      forStudent = `Your class on ${at} is cancelled.`;
      forInstructor = `${who}'s class on ${at} is cancelled.`;
    }

    await pushToStudent(r.school_id, r.booking_id, { title, body: forStudent, data })
      .catch(err => console.error("[SCHEDULE REQUEST] student push failed for booking", r.booking_id, err.message));
    if (byInstructor) return;
    const instructorId = await instructorIdOf(r);
    if (instructorId) await push("instructor", instructorId, { title, body: forInstructor, data });
  } catch (err) {
    console.error("[SCHEDULE REQUEST] decision notify failed for request", requestId, err.message);
  }
}
