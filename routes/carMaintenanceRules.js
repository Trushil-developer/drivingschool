// Pure rules for "the school cancels classes in a time window" — a car goes into
// maintenance or an instructor is absent (no DB / server imports, so they can be
// tested on their own). Used by routes/classCancellation.js.
//
// Dates are 'YYYY-MM-DD' and moments are 'YYYY-MM-DD HH:MM' (IST wall-clock),
// which compare correctly as plain text — no timezone maths needed.

// Why the school cancelled a class. The key is attendance.change_source for a
// regular class; the value is schedule_slots_deletions.deleted_by_name for an
// ad-hoc one. Both are looked up later, so keep them constant.
export const SCHOOL_CANCEL_REASONS = {
  car_maintenance: 'Car maintenance',
  instructor_absent: 'Instructor absent',
};
export const SCHOOL_CANCEL_SOURCES = Object.keys(SCHOOL_CANCEL_REASONS);
export const SCHOOL_CANCEL_DELETED_BY = Object.values(SCHOOL_CANCEL_REASONS);

const DAY_MS = 24 * 60 * 60 * 1000;
const toUtc = s => Date.parse(`${s}T00:00:00Z`);
const fromUtc = ms => new Date(ms).toISOString().slice(0, 10);
export const addDays = (s, n) => fromUtc(toUtc(s) + n * DAY_MS);
const isSunday = s => new Date(toUtc(s)).getUTCDay() === 0; // school is closed

export const hhmm = t => String(t || '').slice(0, 5);
const toMins = t => { const [h, m] = hhmm(t).split(':').map(Number); return h * 60 + m; };
const pad = n => String(n).padStart(2, '0');

// 'YYYY-MM-DD HH:MM' for a date plus minutes-from-midnight (may roll over).
function moment(date, mins) {
  const d = addDays(date, Math.floor(mins / 1440));
  const m = ((mins % 1440) + 1440) % 1440;
  return `${d} ${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
}

// Accepts 'YYYY-MM-DDTHH:MM' (datetime-local) or 'YYYY-MM-DD HH:MM[:SS]'.
// Returns 'YYYY-MM-DD HH:MM', or null if it isn't a real date and time.
export function parseMoment(raw) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(String(raw || '').trim());
  if (!m) return null;
  const [, y, mo, d, h, mi] = m;
  if (+h > 23 || +mi > 59) return null;
  const date = `${y}-${mo}-${d}`;
  if (Number.isNaN(toUtc(date)) || fromUtc(toUtc(date)) !== date) return null;
  return `${date} ${h}:${mi}`;
}

// A class overlaps the window if it starts before the window ends and ends
// after it starts — so a 30-minute class at 11:45 is caught by a window that
// starts at 12:00.
export function slotOverlaps(date, time, durationMin, from, until) {
  const start = toMins(time);
  return moment(date, start) < until && moment(date, start + (Number(durationMin) || 30)) > from;
}

// The days a booking's regular slots run on. Same window as
// getTodaysActiveSlotOccurrences / getOccupiedTimesForDay in server.js: 30
// days from the start plus the days the school cancelled, or — once past the halfway mark — the sessions still
// left plus 3 days from today.
export function bookingWindow(b, today) {
  const total = Number(b.training_days) || 15;
  const remaining = total - (Number(b.present_days) || 0);
  const end = remaining < total / 2 ? addDays(today, remaining + 3) : addDays(b.starting_from, 29 + (Number(b.school_cancelled_days) || 0));
  return { start: b.starting_from, end, remaining };
}

// Every regular (allotted_time*) class of these bookings that overlaps
// [from, until). Sundays are skipped. Attendance, trips and ad-hoc moves are
// filtered out by the caller, which has the DB rows.
export function regularOccurrences(bookings, { from, until, today }) {
  const out = [];
  const firstDay = from.slice(0, 10);
  const lastDay = until.slice(0, 10);
  for (const b of bookings) {
    if (!b.starting_from) continue;
    const { start, end, remaining } = bookingWindow(b, today);
    if (remaining <= 0) continue;
    const times = [...new Set(
      [b.allotted_time, b.allotted_time2, b.allotted_time3, b.allotted_time4].filter(Boolean).map(hhmm)
    )];
    if (!times.length) continue;
    const dayFrom = start > firstDay ? start : firstDay;
    const dayTo = end < lastDay ? end : lastDay;
    for (let d = dayFrom; d <= dayTo; d = addDays(d, 1)) {
      if (isSunday(d)) continue;
      for (const t of times) {
        if (slotOverlaps(d, t, b.duration_minutes, from, until)) out.push({ bookingId: b.id, date: d, time: t });
      }
    }
  }
  return out;
}

// True if a trip started within an hour either side of the class — the class
// is happening (or happened), so it must not be cancelled.
export function hasTripNear(trips, bookingId, date, time) {
  const slot = toMins(time);
  return trips.some(t => t.booking_id === bookingId && t.date === date && Math.abs(toMins(t.time) - slot) <= 60);
}

// '2027-01-02' → '02/01/2027'; '14:30' → '2:30 PM'
export const fmtDate = d => d.split('-').reverse().join('/');
export function fmtTime(t) {
  const [h, m] = hhmm(t).split(':').map(Number);
  return `${h % 12 || 12}:${pad(m)} ${h < 12 ? 'AM' : 'PM'}`;
}
