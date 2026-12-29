import express from "express";
import { dbPool } from "../server.js";
import { requireAdmin } from "../server.js";
import { computeMissingSlots } from "../server.js";
import { verifyLockPassword } from "./lockPassword.js";

const router = express.Router();

/**
 * DASHBOARD LOCK (web panel)
 * The dashboard opens behind the owner's lock password. An unlock lasts
 * DASHBOARD_UNLOCK_MS within the login session, or until "Lock" is pressed.
 */
const DASHBOARD_UNLOCK_MS = 30 * 60 * 1000;
const dashboardUnlocked = req =>
  !!req.session?.dashboardUnlockedAt && Date.now() - req.session.dashboardUnlockedAt < DASHBOARD_UNLOCK_MS;

router.get("/lock-status", requireAdmin, (req, res) => {
  res.json({ success: true, unlocked: dashboardUnlocked(req) });
});

router.post("/unlock", requireAdmin, async (req, res, next) => {
  try {
    const pw = await verifyLockPassword(req, req.body?.password);
    if (!pw.ok) return res.json({ success: false, error: pw.error });
    req.session.dashboardUnlockedAt = Date.now();
    req.session.save(() => res.json({ success: true }));
  } catch (err) { next(err); }
});

router.post("/lock", requireAdmin, (req, res) => {
  delete req.session.dashboardUnlockedAt;
  req.session.save(() => res.json({ success: true }));
});

/**
 * DASHBOARD OVERVIEW STATS
 */
router.get("/stats", requireAdmin, async (req, res) => {
  try {
    const { from, to, month, branch, joinDate } = req.query;

    let whereClause = "WHERE school_id = ?";
    let params = [req.schoolId];

    // Range conditions on the bare column (not DATE(created_at)) so MySQL can
    // use the (school_id, created_at) index.
    if (from && to) {
      whereClause += " AND created_at >= ? AND created_at < DATE(?) + INTERVAL 1 DAY";
      params.push(from, to);
    } else if (month) {
      whereClause += " AND created_at >= CONCAT(?, '-01') AND created_at < CONCAT(?, '-01') + INTERVAL 1 MONTH";
      params.push(month, month);
    }

    if (branch) {
      whereClause += " AND TRIM(LOWER(branch)) = ?";
      params.push(branch.toLowerCase());
    }

    const [
      [totalBookings],
      [active],
      [completed],
      [hold],
      [expired],
      [revenue]
    ] = await Promise.all([
      dbPool.query(`SELECT COUNT(*) AS total FROM bookings ${whereClause}`, params),
      dbPool.query(`SELECT COUNT(*) AS count FROM bookings ${whereClause} AND attendance_status='Active'`, params),
      dbPool.query(`SELECT COUNT(*) AS count FROM bookings ${whereClause} AND attendance_status='Completed'`, params),
      dbPool.query(`SELECT COUNT(*) AS count FROM bookings ${whereClause} AND attendance_status='Hold'`, params),
      dbPool.query(`SELECT COUNT(*) AS count FROM bookings ${whereClause} AND attendance_status='Expired'`, params),
      dbPool.query(`SELECT COALESCE(SUM(total_fees),0) AS training, COALESCE(SUM(COALESCE(advance,0)),0) AS collected, COALESCE(SUM(total_fees) - SUM(COALESCE(advance,0)),0) AS pending, COALESCE(SUM(COALESCE(licence_fee,0)),0) AS licence FROM bookings ${whereClause} AND attendance_status NOT IN ('Pending','Unapproved')`, params)
    ]);

    const _jn = new Date();
    const joinDateStr = joinDate || `${_jn.getFullYear()}-${String(_jn.getMonth()+1).padStart(2,'0')}-${String(_jn.getDate()).padStart(2,'0')}`;
    let todayQuery = "SELECT COUNT(*) AS count FROM bookings WHERE school_id = ? AND created_at >= ? AND created_at < DATE(?) + INTERVAL 1 DAY";
    let todayParams = [req.schoolId, joinDateStr, joinDateStr];
    if (branch) {
      todayQuery += " AND TRIM(LOWER(branch)) = ?";
      todayParams.push(branch.toLowerCase());
    }
    const [todayBookings] = await dbPool.query(todayQuery, todayParams);

    res.json({
      success: true,
      stats: {
        totalBookings: totalBookings[0].total,
        active: active[0].count,
        completed: completed[0].count,
        hold: hold[0].count,
        expired: expired[0].count,
        todayBookings: todayBookings[0].count,
        trainingRevenue:   Number(revenue[0].training),
        collectedRevenue:  Number(revenue[0].collected),
        pendingRevenue:    Number(revenue[0].pending),
        licenceRevenue:    Number(revenue[0].licence)
      }
    });

  } catch (err) {
    console.error("DASHBOARD STATS ERROR:", err);
    res.status(500).json({ success: false });
  }
});

