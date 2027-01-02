import express from 'express';
import { dbPool } from '../server.js';
import { requireAdmin, toMySQLDate, maxPastOdometer, logAudit } from '../server.js';
import { findClassesToCancel, cancelClasses, notifyCancellations, refreshStatuses, windowTooLong, MAX_WINDOW_DAYS } from './classCancellation.js';
import { parseMoment } from './carMaintenanceRules.js';

const router = express.Router();

// ---------- GET all active cars ----------
router.get('/', async (req, res, next) => {
  try {
    // A maintenance window that has ended switches itself off.
    await dbPool.query(
      `UPDATE cars SET maintenance = 0
       WHERE school_id = 1 AND maintenance = 1 AND maintenance_until IS NOT NULL AND maintenance_until <= NOW()`
    );
    const [rows] = await dbPool.query(
      `SELECT *, DATE_FORMAT(maintenance_from, '%Y-%m-%d %H:%i') AS maintenance_from_at,
              DATE_FORMAT(maintenance_until, '%Y-%m-%d %H:%i') AS maintenance_until_at
       FROM cars WHERE school_id = 1 ORDER BY id ASC`
    );
    res.json({ success: true, cars: rows });
  } catch (err) {
    console.error('FETCH CARS ERROR:', err);
    next(err);
  }
});

