// Pure rules for staff attendance alarms (no DB / server imports, so they
// can be unit-tested on their own). Used by routes/staffAttendanceRoutes.js.
export const ALARM_GRACE_MINUTES = 10;
// Agenda: "If instructor does not clock in before 7.15 am" — used for
// instructors/managers whose duty times haven't been filled in yet.
export const DEFAULT_CLOCK_IN_DEADLINE = "07:15";

export const toMin = t => {
  if (!t) return null;
  const [h, m] = String(t).slice(0, 5).split(":").map(Number);
  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
};
export const fromMin = m => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
export const hhmm = t => (t ? String(t).slice(0, 5) : null);
export const isYmd = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));

// The shifts we expect a person to clock in for. Each shift has a window of
// clock-in times that count for it, so a morning clock-in doesn't satisfy the
// evening shift of a two-shift person.
export function expectedShifts(p) {
  const shifts = [];
  const s1 = toMin(p.shift1_start), e1 = toMin(p.shift1_end);
  const s2 = toMin(p.shift2_start), e2 = toMin(p.shift2_end);
  const twoShifts = p.shift_count === 2 && s2 != null;
  if (s1 != null) {
    const split = twoShifts ? (e1 ?? Math.max(s1 + 60, s2 - 60)) : 24 * 60;
    shifts.push({ n: 1, start: s1, end: e1, inFrom: 0, inTo: split });
  }
  if (twoShifts) {
    const from = e1 ?? Math.max((s1 ?? 0) + 60, s2 - 60);
    shifts.push({ n: 2, start: s2, end: e2, inFrom: from, inTo: 24 * 60 });
  }
  if (!shifts.length && p.person_type === "instructor") {
    // Duty times not set yet — agenda's default: clocked in by 07:15.
    shifts.push({ n: 1, start: toMin(DEFAULT_CLOCK_IN_DEADLINE) - ALARM_GRACE_MINUTES, end: null, inFrom: 0, inTo: 24 * 60, isDefault: true });
  }
  return shifts;
}

// Alarms due right now for one person (today only).
export function alarmsFor(p, clocks, nowMin, date) {
  const out = [];
  for (const sh of expectedShifts(p)) {
    const inShift = clocks.filter(c => {
      const m = toMin(c.in);
      return m != null && m >= sh.inFrom && m < sh.inTo;
    });
    const deadline = sh.start + ALARM_GRACE_MINUTES;
    // Missed clock-in: past start + 10 min, still nobody clocked in for this
    // shift. Stop nagging once the shift is over (or 4h later if no end).
    const giveUp = sh.end ?? sh.start + 240;
    if (nowMin >= deadline && nowMin < giveUp && inShift.length === 0) {
      out.push({
        kind: "missed_clock_in", shift: sh.n, expected: fromMin(sh.start), deadline: fromMin(deadline),
        default_rule: !!sh.isDefault,
        ref_key: `staff-late-in:${p.person_type}:${p.person_id}:${date}:${sh.n}`,
      });
    }
    // Missed clock-out: past end + 10 min and a clock-in for this shift is
    // still open.
    if (sh.end != null && nowMin >= sh.end + ALARM_GRACE_MINUTES && inShift.some(c => !c.out)) {
      out.push({
        kind: "missed_clock_out", shift: sh.n, expected: fromMin(sh.end), deadline: fromMin(sh.end + ALARM_GRACE_MINUTES),
        ref_key: `staff-late-out:${p.person_type}:${p.person_id}:${date}:${sh.n}`,
      });
    }
  }
  return out;
}