/**
 * BOOKINGS PER BRANCH (CHART)
 */
router.get("/bookings-by-branch", requireAdmin, async (req, res) => {
  try {
    const { from, to, month } = req.query;

    let dateFilter = "AND b.school_id = ?";
    let params = [req.schoolId];

    if (from && to) {
      dateFilter += " AND b.created_at >= ? AND b.created_at < DATE(?) + INTERVAL 1 DAY";
      params.push(from, to);
    } else if (month) {
      dateFilter += " AND b.created_at >= CONCAT(?, '-01') AND b.created_at < CONCAT(?, '-01') + INTERVAL 1 MONTH";
      params.push(month, month);
    }

    const [rows] = await dbPool.query(`
      SELECT
        br.branch_name AS branch,
        COUNT(b.id) AS total
      FROM branches br
      LEFT JOIN bookings b
        ON TRIM(LOWER(b.branch)) = TRIM(LOWER(br.branch_name))
        ${dateFilter}
      GROUP BY br.branch_name
      ORDER BY total DESC
    `, params);

    res.json({ success: true, data: rows });

  } catch (err) {
    console.error("BRANCH CHART ERROR:", err);
    res.status(500).json({ success: false });
  }
});

/**
 * UNLOCK TOTAL REVENUE (WITH FILTERS)
 */
router.post("/unlock-revenue", requireAdmin, async (req, res) => {
  try {
    const { password, from, to, month, branch } = req.body;

    const pw = await verifyLockPassword(req, password);
    if (!pw.ok) {
      return res.status(403).json({ success: false, error: pw.error });
    }

    let whereClause = "WHERE school_id = ?";
    let params = [req.schoolId];

    // Range conditions on the bare column (not DATE(created_at)) so MySQL can
    // use the (school_id, created_at) index.
    if (from && to) {
      whereClause += " AND created_at >= ? AND created_at < DATE(?) + INTERVAL 1 DAY";
      params.push(from, to);
    } else if (month) {
      whereClause += " AND created_at >= CONCAT(?, '-01') AND created_at < CONCAT(?, '-01') + INTERVAL 1 MONTH";
      params.push(month, month);
    }

    if (branch) {
      whereClause += " AND branch = ?";
      params.push(branch);
    }

    const [[row]] = await dbPool.query(
      `SELECT COALESCE(SUM(total_fees),0) AS training, COALESCE(SUM(COALESCE(advance,0)),0) AS collected, COALESCE(SUM(total_fees) - SUM(COALESCE(advance,0)),0) AS pending, COALESCE(SUM(COALESCE(licence_fee,0)),0) AS licence FROM bookings ${whereClause} AND attendance_status NOT IN ('Pending','Unapproved')`,
      params
    );

    res.json({
      success: true,
      trainingRevenue:  Number(row.training),
      collectedRevenue: Number(row.collected),
      pendingRevenue:   Number(row.pending),
      licenceRevenue:   Number(row.licence)
    });
  } catch (err) {
    console.error("UNLOCK REVENUE ERROR:", err);
    res.status(500).json({ success: false });
  }
});

/**
 * EXPENSE SUMMARY FOR DASHBOARD
 */
