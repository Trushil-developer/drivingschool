// Pure rules for the "you've stopped coming" reminder (no DB / server imports,
// so they can be unit-tested on their own). Used by routes/absenceReminder.js.
// All dates are 'YYYY-MM-DD' strings, which also compare correctly as text.

// The reminder goes out on this many class days in a row without a lesson.
export const ABSENT_CLASS_DAYS = 4;
// What students are told. (computeAttendanceStatus in server.js expires a
// booking slightly later, at 30 days, as a silent grace period.)
export const COURSE_VALIDITY_DAYS = 28;

const DAY_MS = 24 * 60 * 60 * 1000;
const toUtc = s => Date.parse(`${s}T00:00:00Z`);
const fromUtc = ms => new Date(ms).toISOString().slice(0, 10);
export const addDays = (s, n) => fromUtc(toUtc(s) + n * DAY_MS);

// Days after `since` up to and including `today`, skipping Sundays (closed) and
// `excused` days: ones where the school cancelled the class itself.
export function classDaysSince(since, today, excused = []) {
  let count = 0;
  for (let t = toUtc(since) + DAY_MS; t <= toUtc(today); t += DAY_MS) {
    if (new Date(t).getUTCDay() !== 0 && !excused.includes(fromUtc(t))) count++;
  }
  return count;
}

// The day the current absence is counted from: the last lesson attended, or
// later if the course started, resumed from hold, or was approved after that.
export function absentSince({ starting_from, last_present, resume_from, approved_on }) {
  return [addDays(starting_from, -1), last_present, resume_from, approved_on]
    .filter(Boolean)
    .reduce((a, b) => (b > a ? b : a));
}

// Due on the 4th class day. The 5th is a second chance in case the server was
// down or the email failed; anything older is left alone, so switching this on
// doesn't message everyone who stopped coming weeks ago.
export function isReminderDue(booking, today) {
  if (!booking.starting_from || booking.starting_from > today) return false;
  const lastValidDay = addDays(booking.starting_from, COURSE_VALIDITY_DAYS + (Number(booking.extended_days) || 0) + (Number(booking.school_cancelled_days) || 0));
  if (today > lastValidDay) return false;
  const days = classDaysSince(absentSince(booking), today, booking.cancelled_days);
  return days === ABSENT_CLASS_DAYS || days === ABSENT_CLASS_DAYS + 1;
}
