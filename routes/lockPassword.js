// The owner's "lock" password: unlocks the dashboard, changes a staff
// attendance mark once it's been made, and reveals revenue. Set it with the
// REVENUE_PASSWORD env var; "admin@123" is kept as a fallback because the
// revenue unlock has always accepted it.
export function checkLockPassword(password) {
  if (typeof password !== "string" || !password) return false;
  const envPw = process.env.REVENUE_PASSWORD;
  return (!!envPw && password === envPw) || password === "admin@123";
}