router.get("/expense-summary", requireAdmin, async (req, res) => {
  try {
    const { from, to, month, branch } = req.query;

    const conditions = ['e.school_id = ?'];
    const params = [req.schoolId];

    if (from && to) {
      conditions.push('e.expense_date BETWEEN ? AND ?');
      params.push(from, to);
    } else if (month) {
      conditions.push("e.expense_date >= CONCAT(?, '-01') AND e.expense_date < CONCAT(?, '-01') + INTERVAL 1 MONTH");
      params.push(month, month);
    }
    if (branch) { conditions.push('e.branch = ?'); params.push(branch); }

    const where = 'WHERE ' + conditions.join(' AND ');

    const [[row]] = await dbPool.query(`
      SELECT
        COALESCE(SUM(e.amount), 0) AS total,
        COALESCE(SUM(CASE WHEN ec.name LIKE '%Salary%' OR ec.name = 'OVER TIME' THEN e.amount ELSE 0 END), 0) AS salary,
        COALESCE(SUM(CASE WHEN ec.name LIKE '%Fuel%' THEN e.amount ELSE 0 END), 0) AS fuel,
        COALESCE(SUM(CASE WHEN ec.name LIKE '%Repair%' OR ec.name LIKE '%Wash%' OR ec.name LIKE 'AMC%' OR ec.name LIKE '%insurance%' THEN e.amount ELSE 0 END), 0) AS maintenance,
        COALESCE(SUM(CASE WHEN ec.name LIKE '%Rent%' THEN e.amount ELSE 0 END), 0) AS rent,
        COALESCE(SUM(CASE WHEN ec.name NOT LIKE '%Salary%' AND ec.name != 'OVER TIME' AND ec.name NOT LIKE '%Fuel%' AND ec.name NOT LIKE '%Repair%' AND ec.name NOT LIKE '%Wash%' AND ec.name NOT LIKE 'AMC%' AND ec.name NOT LIKE '%insurance%' AND ec.name NOT LIKE '%Rent%' THEN e.amount ELSE 0 END), 0) AS other
      FROM expenses e
      LEFT JOIN expense_categories ec ON e.category_id = ec.id
      ${where}
    `, params);

    res.json({
      success: true,
      total:       Number(row.total),
      salary:      Number(row.salary),
      fuel:        Number(row.fuel),
      maintenance: Number(row.maintenance),
      rent:        Number(row.rent),
      other:       Number(row.other)
    });
  } catch (err) {
    console.error("EXPENSE SUMMARY ERROR:", err);
    res.status(500).json({ success: false });
  }
});

/**
 * GET ALL BRANCHES
 */
router.get("/branches", requireAdmin, async (req, res) => {
  try {
    const [rows] = await dbPool.query(`SELECT branch_name FROM branches WHERE school_id = ? ORDER BY branch_name`, [req.schoolId]);
    res.json({ success: true, data: rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false });
  }
});

/**
 * MOST RECENT DATE THAT HAS ATTENDANCE RECORDS
 */
router.get("/last-attendance-date", requireAdmin, async (req, res, next) => {
  try {
    const { branch } = req.query;
    let sql = `
      SELECT DATE_FORMAT(MAX(a.date), '%Y-%m-%d') AS last_date
      FROM attendance a
      JOIN bookings b ON a.booking_id = b.id
      WHERE b.school_id = ? AND a.present >= 1
    `;
    const params = [req.schoolId];
    if (branch) {
      sql += ' AND TRIM(LOWER(b.branch)) = ?';
      params.push(branch.toLowerCase());
    }
    const [[row]] = await dbPool.query(sql, params);
    res.json({ success: true, date: row.last_date || null });
  } catch (err) {
    console.error('LAST-ATTENDANCE-DATE ERROR:', err);
    next(err);
  }
});

/**
 * TODAY'S SLOT STATS + STUDENTS PRESENT TODAY
 */