// ---------- ADD a new car ----------
router.post('/', requireAdmin, async (req, res, next) => {
  const {
    car_name, tag, branch, car_registration_no, insurance_policy_no, insurance_company,
    insurance_issue_date, insurance_expiry_date, puc_issue_date, puc_expiry_date,
    price_15_days, price_21_days, inactive
  } = req.body;

  if (!car_name) return res.json({ success: false, error: 'Car name is required' });

  try {
    const [result] = await dbPool.query(`
      INSERT INTO cars
      (car_name, tag, branch, car_registration_no, insurance_policy_no, insurance_company,
       insurance_issue_date, insurance_expiry_date, puc_issue_date, puc_expiry_date,
       price_15_days, price_21_days, inactive, school_id, created_by_id, created_by_type)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [
      car_name,
      tag?.trim() || null,
      branch || null,
      car_registration_no || null,
      insurance_policy_no || null,
      insurance_company || null,
      toMySQLDate(insurance_issue_date),
      toMySQLDate(insurance_expiry_date),
      toMySQLDate(puc_issue_date),
      toMySQLDate(puc_expiry_date),
      price_15_days ?? 0,
      price_21_days ?? 0,
      inactive ? 1 : 0,
      req.schoolId,
      req.session.adminId,
      req.session.adminRole || 'instructor',
    ]);

    res.json({ success: true, car_id: result.insertId });
  } catch (err) {
    console.error('ADD CAR ERROR:', err);
    next(err);
  }
});

// ---------- UPDATE a car ----------
router.put('/:id', requireAdmin, async (req, res, next) => {
  const { id } = req.params;
  const {
    car_name, tag, branch, car_registration_no, insurance_policy_no, insurance_company,
    insurance_issue_date, insurance_expiry_date, puc_issue_date, puc_expiry_date,
    price_15_days, price_21_days, inactive
  } = req.body;

  if (!car_name) return res.json({ success: false, error: 'Car name is required' });

  try {
    await dbPool.query(`
      UPDATE cars SET
        car_name=?,
        tag=?,
        branch=?,
        car_registration_no=?,
        insurance_policy_no=?,
        insurance_company=?,
        insurance_issue_date=?,
        insurance_expiry_date=?,
        puc_issue_date=?,
        puc_expiry_date=?,
        price_15_days=?,
        price_21_days=?,
        inactive=?,
        updated_by_id=?,
        updated_by_type=?
      WHERE id=? AND school_id=?
    `, [
      car_name,
      tag?.trim() || null,
      branch || null,
      car_registration_no || null,
      insurance_policy_no || null,
      insurance_company || null,
      toMySQLDate(insurance_issue_date),
      toMySQLDate(insurance_expiry_date),
      toMySQLDate(puc_issue_date),
      toMySQLDate(puc_expiry_date),
      price_15_days ?? 0,
      price_21_days ?? 0,
      inactive ? 1 : 0,
      req.session.adminId,
      req.session.adminRole || 'instructor',
      id,
      req.schoolId
    ]);

    res.json({ success: true });
  } catch (err) {
    console.error('UPDATE CAR ERROR:', err);
    next(err);
  }
});

// ---------- DELETE a car ----------
router.delete('/:id', requireAdmin, async (req, res, next) => {
  try {
    await dbPool.query('DELETE FROM cars WHERE id=? AND school_id=?', [req.params.id, req.schoolId]);
    res.json({ success: true });
  } catch (err) {
    console.error('DELETE CAR ERROR:', err);
    next(err);
  }
});

// ---------- TOGGLE ACTIVE / INACTIVE ----------
router.patch('/:id/active', requireAdmin, async (req, res, next) => {
  const { id } = req.params;
  const { inactive } = req.body;

  if (inactive === undefined) return res.json({ success: false, error: 'inactive field is required' });

  try {
    await dbPool.query(
      'UPDATE cars SET inactive=?, updated_by_id=?, updated_by_type=? WHERE id=? AND school_id=?',
      [inactive ? 1 : 0, req.session.adminId, req.session.adminRole || 'instructor', id, req.schoolId]
    );
    res.json({ success: true });
  } catch (err) {
    console.error('TOGGLE CAR ACTIVE ERROR:', err);
    next(err);
  }
});

// ---------- MAINTENANCE ----------
// Reads and checks { from, until } ('YYYY-MM-DDTHH:MM', IST) from the body.
function maintenanceWindow(body) {
  const from = parseMoment(body?.from);
  const until = parseMoment(body?.until);
  if (!from || !until) return { error: 'Pick both a start and an end date and time.' };
  if (until <= from) return { error: 'The end must be after the start.' };
  if (windowTooLong(from, until)) return { error: `The window can be at most ${MAX_WINDOW_DAYS} days.` };
  return { from, until };
}

async function loadCar(id, schoolId) {
  const [[car]] = await dbPool.query('SELECT id, car_name FROM cars WHERE id=? AND school_id=? LIMIT 1', [id, schoolId]);
  return car || null;
}

const publicClass = c => ({
  date: c.date, time: c.time, customer_name: c.customerName, instructor_name: c.instructorName,
  branch: c.branch, kind: c.kind,
});

// Which classes putting the car into maintenance for this window would cancel
// (for the confirm step of the admin dialog; nothing is changed).
router.post('/:id/maintenance/preview', requireAdmin, async (req, res, next) => {
  const win = maintenanceWindow(req.body);
  if (win.error) return res.json({ success: false, error: win.error });
  try {
    const car = await loadCar(req.params.id, req.schoolId);
    if (!car) return res.json({ success: false, error: 'Car not found' });
    const classes = await findClassesToCancel(dbPool, { schoolId: req.schoolId, carName: car.car_name, ...win });
    res.json({ success: true, classes: classes.map(publicClass) });
  } catch (err) {
    console.error('CAR MAINTENANCE PREVIEW ERROR:', err);
    next(err);
  }
});

// Turn maintenance on or off.
//   { maintenance: false }                                  → off
//   { maintenance: true, cancel_classes: false }            → on, classes untouched
//   { maintenance: true, cancel_classes: true, from, until } → on for that window,
//     its classes cancelled and the students + instructors told
router.patch('/:id/maintenance', requireAdmin, async (req, res, next) => {
  const on = !!req.body?.maintenance;
  const cancel = on && !!req.body?.cancel_classes;
  const win = cancel ? maintenanceWindow(req.body) : {};
  if (win.error) return res.json({ success: false, error: win.error });

  const actorId = req.session.adminId;
  const actorType = req.session.adminRole || 'instructor';

  try {
    const car = await loadCar(req.params.id, req.schoolId);
    if (!car) return res.json({ success: false, error: 'Car not found' });

    if (!cancel) {
      await dbPool.query(
        `UPDATE cars SET maintenance=?, maintenance_from=?, maintenance_until=NULL, updated_by_id=?, updated_by_type=?
         WHERE id=? AND school_id=?`,
        [on ? 1 : 0, on ? new Date() : null, actorId, actorType, car.id, req.schoolId]
      );
      await logAudit(req, {
        action: on ? 'car.maintenance_on' : 'car.maintenance_off',
        entityType: 'car', entityId: car.id, details: { car_name: car.car_name, cancel_classes: false },
      });
      return res.json({ success: true, cancelled: 0 });
    }

    const conn = await dbPool.getConnection();
    let classes;
    try {
      await conn.beginTransaction();
      const found = await findClassesToCancel(conn, { schoolId: req.schoolId, carName: car.car_name, ...win });
      classes = await cancelClasses(conn, found, { schoolId: req.schoolId, actorId, actorType, reason: 'car_maintenance' });
      await conn.query(
        `UPDATE cars SET maintenance=1, maintenance_from=?, maintenance_until=?, updated_by_id=?, updated_by_type=?
         WHERE id=? AND school_id=?`,
        [win.from, win.until, actorId, actorType, car.id, req.schoolId]
      );
      await conn.commit();
    } catch (err) {
      await conn.rollback().catch(() => {});
      throw err;
    } finally {
      conn.release();
    }

    const cancelled = classes.length;
    await refreshStatuses(classes);
    const notified = await notifyCancellations(req.schoolId, classes, { reason: 'car_maintenance', carName: car.car_name });
    await logAudit(req, {
      action: 'car.maintenance_on', entityType: 'car', entityId: car.id,
      details: { car_name: car.car_name, cancel_classes: true, from: win.from, until: win.until, cancelled, notified },
    });
    res.json({ success: true, cancelled, notified, classes: classes.map(publicClass) });
  } catch (err) {
    console.error('CAR MAINTENANCE ERROR:', err);
    next(err);
  }
});

// ---------- CAR METER: current reading + reset history ----------
// "Current meter" is the floor the next instructor reading must meet or beat
// for this car (see maxPastOdometer in server.js).
router.get('/:id/meter', requireAdmin, async (req, res, next) => {
  try {
    const [[car]] = await dbPool.query(
      'SELECT car_name FROM cars WHERE id=? AND school_id=? LIMIT 1',
      [req.params.id, req.schoolId]
    );
    if (!car || !car.car_name) return res.json({ success: false, error: 'Car not found' });

    const current = await maxPastOdometer(car.car_name, req.schoolId, 0);
    // Resolve created_by_id -> an actual name, from whichever table matches
    // created_by_type, so the history shows who reset it, not just a role.
    const [resets] = await dbPool.query(
      `SELECT cmr.reading, cmr.note, cmr.created_at, cmr.created_by_type,
              COALESCE(a.full_name, a.username, i.instructor_name) AS created_by_name
       FROM car_meter_resets cmr
       LEFT JOIN admins a ON a.id = cmr.created_by_id AND cmr.created_by_type IN ('admin', 'manager') AND a.school_id = cmr.school_id
       LEFT JOIN instructors i ON i.id = cmr.created_by_id AND cmr.created_by_type = 'instructor' AND i.school_id = cmr.school_id
       WHERE cmr.car_name=? AND cmr.school_id=?
       ORDER BY cmr.created_at DESC, cmr.id DESC
       LIMIT 10`,
      [car.car_name, req.schoolId]
    );
    res.json({ success: true, car_name: car.car_name, current_meter: current, resets });
  } catch (err) {
    console.error('CAR METER FETCH ERROR:', err);
    next(err);
  }
});

// ---------- CAR METER: reset the baseline for one car ----------
// Records a reset row; from now on the car's odometer floor is this reading
// (or any higher reading recorded after this moment). Readings entered before
// now are ignored for the floor check — this is how a wrong high reading gets
// unstuck, or a replaced odometer cluster gets a fresh start.
router.post('/:id/meter/reset', requireAdmin, async (req, res, next) => {
  const reading = Number(req.body?.reading);
  const note = (req.body?.note ?? '').toString().trim().slice(0, 255) || null;

  if (!Number.isInteger(reading) || reading < 0) {
    return res.json({ success: false, error: 'Enter a valid meter reading (a whole number, 0 or more).' });
  }

  try {
    const [[car]] = await dbPool.query(
      'SELECT car_name FROM cars WHERE id=? AND school_id=? LIMIT 1',
      [req.params.id, req.schoolId]
    );
    if (!car || !car.car_name) return res.json({ success: false, error: 'Car not found' });

    await dbPool.query(
      `INSERT INTO car_meter_resets
       (school_id, car_name, reading, note, created_by_id, created_by_type)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [req.schoolId, car.car_name, reading, note, req.session.adminId, req.session.adminRole || 'admin']
    );

    const current = await maxPastOdometer(car.car_name, req.schoolId, 0);
    await logAudit(req, {
      action: 'meter.reset',
      entityType: 'car',
      entityId: Number(req.params.id),
      details: { car_name: car.car_name, reading, note },
    });
    res.json({ success: true, current_meter: current });
  } catch (err) {
    console.error('CAR METER RESET ERROR:', err);
    next(err);
  }
});

export default router;
