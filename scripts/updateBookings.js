// scripts/updateBookings.js
import { dbPool, computeAttendanceStatus } from '../server.js';

export default async function updateBookingsStatus() {
  console.log('Starting attendance status update...');

  try {
    // Fetch all bookings
    const [bookings] = await dbPool.query(
      `SELECT id, starting_from, training_days, present_days, hold_status, extended_days, school_cancelled_days, manually_completed_at FROM bookings`
    );

    // Loop through each booking and recompute attendance_status
    for (const booking of bookings) {
      const newStatus = computeAttendanceStatus(booking);

      try {
        if (newStatus === 'Expired') {
          await dbPool.query(
            `UPDATE bookings SET attendance_status = ? WHERE id = ? AND attendance_status <> 'Unapproved'`,
            [newStatus, booking.id]
          );
        } else {
          // Clear any past expiry reason once a booking leaves the Expired
          // state — a fresh expiry later should prompt for a fresh reason.
          await dbPool.query(
            `UPDATE bookings SET attendance_status = ?, expiry_reason = NULL, expiry_reason_at = NULL WHERE id = ? AND attendance_status <> 'Unapproved'`,
            [newStatus, booking.id]
          );
        }
      } catch (err) {
        console.error(`Error updating booking ID ${booking.id}:`, err);
      }
    }

    console.log('Attendance status update completed.');
  } catch (err) {
    console.error('Error in updateBookingsStatus:', err);
    throw err;
  }
}
