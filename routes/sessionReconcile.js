// Pure matching between driver-app trips and recorded lessons, so Trip Logs
// and the Dashboard attendance card count the same set of lessons.
//
// A "lesson" is one recorded slot: an attendance row (a regular allotted time)
// or an ad-hoc schedule_slots row marked present. A booking can legitimately
// have several lessons a day (allotted_time2..4, extra ad-hoc slots), and one
// long trip can cover two back-to-back slots, so trips and lessons are not 1:1.
//
// Kept free of DB access so it can be unit-tested directly.

const toMins = hhmm => {
    const [h, m] = String(hhmm || '').slice(0, 5).split(':').map(Number);
    return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
};

/**
 * @param {object} p
 * @param {Array<{id, booking_id, date, time, present, marked_by_type}>} p.attendance
 *        every attendance row in range (date 'YYYY-MM-DD', time 'HH:MM' or '')
 * @param {Array<{id, booking_id, date, start_mins, end_mins, schedule_slot_id}>} p.trips
 *        every driver_trips row in range
 * @param {Array<{id, booking_id, date}>} p.adhocPresent  schedule_slots rows with present=1
 * @param {number} [p.graceMin=30]  how far a trip may start from its slot time
 * @returns {{ lessonsByTrip: Map<any, number>, unmatchedAttendance: Array, unmatchedAdhoc: Array }}
 *   lessonsByTrip       — how many recorded lessons each trip accounts for (0 = none yet, e.g. awaiting approval)
 *   unmatchedAttendance — attendance rows with no trip behind them (marked from the Schedule etc.),
 *                         excluding instructor-marked absences, which Trip Logs already lists on their own
 *   unmatchedAdhoc      — ad-hoc lessons marked present with no trip behind them
 */
export function reconcileSessions({ attendance, trips, adhocPresent, graceMin = 30 }) {
    const lessonsByTrip = new Map(trips.map(t => [t.id, 0]));

    // Instructor-marked absences are their own Trip Logs rows already.
    const candidates = attendance.filter(a => !(Number(a.present) === 0 && a.marked_by_type === 'instructor'));
    const byDay = new Map();
    candidates.forEach(a => {
        const k = `${a.booking_id}|${a.date}`;
        if (!byDay.has(k)) byDay.set(k, []);
        byDay.get(k).push({ row: a, mins: toMins(a.time), taken: false });
    });

    const regularTrips = trips
        .filter(t => !t.schedule_slot_id)
        .sort((x, y) => (x.start_mins ?? 0) - (y.start_mins ?? 0));

    regularTrips.forEach(t => {
        const slots = byDay.get(`${t.booking_id}|${t.date}`);
        if (!slots) return;
        const free = slots.filter(s => !s.taken);
        if (!free.length) return;

        // Legacy day-level row (no time) — any trip that day accounts for it.
        const legacy = free.find(s => s.mins === null);
        if (legacy) { legacy.taken = true; lessonsByTrip.set(t.id, lessonsByTrip.get(t.id) + 1); return; }

        // Primary: the slot closest to when the trip started (same rule the
        // approve endpoint uses to decide which slot to mark present).
        let best = null;
        free.forEach(s => {
            const d = Math.abs(s.mins - t.start_mins);
            if (d <= graceMin && (!best || d < Math.abs(best.mins - t.start_mins))) best = s;
        });
        if (!best) return;
        best.taken = true;
        let n = 1;

        // Secondary: a long trip that ran through the next slot too
        // (e.g. 16:35–17:30 covering both 16:30 and 17:00).
        if (t.end_mins != null) {
            free.forEach(s => {
                if (!s.taken && s.mins > t.start_mins + 15 && s.mins <= t.end_mins - 5) { s.taken = true; n++; }
            });
        }
        lessonsByTrip.set(t.id, lessonsByTrip.get(t.id) + n);
    });

    const unmatchedAttendance = [];
    byDay.forEach(slots => slots.forEach(s => { if (!s.taken) unmatchedAttendance.push(s.row); }));

    // Ad-hoc lessons link to their trip directly via schedule_slot_id.
    const tripBySlot = new Map();
    trips.forEach(t => { if (t.schedule_slot_id && !tripBySlot.has(t.schedule_slot_id)) tripBySlot.set(t.schedule_slot_id, t.id); });
    const unmatchedAdhoc = [];
    adhocPresent.forEach(ss => {
        const tripId = tripBySlot.get(ss.id);
        if (tripId != null) lessonsByTrip.set(tripId, lessonsByTrip.get(tripId) + 1);
        else unmatchedAdhoc.push(ss);
    });

    return { lessonsByTrip, unmatchedAttendance, unmatchedAdhoc };
}
