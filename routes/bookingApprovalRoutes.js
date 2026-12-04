// Booking approval by bill number.
//
// Every new booking (website or office) is created 'Unapproved': it holds no
// slot and stays out of the schedule, reminders and the apps. An admin or
// manager approves it by giving it the bill number from the paper bill book.
// Bill numbers are unique per school and may be at most 5 away from the
// highest number issued so far, so a typo (or a skipped page) is caught
// before it breaks the sequence.
import express from "express";
import {
  dbPool, requireAdmin, computeAttendanceStatus, checkSlotConflicts, logAudit,
} from "../server.js";
import { sendPushToPerson } from "../public/service/pushNotification.service.js";

const router = express.Router();

export const BILL_NO_MAX_GAP = 5;

function canApprove(req) {
  return ['admin', 'manager'].includes(req.session?.adminRole);
}

async function lastBillNo(conn, schoolId, lock = false) {
  const [[row]] = await conn.query(
    `SELECT MAX(bill_no) AS last FROM bookings WHERE school_id = ? ${lock ? 'FOR UPDATE' : ''}`,
    [schoolId]
  );
  return row?.last == null ? null : Number(row.last);
}

// Returns an error message, or null when `billNo` is acceptable.
export async function validateBillNo(conn, schoolId, billNo, { lock = false, excludeBookingId = null } = {}) {
  if (!Number.isInteger(billNo) || billNo <= 0) return 'Enter a valid bill number (whole number above 0)';
  const [[dup]] = await conn.query(
    `SELECT id, customer_name FROM bookings WHERE school_id = ? AND bill_no = ? ${excludeBookingId ? 'AND id <> ?' : ''} LIMIT 1`,
    excludeBookingId ? [schoolId, billNo, excludeBookingId] : [schoolId, billNo]
  );
  if (dup) return `Bill no. ${billNo} is already used by booking #${dup.id} (${dup.customer_name || 'no name'})`;
  const last = await lastBillNo(conn, schoolId, lock);
  if (last == null) return null; // first bill ever — any starting number
  if (billNo > last + BILL_NO_MAX_GAP) {
    return `Bill no. ${billNo} is too far ahead — the last bill was ${last}, so the next one must be between ${last + 1} and ${last + BILL_NO_MAX_GAP}`;
  }
  if (billNo < last - BILL_NO_MAX_GAP) {
    return `Bill no. ${billNo} is too far behind the last bill (${last}). Check the number and try again`;
  }
  return null;
}

// Pending bookings + the bill number to suggest next.
router.get("/", requireAdmin, async (req, res, next) => {
  try {
    const [rows] = await dbPool.query(
      `SELECT id, customer_name, mobile_no, branch, car_name, instructor_name, training_days,
              DATE_FORMAT(starting_from, '%Y-%m-%d') AS starting_from,
              allotted_time, allotted_time2, allotted_time3, allotted_time4,
              total_fees, advance, created_at, created_by_type
       FROM bookings
       WHERE school_id = ? AND attendance_status = 'Unapproved'
       ORDER BY created_at ASC, id ASC`,
      [req.schoolId]
    );
    const last = await lastBillNo(dbPool, req.schoolId);
    res.json({
      success: true,
      bookings: rows,
      last_bill_no: last,
      next_bill_no: last == null ? null : last + 1,
      max_gap: BILL_NO_MAX_GAP,
      can_approve: canApprove(req),
    });
  } catch (err) { next(err); }
});

router.get("/count", requireAdmin, async (req, res, next) => {
  try {
    const [[row]] = await dbPool.query(
      `SELECT COUNT(*) AS c FROM bookings WHERE school_id = ? AND attendance_status = 'Unapproved'`,
      [req.schoolId]
    );
    res.json({ success: true, count: Number(row.c) || 0 });
  } catch (err) { next(err); }
});

router.post("/:id/approve", requireAdmin, async (req, res, next) => {
  if (!canApprove(req)) {
    return res.status(403).json({ success: false, error: 'Only an admin or manager can approve bookings' });
  }
  const id = Number(req.params.id);
  const billNo = Number(String(req.body?.bill_no ?? '').trim());
  const conn = await dbPool.getConnection();
  let booking;
  try {
    await conn.beginTransaction();
    [[booking]] = await conn.query(
      `SELECT *, DATE_FORMAT(starting_from, '%Y-%m-%d') AS start_str FROM bookings WHERE id = ? AND school_id = ? FOR UPDATE`,
      [id, req.schoolId]
    );
    if (!booking) { await conn.rollback(); return res.json({ success: false, error: 'Booking not found' }); }
    if (booking.attendance_status !== 'Unapproved') {
      await conn.rollback();
      return res.json({ success: false, error: `This booking is already approved${booking.bill_no ? ` (bill no. ${booking.bill_no})` : ''}` });
    }

    const billError = await validateBillNo(conn, req.schoolId, billNo, { lock: true });
    if (billError) { await conn.rollback(); return res.json({ success: false, error: billError }); }

    // Unapproved bookings don't hold slots, so the slot may have been taken
    // since the form was filled — check again before putting it on the schedule.
    const conflict = await checkSlotConflicts(
      req.schoolId, booking.branch, booking.car_name,
      booking.starting_from,
      [booking.allotted_time, booking.allotted_time2, booking.allotted_time3, booking.allotted_time4].filter(Boolean),
      booking.id
    );
    if (conflict) {
      await conn.rollback();
      return res.json({ success: false, error: `${conflict} — change this booking's slot/car first, then approve.` });
    }

    const newStatus = computeAttendanceStatus(booking);
    await conn.query(
      `UPDATE bookings
       SET bill_no = ?, attendance_status = ?, approved_at = NOW(), approved_by_id = ?, approved_by_type = ?
       WHERE id = ?`,
      [billNo, newStatus, req.session.adminId, req.session.adminRole, id]
    );
    await conn.commit();
  } catch (err) {
    await conn.rollback().catch(() => {});
    if (err.code === 'ER_DUP_ENTRY') {
      return res.json({ success: false, error: `Bill no. ${billNo} was just used by another booking` });
    }
    return next(err);
  } finally {
    conn.release();
  }

  await logAudit(req, { action: 'booking.approve', entityType: 'booking', entityId: id, details: { bill_no: billNo } });

  // Now it's on the schedule: tell the instructor.
  if (booking.instructor_name) {
    (async () => {
      const [[instructor]] = await dbPool.query(
        `SELECT id FROM instructors WHERE instructor_name = ? AND school_id = ? LIMIT 1`,
        [booking.instructor_name, req.schoolId]
      );
      if (!instructor) return;
      const start = booking.start_str || 'soon';
      await sendPushToPerson('instructor', instructor.id, {
        title: 'New Student Assigned',
        body: `${booking.customer_name || 'A new student'} — ${booking.branch || ''}, starting ${start}.`,
        data: { screen: 'Classes', bookingId: id },
      });
    })().catch(err => console.error('APPROVED BOOKING PUSH ERROR:', err));
  }

  res.json({ success: true, booking_id: id, bill_no: billNo });
});

export default router;
