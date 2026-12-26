// The owner's "lock" password: unlocks the dashboard, changes a staff
// attendance mark once it's been made, and reveals revenue. It lives only in
// the server's .env as ADMIN_LOCK_PASSWORD (this repo is public, so it must
// never be written here). If it isn't set, nothing unlocks.
export function checkLockPassword(password) {
  const expected = process.env.ADMIN_LOCK_PASSWORD;
  if (!expected || typeof password !== "string" || !password) return false;
  return password === expected;
}