router.get("/today-slots", requireAdmin, async (req, res) => {
  try {
    const { branch, date } = req.query;
    const targetDate = date ? new Date(date) : new Date();
    targetDate.setHours(0, 0, 0, 0);
    const targetDateStr = `${targetDate.getFullYear()}-${String(targetDate.getMonth()+1).padStart(2,'0')}-${String(targetDate.getDate()).padStart(2,'0')}`;

    // Present + Absent counts per branch from real attendance records.
    const attParams = [req.schoolId, targetDateStr];
    if (branch) attParams.push(branch.toLowerCase());
    const branchFilter = branch ? 'AND TRIM(LOWER(b.branch)) = ?' : '';

    const [presentRows] = await dbPool.query(`
      SELECT TRIM(b.branch) AS branch, COUNT(a.id) AS cnt
      FROM attendance a JOIN bookings b ON a.booking_id = b.id
      WHERE b.school_id = ? AND a.date = ? AND a.present >= 1 ${branchFilter}
      GROUP BY TRIM(b.branch)
    `, attParams);

    const [absentRows] = await dbPool.query(`
      SELECT TRIM(b.branch) AS branch, COUNT(a.id) AS cnt
      FROM attendance a JOIN bookings b ON a.booking_id = b.id
      WHERE b.school_id = ? AND a.date = ? AND a.present = 0 ${branchFilter}
      GROUP BY TRIM(b.branch)
    `, attParams);

    // Ad-hoc / extra lessons (schedule_slots) marked present are real lessons
    // too — present_days counts them — so they belong in P alongside the
    // regular attendance rows (a student with an extra lesson counts twice).
    const [adhocRows] = await dbPool.query(`
      SELECT TRIM(b.branch) AS branch, COUNT(ss.id) AS cnt
      FROM schedule_slots ss JOIN bookings b ON ss.booking_id = b.id
      WHERE b.school_id = ? AND ss.date = ? AND ss.present = 1 ${branchFilter}
      GROUP BY TRIM(b.branch)
    `, attParams);

    const presentByBranch = {};
    presentRows.forEach(r => { presentByBranch[r.branch] = Number(r.cnt); });
    adhocRows.forEach(r => { presentByBranch[r.branch] = (presentByBranch[r.branch] || 0) + Number(r.cnt); });
    const absentByBranch = {};
    absentRows.forEach(r => { absentByBranch[r.branch] = Number(r.cnt); });

    // Missing = same definition Trip Logs uses: a slot only counts once its
    // scheduled time (plus grace period) has actually passed with no trip and
    // no attendance recorded — not every slot scheduled for today upfront.
    const missingEntries = await computeMissingSlots(req.schoolId, targetDateStr, targetDateStr, undefined, undefined, undefined);
    const missingByBranch = {};
    missingEntries.forEach(m => {
      const br = (m.branch || '').trim();
      if (branch && br.toLowerCase() !== branch.toLowerCase()) return;
      missingByBranch[br] = (missingByBranch[br] || 0) + 1;
    });

    let totalPresent = 0, totalAbsent = 0, totalMissing = 0;
    const allBranches = new Set([
      ...Object.keys(presentByBranch),
      ...Object.keys(absentByBranch),
      ...Object.keys(missingByBranch)
    ]);
    const branchStats = [...allBranches].sort().map(branchName => {
      const present = presentByBranch[branchName] || 0;
      const absent  = absentByBranch[branchName]  || 0;
      const missing = missingByBranch[branchName] || 0;
      const total   = present + absent + missing;
      totalPresent += present;
      totalAbsent  += absent;
      totalMissing += missing;
      return { branch: branchName, present, absent, missing, total };
    });

    res.json({
      success: true,
      studentsPresent: totalPresent,
      studentsAbsent: totalAbsent,
      studentsMissing: totalMissing,
      branchStats
    });

  } catch (err) {
    console.error("TODAY SLOT STATS ERROR:", err);
    res.status(500).json({ success: false });
  }
});

/**
 * MONTHLY BOOKING TRENDS (Last 6 months)
 */
