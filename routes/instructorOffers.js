// A new booking without an instructor (the customer answered "No" to "Do you
// know your instructor?") is offered to every instructor of that branch who is
// free at its times. The first to accept gets it; the others' requests close.
// It is open only while bookings.instructor_name is empty, so an instructor
// picked by the office in the booking's edit form closes it too.

import express from "express";
import { dbPool, requireAdmin, logAudit, slotsClash } from "../server.js";
import { sendPushToPerson } from "../public/service/pushNotification.service.js";
import { fmtDate, fmtTime } from "./carMaintenanceRules.js";

const router = express.Router();

const NO_INSTRUCTOR = `TRIM(COALESCE(b.instructor_name, '')) = ''`;
const OPEN_STATUSES = `('Unapproved', 'Pending', 'Active')`;
const TIME_COLS = ["allotted_time", "allotted_time2", "allotted_time3", "allotted_time4"];
const timesOf = b => TIME_COLS.map(c => b[c]).filter(Boolean);

// The booking, of this instructor, that overlaps `booking`; or undefined.
// Unlike a car's slot, an instructor's counts from before approval: otherwise
// they could accept two waiting bookings at the same time of day.
async function findClash(db, booking, instructorName) {
  const [rows] = await db.query(
    `SELECT customer_name, starting_from, training_days, present_days, school_cancelled_days, ${TIME_COLS.join(", ")}
     FROM bookings
     WHERE school_id = ? AND id <> ? AND TRIM(instructor_name) = TRIM(?)
       AND attendance_status IN ${OPEN_STATUSES}`,
    [booking.school_id, booking.id, instructorName]
  );
  return rows.find(b => slotsClash(b, booking.starting_from, timesOf(booking)));
}

// Never throws: the customer's booking is already saved.
export async function offerBookingToInstructors(bookingId) {
  try {
    const [[b]] = await dbPool.query(
      `SELECT b.*, DATE_FORMAT(b.starting_from, '%Y-%m-%d') AS start_day FROM bookings b WHERE b.id = ? AND ${NO_INSTRUCTOR}`,
      [bookingId]
    );
    if (!b || !b.starting_from || !timesOf(b).length) return;

    const [instructors] = await dbPool.query(
      `SELECT id, instructor_name FROM instructors
       WHERE school_id = ? AND is_active = 1 AND LOWER(role) = 'instructor'
         AND TRIM(?) IN (TRIM(COALESCE(branch, '')), TRIM(COALESCE(branch2, '')))`,
      [b.school_id, b.branch]
    );
    const free = [];
    for (const i of instructors) {
      if (!await findClash(dbPool, b, i.instructor_name)) free.push(i);
    }
    if (!free.length) {
      console.warn("[INSTRUCTOR OFFER] no free instructor for booking", bookingId);
      return;
    }
    await dbPool.query(
      `INSERT IGNORE INTO booking_instructor_offers (school_id, booking_id, instructor_id) VALUES ?`,
      [free.map(i => [b.school_id, b.id, i.id])]
    );

    const message = {
      title: "New student request",
      body: `${b.branch}, ${timesOf(b).map(fmtTime).join(", ")}, from ${fmtDate(b.start_day)}${b.car_name ? ` (${b.car_name})` : ""}. Tap to accept. The first to accept gets the student.`,
      data: { screen: "BookingOffers", bookingId: b.id },
    };
    await Promise.all(free.map(i => sendPushToPerson("instructor", i.id, message)
      .catch(err => console.error("[INSTRUCTOR OFFER] push failed for instructor", i.id, err.message))));
  } catch (err) {
    console.error("[INSTRUCTOR OFFER] failed for booking", bookingId, err.message);
  }
}

// The offers table belongs to instructors.id; an admin's id is from `admins`.
function requireInstructor(req, res, next) {
  requireAdmin(req, res, () => {
    if (req.session.adminRole !== "admin") return next();
    res.status(403).json({ success: false, error: "Instructors only" });
  });
}

