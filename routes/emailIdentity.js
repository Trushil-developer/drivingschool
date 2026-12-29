// Who an email address belongs to: one admin, one instructor/manager, a DMDS
// student, or nobody at the school (a normal app customer).
//
// Many saved emails are fake placeholders (one gmail address is on hundreds of
// bookings, and several instructors share one), so an email only counts for a
// person when it's a real-looking address used by that one person alone.
// Anything else is treated as "no email" and shown on the admin "Fix emails"
// page.
import { dbPool } from "../server.js";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;

// Local parts staff typed when a student had no email.
const FAKE_LOCAL_RE = /^(xyz|abc|test|dummy|demo|sample|none|noemail|nomail|na|nil|null|no|email|mail)[0-9._-]*$/i;
const FAKE_DOMAIN_RE = /(^|\.)(example\.(com|org|net)|test\.com|domain\.com|email\.com|local)$/i;

export function normalizeEmail(email) {
  return String(email ?? "").trim().toLowerCase();
}

export function isValidEmail(email) {
  const e = normalizeEmail(email);
  return e.length <= 150 && EMAIL_RE.test(e);
}

// True when the address looks typed-in-to-fill-the-field rather than real.
export function isPlaceholderEmail(email) {
  const e = normalizeEmail(email);
  if (!isValidEmail(e)) return true;
  const [local, domain] = e.split("@");
  if (FAKE_LOCAL_RE.test(local)) return true;
  if (/^(.)\1+$/.test(local)) return true;           // aaaa@, xxxx@
  return FAKE_DOMAIN_RE.test(domain);
}

const digits = s => String(s ?? "").replace(/\D/g, "");

// The person a booking belongs to: its mobile number, or its name when there
// is no number. Siblings who share a parent's email and mobile count as one.
const bookingPersonKey = b => digits(b.mobile_no) || `name:${String(b.customer_name ?? "").trim().toLowerCase()}`;

/**
 * Resolve an email to its owner.
 *
 * Returns one of:
 *   { kind: 'admin',      admin }                  one active admin
 *   { kind: 'manager',    instructor }             one active manager
 *   { kind: 'instructor', instructor }             one active instructor
 *   { kind: 'student',    bookings, schoolId }     bookings of one person
 *   { kind: 'customer' }                           not the school's
 *   { kind: 'blocked', reason }                    a staff email that's fake
 *                                                  or shared — can't log in
 *                                                  until an admin fixes it
 */
export async function resolveEmailOwner(rawEmail) {
  const email = normalizeEmail(rawEmail);
  const [admins] = await dbPool.query(
    `SELECT id, username, full_name, email, mobile_no, school_id FROM admins
     WHERE is_active = 1 AND LOWER(TRIM(email)) = ?`, [email]);
  const [instructors] = await dbPool.query(
    `SELECT id, instructor_name, employee_no, role, email, mobile_no, branch, branch2,
            drivers_license, address, school_id
     FROM instructors WHERE is_active = 1 AND LOWER(TRIM(email)) = ?`, [email]);
  const [bookings] = await dbPool.query(
    `SELECT id, customer_name, mobile_no, email, school_id, branch, attendance_status, created_at
     FROM bookings WHERE LOWER(TRIM(email)) = ? ORDER BY created_at DESC`, [email]);

  const staffCount = admins.length + instructors.length;
  const placeholder = isPlaceholderEmail(email);

  if (staffCount > 0) {
    if (placeholder) return { kind: "blocked", reason: "placeholder" };
    if (staffCount > 1) return { kind: "blocked", reason: "shared_staff" };
    // A staff email that's also on other people's bookings is a shared
    // address, not this person's own.
    const staffMobile = digits((admins[0] || instructors[0]).mobile_no);
    const others = bookings.filter(b => bookingPersonKey(b) !== staffMobile);
    if (others.length) return { kind: "blocked", reason: "shared_booking" };

    if (admins.length) return { kind: "admin", admin: admins[0] };
    const ins = instructors[0];
    const role = String(ins.role ?? "").trim().toLowerCase();
    if (role === "manager") return { kind: "manager", instructor: ins };
    if (role === "instructor") return { kind: "instructor", instructor: ins };
    return { kind: "blocked", reason: "no_app_role" };
  }

  if (!bookings.length || placeholder) return { kind: "customer" };
  const people = new Set(bookings.map(bookingPersonKey));
  if (people.size > 1) return { kind: "customer", sharedBookingEmail: true };
  return { kind: "student", bookings, schoolId: bookings[0].school_id || 1 };
}

export const BLOCKED_MESSAGES = {
  placeholder: "This staff email isn't a real address. Ask your admin to save your own email first.",
  shared_staff: "More than one staff account uses this email. Ask your admin to give each person their own email.",
  shared_booking: "This staff email is also on other people's bookings. Ask your admin to save your own email.",
  no_app_role: "Your staff role doesn't have app access. Ask your admin.",
};

/**
 * Why a saved email can't be used to log in, or null when it's fine.
 * `users` is how many active people (staff, or distinct booking owners) share it.
 */
export function emailProblem(email, users = 1) {
  const e = normalizeEmail(email);
  if (!e) return "missing";
  if (!isValidEmail(e)) return "invalid";
  if (isPlaceholderEmail(e)) return "placeholder";
  if (users > 1) return "shared";
  return null;
}

/**
 * Before saving `email` on a staff member: null when it's OK, else an error.
 * `self` = { type: 'admin' | 'instructor', id } of the person being saved
 * (omit `id` for a new person).
 */
export async function staffEmailError(email, self) {
  const e = normalizeEmail(email);
  if (!e) return null;
  if (!isValidEmail(e)) return "Enter a valid email address";
  if (isPlaceholderEmail(e)) return "Enter the person's own real email — staff log in with it";
  const [[a]] = await dbPool.query(
    `SELECT id, COALESCE(NULLIF(full_name, ''), username) AS name FROM admins
     WHERE is_active = 1 AND LOWER(TRIM(email)) = ? AND NOT (? = 'admin' AND id = ?) LIMIT 1`,
    [e, self.type, self.id ?? 0]);
  if (a) return `This email is already used by admin ${a.name}`;
  const [[i]] = await dbPool.query(
    `SELECT id, instructor_name AS name FROM instructors
     WHERE is_active = 1 AND LOWER(TRIM(email)) = ? AND NOT (? = 'instructor' AND id = ?) LIMIT 1`,
    [e, self.type, self.id ?? 0]);
  if (i) return `This email is already used by ${i.name}`;
  return null;
}