router.get("/monthly-trends", requireAdmin, async (req, res) => {
  try {
    const { branch } = req.query;

    let whereClause = "WHERE school_id = ? AND attendance_status NOT IN ('Pending','Unapproved')";
    let params = [req.schoolId];

    if (branch) {
      whereClause += " AND TRIM(LOWER(branch)) = ?";
      params.push(branch.toLowerCase());
    }

    const [rows] = await dbPool.query(`
      SELECT
        DATE_FORMAT(created_at, '%Y-%m') AS month,
        COUNT(*) AS bookings,
        COALESCE(SUM(total_fees + COALESCE(licence_fee,0)), 0) AS revenue
      FROM bookings
      ${whereClause}
      GROUP BY DATE_FORMAT(created_at, '%Y-%m')
      ORDER BY month DESC
      LIMIT 6
    `, params);

    res.json({ success: true, data: rows.reverse() });

  } catch (err) {
    console.error("MONTHLY TRENDS ERROR:", err);
    res.status(500).json({ success: false });
  }
});

/**
 * EXAM PERFORMANCE STATS
 */
router.get("/exam-stats", requireAdmin, async (req, res) => {
  try {
    const [[stats]] = await dbPool.query(`
      SELECT
        COUNT(*) AS totalAttempts,
        SUM(CASE WHEN result = 'PASS' THEN 1 ELSE 0 END) AS passed,
        SUM(CASE WHEN result = 'FAIL' THEN 1 ELSE 0 END) AS failed,
        ROUND(AVG(score), 1) AS avgScore
      FROM exam_attempts
      WHERE status = 'completed' AND school_id = ?
    `, [req.schoolId]);

    res.json({
      success: true,
      data: {
        totalAttempts: stats.totalAttempts || 0,
        passed: stats.passed || 0,
        failed: stats.failed || 0,
        avgScore: stats.avgScore || 0
      }
    });

  } catch (err) {
    console.error("EXAM STATS ERROR:", err);
    res.status(500).json({ success: false });
  }
});

/**
 * TRAINING DAYS POPULARITY
 */
router.get("/package-popularity", requireAdmin, async (req, res) => {
  try {
    const { branch } = req.query;

    let whereClause = "WHERE school_id = ?";
    let params = [req.schoolId];

    if (branch) {
      whereClause += " AND TRIM(LOWER(branch)) = ?";
      params.push(branch.toLowerCase());
    }

    const [rows] = await dbPool.query(`
      SELECT training_days AS package, COUNT(*) AS count
      FROM bookings
      ${whereClause}
      GROUP BY training_days
      ORDER BY count DESC
    `, params);

    res.json({ success: true, data: rows });

  } catch (err) {
    console.error("PACKAGE POPULARITY ERROR:", err);
    res.status(500).json({ success: false });
  }
});

/**
 * INSTRUCTOR WORKLOAD
 */
router.get("/instructor-workload", requireAdmin, async (req, res) => {
  try {
    const { branch } = req.query;

    let whereClause = "WHERE b.school_id = ? AND b.attendance_status = 'Active' AND b.instructor_name IS NOT NULL AND b.instructor_name != ''";
    let params = [req.schoolId];

    if (branch) {
      whereClause += " AND TRIM(LOWER(b.branch)) = ?";
      params.push(branch.toLowerCase());
    }

    const [rows] = await dbPool.query(`
      SELECT b.instructor_name AS instructor, COUNT(*) AS activeStudents
      FROM bookings b
      ${whereClause}
      GROUP BY b.instructor_name
      ORDER BY activeStudents DESC
      LIMIT 10
    `, params);

    res.json({ success: true, data: rows });

  } catch (err) {
    console.error("INSTRUCTOR WORKLOAD ERROR:", err);
    res.status(500).json({ success: false });
  }
});

/**
 * CAR WORKLOAD
 */
router.get("/car-workload", requireAdmin, async (req, res) => {
  try {
    const { branch } = req.query;

    let whereClause = "WHERE c.school_id = ?";
    let params = [req.schoolId];

    if (branch) {
      whereClause += " AND TRIM(LOWER(c.branch)) = ?";
      params.push(branch.toLowerCase());
    }

    const [rows] = await dbPool.query(`
      SELECT c.car_name AS car,
        COUNT(CASE WHEN b.attendance_status = 'Active' THEN 1 END) AS activeStudents
      FROM cars c
      LEFT JOIN bookings b ON b.car_name = c.car_name AND b.school_id = c.school_id
      ${whereClause}
      GROUP BY c.car_name
      ORDER BY activeStudents DESC
    `, params);

    res.json({ success: true, data: rows });

  } catch (err) {
    console.error("CAR WORKLOAD ERROR:", err);
    res.status(500).json({ success: false });
  }
});