// The signed-in instructor's open requests. No contact details until accepted.
router.get("/", requireInstructor, async (req, res, next) => {
  try {
    const [offers] = await dbPool.query(
      `SELECT b.id AS booking_id, b.customer_name, b.branch, b.car_name, b.training_days, b.pickup_drop,
              DATE_FORMAT(b.starting_from, '%Y-%m-%d') AS starting_from,
              ${TIME_COLS.map(c => `b.${c}`).join(", ")}
       FROM booking_instructor_offers o
       JOIN bookings b ON b.id = o.booking_id
       JOIN instructors i ON i.id = o.instructor_id AND i.is_active = 1
       WHERE o.instructor_id = ? AND o.school_id = ? AND o.status = 'Pending'
         AND ${NO_INSTRUCTOR} AND b.attendance_status IN ${OPEN_STATUSES}
       ORDER BY o.id DESC LIMIT 50`,
      [req.session.adminId, req.schoolId]
    );
    res.json({
      success: true,
      offers: offers.map(({ allotted_time, allotted_time2, allotted_time3, allotted_time4, ...o }) => ({
        ...o, times: timesOf({ allotted_time, allotted_time2, allotted_time3, allotted_time4 }),
      })),
    });
  } catch (err) { next(err); }
});

// `code` lets the app show the reason in the instructor's language.
router.post("/:bookingId/accept", requireInstructor, async (req, res, next) => {
  const bookingId = Number(req.params.bookingId);
  const instructorId = req.session.adminId;
  const conn = await dbPool.getConnection();
  let instructor;
  try {
    await conn.beginTransaction();
    const fail = async (code, error) => {
      await conn.rollback();
      res.json({ success: false, code, error });
    };
    // Both rows are locked: the booking so only one instructor gets it, the
    // instructor so two quick accepts can't clash with each other.
    [[instructor]] = await conn.query(
      `SELECT instructor_name FROM instructors WHERE id = ? AND school_id = ? AND is_active = 1 FOR UPDATE`,
      [instructorId, req.schoolId]
    );
    const [[b]] = await conn.query(
      `SELECT b.* FROM bookings b
       WHERE b.id = ? AND b.school_id = ? AND ${NO_INSTRUCTOR} AND b.attendance_status IN ${OPEN_STATUSES} FOR UPDATE`,
      [bookingId, req.schoolId]
    );
    const [[offer]] = await conn.query(
      `SELECT id FROM booking_instructor_offers WHERE booking_id = ? AND instructor_id = ? AND status = 'Pending'`,
      [bookingId, instructorId]
    );
    if (!instructor || !b || !offer) return await fail("taken", "This student already has an instructor.");
    if (await findClash(conn, b, instructor.instructor_name)) {
      return await fail("busy", "You already have a student at this time.");
    }

    await conn.query(
      `UPDATE bookings SET instructor_name = ?, updated_by_id = ?, updated_by_type = ? WHERE id = ?`,
      [instructor.instructor_name, instructorId, req.session.adminRole || "instructor", bookingId]
    );
    await conn.query(
      `UPDATE booking_instructor_offers SET status = 'Accepted', responded_at = NOW() WHERE id = ?`, [offer.id]
    );
    await conn.commit();
  } catch (err) {
    await conn.rollback().catch(() => {});
    return next(err);
  } finally {
    conn.release();
  }
  await logAudit(req, {
    action: "booking.instructor_accept", entityType: "booking", entityId: bookingId,
    details: { instructor_name: instructor.instructor_name },
  });
  res.json({ success: true });
});

router.post("/:bookingId/decline", requireInstructor, async (req, res, next) => {
  try {
    await dbPool.query(
      `UPDATE booking_instructor_offers SET status = 'Declined', responded_at = NOW()
       WHERE booking_id = ? AND instructor_id = ? AND status = 'Pending'`,
      [Number(req.params.bookingId), req.session.adminId]
    );
    res.json({ success: true });
  } catch (err) { next(err); }
});

export default router;
