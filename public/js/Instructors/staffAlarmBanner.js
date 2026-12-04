// Emergency-style banner across the admin panel when someone misses a clock
// in (shift start + 10 min) or clock out (shift end + 10 min). Polls
// /api/staff-attendance/alarms every minute and beeps when a new alarm
// appears. "Review" opens Instructors → Attendance for today.
(function () {
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const seen = new Set();
    let started = false;
    let dismissed = new Set();
    try { dismissed = new Set(JSON.parse(sessionStorage.getItem('staffAlarmDismissed') || '[]')); } catch (_) {}

    function fmtTime(t) {
        const [h, m] = String(t).slice(0, 5).split(':').map(Number);
        return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
    }

    function beep() {
        try {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            if (!Ctx) return;
            const ctx = new Ctx();
            [0, 0.35, 0.7].forEach(t => {
                const o = ctx.createOscillator(), g = ctx.createGain();
                o.type = 'square'; o.frequency.value = 880;
                g.gain.setValueAtTime(0.08, ctx.currentTime + t);
                g.gain.setValueAtTime(0, ctx.currentTime + t + 0.2);
                o.connect(g); g.connect(ctx.destination);
                o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.22);
            });
            setTimeout(() => ctx.close(), 1500);
        } catch (_) {}
    }

    function banner() {
        let el = document.getElementById('staffAlarmBanner');
        if (!el) {
            el = document.createElement('div');
            el.id = 'staffAlarmBanner';
            el.className = 'sa-banner';
            el.setAttribute('role', 'alert');
            const host = document.getElementById('tableWrap')?.parentElement || document.body;
            host.insertBefore(el, host.firstChild);
        }
        return el;
    }

    async function refresh() {
        let alarms = [];
        try {
            const r = await window.api('/api/staff-attendance/alarms');
            alarms = r?.success ? r.alarms : [];
        } catch (_) { return; }
        const visible = alarms.filter(a => !dismissed.has(a.ref_key));
        const fresh = visible.filter(a => !seen.has(a.ref_key));
        alarms.forEach(a => seen.add(a.ref_key));
        if (!visible.length) { document.getElementById('staffAlarmBanner')?.remove(); return; }
        if (fresh.length) beep();

        const el = banner();
        el.innerHTML = `
            <div class="sa-banner-text">
                <strong>⏰ Staff attendance — take action (${visible.length})</strong>
                <ul>${visible.map(a => `<li>${esc(a.name)} (${esc(a.role)}${a.branch ? ', ' + esc(a.branch) : ''}) — ${a.kind === 'missed_clock_in'
                    ? (a.default_rule ? `not clocked in by ${fmtTime(a.deadline)}` : `shift ${a.shift} started ${fmtTime(a.expected)}, not clocked in`)
                    : `shift ${a.shift} ended ${fmtTime(a.expected)}, still clocked in`}${a.mobile_no ? ` · <a href="tel:${esc(a.mobile_no)}">${esc(a.mobile_no)}</a>` : ''}</li>`).join('')}</ul>
            </div>
            <div class="sa-banner-actions">
                <button class="btn sa-btn-danger" id="saBannerReview">Review attendance</button>
                <button class="btn sa-btn-ghost" id="saBannerDismiss">Dismiss</button>
            </div>`;
        document.getElementById('saBannerReview').onclick = () => {
            const li = document.querySelector('.sidebar li[data-section="instructors"]');
            if (li) li.click();
            else window.location.href = 'admin.html?tab=instructors';
        };
        document.getElementById('saBannerDismiss').onclick = () => {
            visible.forEach(a => dismissed.add(a.ref_key));
            try { sessionStorage.setItem('staffAlarmDismissed', JSON.stringify([...dismissed])); } catch (_) {}
            el.remove();
        };
    }

    window.refreshStaffAlarms = refresh;
    window.startStaffAlarmBanner = function () {
        if (started) return;
        started = true;
        refresh();
        setInterval(refresh, 60000);
    };
})();