/**
 * ENQUIRY TRENDS
 */
router.get("/enquiry-trends", requireAdmin, async (req, res) => {
  try {
    const { branch, heard_about, granularity = 'day' } = req.query;

    let whereClause = "WHERE e.school_id = ?";
    let params = [req.schoolId];

    if (branch) {
      whereClause += " AND TRIM(LOWER(b.branch_name)) = ?";
      params.push(branch.toLowerCase());
    }

    if (heard_about) {
      whereClause += " AND e.hear_about = ?";
      params.push(heard_about);
    }

    const periodExpr = granularity === 'year' ? 'YEAR(e.created_at)'
      : granularity === 'week' ? "DATE_FORMAT(e.created_at, '%x-W%v')"
      : granularity === 'day'  ? "DATE_FORMAT(e.created_at, '%Y-%m-%d')"
      : "DATE_FORMAT(e.created_at, '%Y-%m')";
    const limitVal = granularity === 'day' ? 30 : granularity === 'week' ? 16 : granularity === 'year' ? 10 : 12;

    const [rows] = await dbPool.query(`
      SELECT ${periodExpr} AS period, COUNT(*) AS count
      FROM enquiries e
      LEFT JOIN branches b ON e.branch_id = b.id
      ${whereClause}
      GROUP BY period
      ORDER BY period DESC
      LIMIT ${limitVal}
    `, params);

    res.json({ success: true, data: rows.reverse() });

  } catch (err) {
    console.error("ENQUIRY TRENDS ERROR:", err);
    res.status(500).json({ success: false });
  }
});

/**
 * GET UNIQUE HEARD_ABOUT VALUES
 */
router.get("/heard-about-options", requireAdmin, async (req, res) => {
  try {
    const [rows] = await dbPool.query(`
      SELECT DISTINCT hear_about FROM enquiries
      WHERE school_id = ? AND hear_about IS NOT NULL AND hear_about != ''
      ORDER BY hear_about
    `, [req.schoolId]);
    res.json({ success: true, data: rows.map(r => r.hear_about) });
  } catch (err) {
    console.error("HEARD ABOUT OPTIONS ERROR:", err);
    res.status(500).json({ success: false });
  }
});

/**
 * ENROLLMENT TRENDS (with granularity)
 */
router.get("/enrollment-trends", requireAdmin, async (req, res) => {
  try {
    const { branch, granularity = 'day' } = req.query;

    // An enrollment counts on the day the booking was created, whatever its
    // status — same rule as the "Joined" card. Excluding 'Pending' (course not
    // started yet) made recent days undercount and past days grow over time.
    let whereClause = "WHERE school_id = ?";
    let params = [req.schoolId];

    if (branch) {
      whereClause += " AND TRIM(LOWER(branch)) = ?";
      params.push(branch.toLowerCase());
    }

    const periodExpr = granularity === 'year' ? 'YEAR(created_at)'
      : granularity === 'week' ? "DATE_FORMAT(created_at, '%x-W%v')"
      : granularity === 'day'  ? "DATE_FORMAT(created_at, '%Y-%m-%d')"
      : "DATE_FORMAT(created_at, '%Y-%m')";
    const limitVal = granularity === 'day' ? 30 : granularity === 'week' ? 16 : granularity === 'year' ? 10 : 12;

    const [rows] = await dbPool.query(`
      SELECT ${periodExpr} AS period, COUNT(*) AS count,
             COALESCE(SUM(CASE WHEN attendance_status NOT IN ('Pending','Unapproved')
                               THEN total_fees + COALESCE(licence_fee,0) END), 0) AS revenue
      FROM bookings
      ${whereClause}
      GROUP BY period
      ORDER BY period DESC
      LIMIT ${limitVal}
    `, params);

    res.json({ success: true, data: rows.reverse() });

  } catch (err) {
    console.error("ENROLLMENT TRENDS ERROR:", err);
    res.status(500).json({ success: false });
  }
});

