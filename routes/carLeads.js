// "Planning to buy a car in the next 6 months?" in the student app, and the
// admin's Car Leads list of who said yes. Sharing a student's number with a
// dealer needs its own yes (share_consent); without it the list and its CSV
// leave the number out. One row per student, found through all their bookings.

import express from "express";
import { dbPool, requireAdmin, requireExamUser, isAppFeatureEnabled, logAudit } from "../server.js";
import { ownBookingIds } from "./vehicleReminders.js";

export const studentCarLeads = express.Router();
export const adminCarLeads = express.Router();

// Answers go stale: ask again after this many days.
const ASK_AGAIN_DAYS = { yes: 180, no: 90 };

const fail = (res, error) => res.json({ success: false, error });

async function findLead(bookingIds) {
  const [[row]] = await dbPool.query(
    `SELECT id, interested, share_consent, DATEDIFF(CURDATE(), DATE(answered_at)) AS age_days
     FROM car_buying_leads WHERE booking_id IN (?) ORDER BY answered_at DESC, id DESC LIMIT 1`,
    [bookingIds]
  );
  return row;
}

// Called when a student deletes their app account.
export async function deleteCarLead(loginBookingId) {
  if (!loginBookingId) return;
  await dbPool.query(`DELETE FROM car_buying_leads WHERE booking_id IN (?)`, [await ownBookingIds(loginBookingId)]);
}

studentCarLeads.use(requireExamUser, async (req, res, next) => {
  try {
    if (!req.session.examUser.login_booking_id) return fail(res, "Only students of the school can use this");
    if (!(await isAppFeatureEnabled("feature_car_leads"))) return fail(res, "This feature is currently unavailable");
    req.bookingIds = await ownBookingIds(req.session.examUser.login_booking_id);
    next();
  } catch (err) { next(err); }
});

// `ask` = show the question on Home now. interested / share_consent are null
// until answered.
studentCarLeads.get("/", async (req, res, next) => {
  try {
    const lead = await findLead(req.bookingIds);
    if (!lead) return res.json({ success: true, ask: true, interested: null, share_consent: null });
    const interested = !!lead.interested;
    const stale = lead.age_days >= (interested ? ASK_AGAIN_DAYS.yes : ASK_AGAIN_DAYS.no);
    res.json({
      success: true, interested,
      share_consent: lead.share_consent === null ? null : !!lead.share_consent,
      ask: stale || (interested && lead.share_consent === null),
    });
  } catch (err) { next(err); }
});

// { interested, share_consent? }. A yes without share_consent is saved as "not
// asked yet"; a no always withdraws it.
studentCarLeads.post("/", async (req, res, next) => {
  const { interested, share_consent } = req.body || {};
  if (typeof interested !== "boolean" || (share_consent !== undefined && typeof share_consent !== "boolean")) {
    return fail(res, "Invalid answer");
  }
  const share = !interested ? 0 : share_consent === undefined ? null : Number(share_consent);
  const conn = await dbPool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query(`DELETE FROM car_buying_leads WHERE booking_id IN (?)`, [req.bookingIds]);
    await conn.query(
      `INSERT INTO car_buying_leads (school_id, booking_id, interested, share_consent, answered_at) VALUES (?, ?, ?, ?, NOW())
       ON DUPLICATE KEY UPDATE interested = VALUES(interested), share_consent = VALUES(share_consent), answered_at = NOW()`,
      [req.schoolId, req.session.examUser.login_booking_id, Number(interested), share]
    );
    await conn.commit();
    res.json({ success: true });
  } catch (err) {
    await conn.rollback().catch(() => {});
    next(err);
  } finally {
    conn.release();
  }
});

adminCarLeads.get("/", requireAdmin, async (req, res, next) => {
  if (!["admin", "manager"].includes(req.session.adminRole)) {
    return res.status(403).json({ success: false, error: "Only an admin or manager can see car leads" });
  }
  try {
    const [[counts]] = await dbPool.query(
      `SELECT COUNT(*) AS answered, COALESCE(SUM(interested = 1), 0) AS yes,
              COALESCE(SUM(interested = 1 AND share_consent = 1), 0) AS can_share
       FROM car_buying_leads WHERE school_id = ?`, [req.schoolId]
    );
    const [leads] = await dbPool.query(
      `SELECT l.id, b.customer_name, TRIM(b.branch) AS branch, b.attendance_status,
              IF(l.share_consent = 1, b.mobile_no, NULL) AS mobile_no, COALESCE(l.share_consent, 0) AS can_share,
              DATE_FORMAT(l.answered_at, '%Y-%m-%d') AS answered_on
       FROM car_buying_leads l JOIN bookings b ON b.id = l.booking_id
       WHERE l.school_id = ? AND l.interested = 1
       ORDER BY l.answered_at DESC, l.id DESC LIMIT 1000`, [req.schoolId]
    );
    res.json({
      success: true, leads,
      counts: { answered: Number(counts.answered), yes: Number(counts.yes), can_share: Number(counts.can_share) },
    });
  } catch (err) { next(err); }
});

// The panel makes the CSV itself and reports it here, so there's a record of
// who took students' numbers out of the system.
adminCarLeads.post("/exported", requireAdmin, async (req, res, next) => {
  try {
    await logAudit(req, { action: "car_leads.export", entityType: "car_leads", entityId: null, details: { count: Number(req.body?.count) || 0 } });
    res.json({ success: true });
  } catch (err) { next(err); }
});
