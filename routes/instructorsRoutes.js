import express from 'express';
import { dbPool, requireAdmin } from '../server.js';
import { staffEmailError } from './emailIdentity.js';

const router = express.Router();

// Adding, editing and switching off employees (and so their role and login
// email) is office work. requireAdmin alone also lets an instructor's app
// session through, which could promote itself to manager.
const isOffice = req => ['admin', 'manager'].includes(req.session?.adminRole);
function requireOffice(req, res, next) {
  requireAdmin(req, res, () => {
    if (isOffice(req)) return next();
    res.status(403).json({ success: false, error: 'Admins and managers only' });
  });
}

/*
  GET all instructors
*/
router.get('/', async (req, res) => {
  try {
    const role = (req.query.role || '').trim();
    const branch = (req.query.branch || '').trim();
    const conditions = ['school_id = ?'];
    const params = [1];
    if (role) { conditions.push('role = ?'); params.push(role); }
    // An instructor can teach at a second branch (branch2) — anyone filtering
    // "instructors at branch X" must match either column, not just the first.
    if (branch) { conditions.push('(branch = ? OR branch2 = ?)'); params.push(branch, branch); }
    const where = 'WHERE ' + conditions.join(' AND ');

    const [rows] = await dbPool.query(`
      SELECT ${isOffice(req)
        ? 'id, employee_no, role, instructor_name, email, mobile_no, branch, branch2, drivers_license, adhar_no, address, is_active'
        // Public pages (booking form) only need names and branches. Contact
        // and ID details — and employee no + mobile, the old app login — stay
        // with the office.
        : 'id, role, instructor_name, branch, branch2, is_active'}
      FROM instructors
      ${where}
      ORDER BY id DESC
    `, params);
    res.json({ success: true, instructors: rows });
  } catch (err) {
    console.error('INSTRUCTORS LIST ERROR:', err);
    res.status(500).json({ success: false, error: 'Internal error' });
  }
});

/*
  ADD new instructor
*/
router.post('/', requireOffice, async (req, res) => {
  const { instructor_name, email, mobile_no, branch, branch2, drivers_license, adhar_no, address, role } = req.body;

  if (!instructor_name) return res.json({ success: false, error: 'Employee name is required' });

  try {
    const emailErr = await staffEmailError(email, { type: 'instructor' });
    if (emailErr) return res.json({ success: false, error: emailErr });
    const [result] = await dbPool.query(`
      INSERT INTO instructors
      (instructor_name, email, mobile_no, branch, branch2, drivers_license, adhar_no, address, role, is_active, school_id, created_by_id, created_by_type)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
    `, [instructor_name, String(email || '').trim().toLowerCase(), mobile_no || '', branch || '', (branch2 || '').trim() || null, drivers_license || '', adhar_no || '', address || '', role || 'Instructor', req.schoolId, req.session.adminId, req.session.adminRole || 'instructor']);

    const newId = result.insertId;
    const employee_no = `EMP${String(newId).padStart(3, '0')}`;
    await dbPool.query(`UPDATE instructors SET employee_no = ? WHERE id = ?`, [employee_no, newId]);

    res.json({ success: true, instructor_id: newId, employee_no });
  } catch (err) {
    console.error('INSTRUCTOR CREATE ERROR:', err);
    res.status(500).json({ success: false, error: 'Internal error' });
  }
});

/*
  UPDATE instructor
*/
router.put('/:id', requireOffice, async (req, res) => {
  const { id } = req.params;
  const { instructor_name, email, mobile_no, branch, branch2, drivers_license, adhar_no, address, role } = req.body;

  if (!instructor_name) return res.json({ success: false, error: 'Employee name is required' });

  try {
    // Staff sign in with their email: a changed one must be real and not anyone else's.
    const [[cur]] = await dbPool.query('SELECT email FROM instructors WHERE id = ? AND school_id = ?', [id, req.schoolId]);
    if ((cur?.email || '').trim().toLowerCase() !== String(email || '').trim().toLowerCase()) {
      const emailErr = await staffEmailError(email, { type: 'instructor', id: Number(id) });
      if (emailErr) return res.json({ success: false, error: emailErr });
    }
    await dbPool.query(`
      UPDATE instructors SET
        instructor_name=?, email=?, mobile_no=?, branch=?, branch2=?, drivers_license=?, adhar_no=?, address=?, role=?,
        updated_by_id=?, updated_by_type=?
      WHERE id=? AND school_id=?
    `, [instructor_name, String(email || '').trim().toLowerCase(), mobile_no || '', branch || '', (branch2 || '').trim() || null, drivers_license || '', adhar_no || '', address || '', role || 'Instructor', req.session.adminId, req.session.adminRole || 'instructor', id, req.schoolId]);

    res.json({ success: true });
  } catch (err) {
    console.error('INSTRUCTOR UPDATE ERROR:', err);
    res.status(500).json({ success: false, error: 'Internal error' });
  }
});

/*
  TOGGLE instructor active/inactive
*/
router.patch('/:id/active', requireOffice, async (req, res) => {
  const { id } = req.params;
  const { is_active } = req.body;
  try {
    await dbPool.query(
      `UPDATE instructors SET is_active=?, updated_by_id=?, updated_by_type=? WHERE id=? AND school_id=?`,
      [is_active ? 1 : 0, req.session.adminId, req.session.adminRole || 'instructor', id, req.schoolId]
    );
    res.json({ success: true });
  } catch (err) {
    console.error('INSTRUCTOR STATUS TOGGLE ERROR:', err);
    res.status(500).json({ success: false, error: 'Internal error' });
  }
});

/*
  DELETE instructor
*/
router.delete('/:id', requireOffice, async (req, res) => {
  const { id } = req.params;
  try {
    const [result] = await dbPool.query('DELETE FROM instructors WHERE id=? AND school_id=?', [id, req.schoolId]);

    if (result.affectedRows === 0) return res.status(404).json({ success: false, error: 'Instructor not found' });

    res.json({ success: true });
  } catch (err) {
    console.error('INSTRUCTOR DELETE ERROR:', err);
    res.status(500).json({ success: false, error: 'Internal error' });
  }
});

export default router;