/**
 * ATTENDANCE TRENDS
 */
router.get("/attendance-trends", requireAdmin, async (req, res) => {
  try {
    const { branch, granularity = 'month' } = req.query;
    const branchFilter = branch ? 'AND TRIM(LOWER(b.branch)) = ?' : '';
    const branchParam  = branch ? [branch.toLowerCase()] : [];

    let rows;

    if (granularity === 'day') {
      // Same definitions as the dashboard's Attendance card (/today-slots), so
      // every bar matches that card for its date: present/absent from
      // attendance records, plus "not yet marked" = slots computeMissingSlots
      // reports as due with no trip and no attendance (the Trip Logs rule).
      // Previously only today got a not-yet-marked count, so unmarked lessons
      // on every earlier day silently disappeared from the chart.
      const nums = Array.from({length: 30}, (_, i) => `SELECT ${i} AS seq`).join(' UNION ALL ');

      const [r] = await dbPool.query(`
        SELECT
          DATE_FORMAT(cal.dt, '%Y-%m-%d') AS period,
          COALESCE(att.present_count, 0) AS present_count,
          COALESCE(att.absent_count,  0) AS absent_count
        FROM (SELECT CURDATE() - INTERVAL seq DAY AS dt FROM (${nums}) n) cal
        LEFT JOIN (
          SELECT DATE_FORMAT(DATE(a.date), '%Y-%m-%d') AS dt,
            SUM(CASE WHEN a.present >= 1 THEN 1 ELSE 0 END) AS present_count,
            SUM(CASE WHEN a.present = 0  THEN 1 ELSE 0 END) AS absent_count
          FROM attendance a
          JOIN bookings b ON a.booking_id = b.id
          WHERE b.school_id = ? AND a.date >= CURDATE() - INTERVAL 29 DAY
            ${branchFilter}
          GROUP BY DATE_FORMAT(DATE(a.date), '%Y-%m-%d')
        ) att ON att.dt = DATE_FORMAT(cal.dt, '%Y-%m-%d')
        ORDER BY cal.dt ASC
      `, [req.schoolId, ...branchParam]);

      const fromStr = r[0].period;
      const toStr = r[r.length - 1].period;
      const missingEntries = await computeMissingSlots(req.schoolId, fromStr, toStr, undefined, undefined, undefined);
      const missingByDate = {};
      missingEntries.forEach(m => {
        if (branch && (m.branch || '').trim().toLowerCase() !== branch.toLowerCase()) return;
        const dateStr = m.started_at.slice(0, 10);
        missingByDate[dateStr] = (missingByDate[dateStr] || 0) + 1;
      });

      rows = r.map(row => {
        const present = Number(row.present_count);
        const absent = Number(row.absent_count);
        const missing = missingByDate[row.period] || 0;
        return { ...row, missing_count: missing, total: present + absent + missing };
      });
    } else {
      const periodExpr = granularity === 'year' ? 'YEAR(a.date)'
        : granularity === 'week' ? "DATE_FORMAT(a.date, '%x-W%v')"
        : "DATE_FORMAT(a.date, '%Y-%m')";
      const limit = granularity === 'year' ? 5 : granularity === 'week' ? 16 : 12;
      const [r] = await dbPool.query(`
        SELECT
          ${periodExpr} AS period,
          SUM(CASE WHEN a.present >= 1 THEN 1 ELSE 0 END) AS present_count,
          SUM(CASE WHEN a.present = 0  THEN 1 ELSE 0 END) AS absent_count,
          COUNT(*) AS total
        FROM attendance a
        JOIN bookings b ON a.booking_id = b.id
        WHERE b.school_id = ? AND b.attendance_status IN ('Active','Completed','Expired','Hold')
          ${branchFilter}
        GROUP BY period
        ORDER BY period DESC
        LIMIT ${limit}
      `, [req.schoolId, ...branchParam]);
      rows = r.reverse();
    }

    res.json({ success: true, data: rows });

  } catch (err) {
    console.error("ATTENDANCE TRENDS ERROR:", err);
    res.status(500).json({ success: false });
  }
});

export default router;
