// Date rules for "My Vehicle" reminders (routes/vehicleReminders.js). Dates are
// 'YYYY-MM-DD' strings throughout, so no time zone can shift them.

export const REMINDER_TYPES = ["insurance", "puc", "service", "licence", "emi", "custom"];
export const REPEAT_MONTHS = [0, 1, 6, 12]; // 0 = doesn't repeat
export const VEHICLE_KINDS = ["car", "bike"];

const pad = n => String(n).padStart(2, "0");

export function isValidDate(s) {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}

export const dayOf = ymd => Number(ymd.slice(8, 10));

export const daysBetween = (from, to) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);

// `day` is the day of the month first chosen: a reminder for the 31st falls on
// 28 Feb but goes back to 31 Mar.
function addMonths(ymd, months, day) {
  const index = Number(ymd.slice(0, 4)) * 12 + Number(ymd.slice(5, 7)) - 1 + months;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${pad(month)}-${pad(Math.min(day, last))}`;
}

// The next due date once this one is done: at least one period later, and
// always after today (someone may be several periods late).
export function nextDueDate(dueDate, repeatMonths, day, today) {
  let next = dueDate;
  do next = addMonths(next, repeatMonths, day); while (next <= today);
  return next;
}

// Days before the due date a notification goes out. A monthly reminder skips
// the 30-day one: it would arrive as the previous month falls due.
export const noticeDays = repeatMonths => (repeatMonths === 1 ? [7, 1, 0] : [30, 7, 1, 0]);
