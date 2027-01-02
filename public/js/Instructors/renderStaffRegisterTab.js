// Instructors → Attendance: the daily present / absent register for every
// instructor, manager and admin. Clock-in data is shown as a hint; an admin or
// manager makes the call. Marking an instructor absent for today cancels
// the classes they have left and informs those customers.
(function () {
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const pad = n => String(n).padStart(2, '0');
    const isoLocal = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

    function fmtTime(t) {
        if (!t) return '';
        const [h, m] = String(t).slice(0, 5).split(':').map(Number);
        return `${h % 12 || 12}:${pad(m)} ${h >= 12 ? 'PM' : 'AM'}`;
    }
    function fmtDay(ymd) {
        const [y, m, d] = ymd.split('-').map(Number);
        const dt = new Date(y, m - 1, d);
        return `${['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][dt.getDay()]}, ${d} ${MONTHS[m - 1]} ${y}`;
    }
    function shiftDate(ymd, days) {
        const [y, m, d] = ymd.split('-').map(Number);
        const dt = new Date(y, m - 1, d + days);
        return isoLocal(dt);
    }
    function dutyText(p) {
        const s1 = p.shift1_start && p.shift1_end ? `${fmtTime(p.shift1_start)}–${fmtTime(p.shift1_end)}` : null;
        const s2 = p.shift_count === 2 && p.shift2_start && p.shift2_end ? `${fmtTime(p.shift2_start)}–${fmtTime(p.shift2_end)}` : null;
        if (!s1) return '<span class="sa-muted">Not set</span>';
        return `${p.shift_count === 2 ? '2 shifts' : '1 shift'}<br><span class="sa-muted">${s1}${s2 ? `<br>${s2}` : ''}</span>`;
    }
    function clockText(p) {
        if (!p.clocks.length) return '<span class="sa-chip sa-chip--none">No clock-in</span>';
        return p.clocks.map(c => `<span class="sa-chip">${fmtTime(c.in)} → ${c.out ? fmtTime(c.out) : '<em>still in</em>'}</span>`).join(' ');
    }

    async function api(url, method = 'GET', body) {
        const opts = { method };
        if (body) { opts.headers = { 'Content-Type': 'application/json' }; opts.body = JSON.stringify(body); }
        return window.api(url, opts);
    }

    // Absent → shows the classes that will be cancelled. Resolves to true to go
    // ahead, false to go back.
    async function confirmAbsent(person, date) {
        if (!window.Modal.el) window.Modal.init();
        window.Modal.setContent(`<div class="sa-dialog"><h2>Mark ${esc(person.name)} absent</h2><p class="sa-muted">Checking today's lessons…</p></div>`);
        window.Modal.show();
        const r = await api(`/api/staff-attendance/absence-impact/${person.person_id}`).catch(() => null);
        if (!r?.success) {
            window.Modal.hide();
            alert(r?.error || "Could not load today's classes. Please try again.");
            return false;
        }
        const customers = r.customers || [];
        return new Promise(resolve => {
            const list = customers.length
                ? `<ul class="sa-cust-list">${customers.map(c => `<li><strong>${esc(c.name || 'Student #' + c.booking_id)}</strong> — ${c.times.map(fmtTime).join(', ')}</li>`).join('')}</ul>`
                : '<p class="sa-muted">No classes left today with this instructor.</p>';
            const classCount = customers.reduce((n, c) => n + c.times.length, 0);
            window.Modal.setContent(`
                <div class="sa-dialog">
                    <h2>Mark ${esc(person.name)} absent — ${fmtDay(date)}</h2>
                    ${customers.length ? `
                    <p><strong>${classCount} class${classCount === 1 ? '' : 'es'} left today will be cancelled.</strong></p>
                    <p class="sa-muted">${customers.length} customer${customers.length === 1 ? '' : 's'} will be told by app notification, email and WhatsApp (if set up), and the day is added back to their course.
                       If another instructor is taking a class, go back and add it at the same time with that instructor in the Schedule first.</p>` : ''}
                    ${list}
                    <div class="sa-dialog-actions">
                        <button class="btn sa-btn-danger" id="saAbsentYes">${customers.length ? `Mark absent &amp; cancel ${classCount} class${classCount === 1 ? '' : 'es'}` : 'Mark absent'}</button>
                        <button class="btn sa-btn-ghost" id="saAbsentNo">Go back</button>
                    </div>
                </div>`);
            const done = v => { window.Modal.hide(); resolve(v); };
            document.getElementById('saAbsentYes').onclick = () => done(true);
            document.getElementById('saAbsentNo').onclick = () => done(false);
        });
    }

    // Shown before an absent mark is taken back.
    const undoNote = p => p.status === 'absent' && p.person_type === 'instructor'
        ? ' Classes cancelled by this absence that have not started yet will be put back, and the customers told.' : '';

    // What marking / un-marking did to the classes, with who was really reached.
    function reportClasses(res) {
        const classes = n => `${n} class${n === 1 ? '' : 'es'}`;
        const n = res.informed || {};
        const reach = `Customers reached: ${n.reached || 0} of ${n.students || 0}\n` +
            `App notification: ${n.pushed || 0} · email: ${n.emailed || 0} · WhatsApp: ${n.whatsapp || 0}` +
            (n.reached < n.students ? '\n\nPlease call the customers who were not reached.' : '');
        if (res.cancelled) alert(`${classes(res.cancelled)} cancelled.\n${reach}`);
        if (res.restored) alert(`${classes(res.restored)} put back.\n${reach}`);
        if (res.kept) alert(`${classes(res.kept)} stayed cancelled: the time has passed, or the slot was used for another class.`);
    }

    // Lock: a marked day can only be changed with the admin password.
    // Resolves to the typed password, or null if cancelled.
    function askLockPassword(title, message) {
        if (!window.Modal.el) window.Modal.init();
        return new Promise(resolve => {
            window.Modal.setContent(`
                <form class="sa-dialog" id="saPwForm" autocomplete="off">
                    <h2>🔒 ${esc(title)}</h2>
                    <p class="sa-muted">${esc(message)}</p>
                    <input type="password" id="saPwInput" placeholder="Admin password" aria-label="Admin password" required
                        style="width:100%;box-sizing:border-box;padding:9px 12px;border:1px solid #d1d5db;border-radius:6px;font-size:14px;margin:6px 0 12px">
                    <div class="sa-dialog-actions">
                        <button type="submit" class="btn primary">Unlock &amp; change</button>
                        <button type="button" class="btn sa-btn-ghost" id="saPwCancel">Cancel</button>
                    </div>
                </form>`);
            window.Modal.show();
            const input = document.getElementById('saPwInput');
            input.focus();
            const done = v => { window.Modal.hide(); resolve(v); };
            document.getElementById('saPwForm').onsubmit = e => { e.preventDefault(); done(input.value || null); };
            document.getElementById('saPwCancel').onclick = () => done(null);
        });
    }

    // Duty times + salary editor (also opened from Employees → Duty & Salary).
    window.openStaffDutyModal = async function (personType, personId, name, onSaved) {
        if (!window.Modal.el) window.Modal.init();
        const r = await api(`/api/staff-attendance/duty/${personType}/${personId}`);
        if (!r?.success) return alert(r?.error || 'Could not load duty details');
        const p = r.person;
        if (!r.can_edit) return alert('Only an admin can change duty times and salary.');
        window.Modal.setContent(`
            <h2>Duty &amp; Salary — ${esc(name || p.name)}</h2>
            <div class="modal-content-form sa-duty-form">
                <label>Shifts</label>
                <select id="saShiftCount">
                    <option value="1" ${p.shift_count === 1 ? 'selected' : ''}>1 shift — full day (1 clock in, 1 clock out)</option>
                    <option value="2" ${p.shift_count === 2 ? 'selected' : ''}>2 shifts — morning + evening (2 clock ins, 2 clock outs)</option>
                </select>
                <label>Shift 1 — start / end</label>
                <div class="sa-time-pair"><input type="time" id="saS1" value="${p.shift1_start || ''}"><input type="time" id="saE1" value="${p.shift1_end || ''}"></div>
                <div id="saShift2Wrap" style="${p.shift_count === 2 ? '' : 'display:none'}">
                    <label>Shift 2 — start / end</label>
                    <div class="sa-time-pair"><input type="time" id="saS2" value="${p.shift2_start || ''}"><input type="time" id="saE2" value="${p.shift2_end || ''}"></div>
                </div>
                <p class="sa-muted">Admins and branch managers are alerted if a shift starts (or ends) and 10 minutes pass without a clock in (or clock out).</p>
                <label>Monthly salary (₹)</label>
                <input type="number" id="saSalary" min="0" step="1" value="${p.salary ?? ''}">
                <button id="saDutySave" class="btn primary">Save</button>
            </div>`);
        window.Modal.show();
        const sc = document.getElementById('saShiftCount');
        sc.onchange = () => { document.getElementById('saShift2Wrap').style.display = sc.value === '2' ? '' : 'none'; };
        document.getElementById('saDutySave').onclick = async () => {
            const body = {
                shift_count: Number(sc.value),
                shift1_start: document.getElementById('saS1').value,
                shift1_end: document.getElementById('saE1').value,
                shift2_start: document.getElementById('saS2').value,
                shift2_end: document.getElementById('saE2').value,
                salary: document.getElementById('saSalary').value,
            };
            const res = await api(`/api/staff-attendance/duty/${personType}/${personId}`, 'PUT', body);
            if (!res?.success) return alert(res?.error || 'Could not save');
            window.Modal.hide();
            if (typeof onSaved === 'function') onSaved();
        };
    };

    window.renderStaffRegisterTab = async function (container, opts = {}) {
        let view = 'day';
        let date = opts.date || null;
        let month = null;

        async function renderDay() {
            container.innerHTML = '<div class="loading-overlay">Loading…</div>';
            const r = await api(`/api/staff-attendance/day${date ? `?date=${date}` : ''}`);
            if (!r?.success) { container.innerHTML = `<div class="error">${esc(r?.error || 'Failed to load attendance')}</div>`; return; }
            date = r.date;
            const isToday = r.date === r.today;
            const staff = r.staff;
            const present = staff.filter(p => p.status === 'present').length;
            const absent = staff.filter(p => p.status === 'absent').length;
            const unmarked = staff.length - present - absent;
            const alarmed = staff.filter(p => p.alarms.length);

            container.innerHTML = `
                <div class="sa-wrap">
                    <div class="sa-toolbar">
                        <div class="sa-viewtabs">
                            <button class="sa-viewtab sa-viewtab--on" data-view="day">Daily register</button>
                            <button class="sa-viewtab" data-view="month">Monthly summary</button>
                        </div>
                        <div class="sa-datenav">
                            <button class="btn sa-btn-ghost" id="saPrev" aria-label="Previous day">‹</button>
                            <input type="date" id="saDate" value="${r.date}" max="${r.today}">
                            <button class="btn sa-btn-ghost" id="saNext" aria-label="Next day" ${isToday ? 'disabled' : ''}>›</button>
                            ${isToday ? '' : '<button class="btn sa-btn-ghost" id="saToday">Today</button>'}
                        </div>
                    </div>
                    <div class="sa-summary">
                        <div class="sa-stat"><span class="sa-stat-num">${staff.length}</span><span class="sa-stat-lbl">Staff</span></div>
                        <div class="sa-stat sa-stat--ok"><span class="sa-stat-num">${present}</span><span class="sa-stat-lbl">Present</span></div>
                        <div class="sa-stat sa-stat--bad"><span class="sa-stat-num">${absent}</span><span class="sa-stat-lbl">Absent</span></div>
                        <div class="sa-stat sa-stat--warn"><span class="sa-stat-num">${unmarked}</span><span class="sa-stat-lbl">Not marked</span></div>
                    </div>
                    ${alarmed.length ? `<div class="sa-alarm-box" role="alert">
                        <strong>⏰ Take action:</strong>
                        ${alarmed.map(p => p.alarms.map(a => `<div>${esc(p.name)} (${p.role}) — ${a.kind === 'missed_clock_in'
                            ? (a.default_rule ? `not clocked in by ${fmtTime(a.deadline)}` : `shift ${a.shift} started ${fmtTime(a.expected)}, not clocked in`)
                            : `shift ${a.shift} ended ${fmtTime(a.expected)}, still clocked in`}${p.mobile_no ? ` · <a href="tel:${esc(p.mobile_no)}">Call ${esc(p.mobile_no)}</a>` : ''}</div>`).join('')).join('')}
                    </div>` : ''}
                    <p class="sa-muted sa-date-heading">${fmtDay(r.date)}${r.can_mark ? '' : ' · view only'}</p>
                    <div class="sa-table-scroll">
                    <table class="bookings-table sa-table">
                        <thead><tr>
                            <th>Name</th><th>Role</th><th>Phone</th><th>Duty</th><th>Clock in / out</th><th>Attendance</th>${r.can_edit_duty ? '<th></th>' : ''}
                        </tr></thead>
                        <tbody>
                            ${staff.map((p, idx) => `
                                <tr class="${p.alarms.length ? 'sa-row-alarm' : ''}">
                                    <td><strong>${esc(p.name)}</strong>${p.branch ? `<br><span class="sa-muted">${esc(p.branch)}${p.branch2 ? ' / ' + esc(p.branch2) : ''}</span>` : ''}</td>
                                    <td><span class="role-badge role-${p.role.toLowerCase()}">${p.role}</span></td>
                                    <td>${p.mobile_no ? `<a href="tel:${esc(p.mobile_no)}">${esc(p.mobile_no)}</a>` : '-'}</td>
                                    <td>${dutyText(p)}</td>
                                    <td>${clockText(p)}${p.on_leave ? ` <span class="sa-chip sa-chip--leave">Approved leave (${esc(p.on_leave)})</span>` : ''}</td>
                                    <td>
                                        <div class="sa-mark" role="group" aria-label="Attendance for ${esc(p.name)}">
                                            <button class="sa-mark-btn sa-mark-btn--present ${p.status === 'present' ? 'is-on' : ''}" data-idx="${idx}" data-status="present" ${r.can_mark ? '' : 'disabled'}>Present</button>
                                            <button class="sa-mark-btn sa-mark-btn--absent ${p.status === 'absent' ? 'is-on' : ''}" data-idx="${idx}" data-status="absent" ${r.can_mark ? '' : 'disabled'}>Absent</button>
                                        </div>
                                        ${p.status
                                            ? `<div class="sa-muted sa-mark-meta">🔒 Marked ${p.marked_at || ''}${p.customers_notified_at ? ` · ${p.customers_notified} customer${p.customers_notified === 1 ? '' : 's'} informed` : ''}${r.can_mark ? ` · <a href="#" class="sa-clear" data-idx="${idx}">clear</a>` : ''}</div>`
                                            : `<div class="sa-muted sa-mark-meta">Not marked · clock data suggests <strong>${p.suggestion}</strong></div>`}
                                    </td>
                                    ${r.can_edit_duty ? `<td><button class="btn sa-duty-btn" data-idx="${idx}">Duty &amp; Salary</button></td>` : ''}
                                </tr>`).join('')}
                        </tbody>
                    </table>
                    </div>
                </div>`;

            wireCommon();
            document.getElementById('saDate').onchange = e => { date = e.target.value; renderDay(); };
            document.getElementById('saPrev').onclick = () => { date = shiftDate(date, -1); renderDay(); };
            document.getElementById('saNext').onclick = () => { if (!isToday) { date = shiftDate(date, 1); renderDay(); } };
            document.getElementById('saToday')?.addEventListener('click', () => { date = r.today; renderDay(); });

            container.querySelectorAll('.sa-mark-btn').forEach(btn => {
                btn.addEventListener('click', async () => {
                    const p = staff[Number(btn.dataset.idx)];
                    const status = btn.dataset.status;
                    if (p.status === status) return;
                    let password;
                    if (p.status) {
                        password = await askLockPassword(`Change ${p.name}'s attendance`,
                            `Already marked ${p.status} for ${fmtDay(r.date)}. Enter the admin password to change it to ${status}.${undoNote(p)}`);
                        if (!password) return;
                    }
                    if (status === 'absent' && p.person_type === 'instructor' && isToday
                        && !(await confirmAbsent(p, r.date))) return;
                    btn.disabled = true;
                    const res = await api('/api/staff-attendance/mark', 'POST', {
                        person_type: p.person_type, person_id: p.person_id, date: r.date, status, password,
                    });
                    if (!res?.success) { btn.disabled = false; return alert(res?.error || 'Could not save'); }
                    reportClasses(res);
                    window.refreshStaffAlarms?.();
                    renderDay();
                });
            });
            container.querySelectorAll('.sa-clear').forEach(a => {
                a.addEventListener('click', async e => {
                    e.preventDefault();
                    const p = staff[Number(a.dataset.idx)];
                    const password = await askLockPassword(`Clear ${p.name}'s attendance`,
                        `Clear the ${p.status} mark for ${fmtDay(r.date)}? Enter the admin password to continue.${undoNote(p)}`);
                    if (!password) return;
                    const res = await api('/api/staff-attendance/mark', 'DELETE', { person_type: p.person_type, person_id: p.person_id, date: r.date, password });
                    if (!res?.success) return alert(res?.error || 'Could not clear');
                    reportClasses(res);
                    renderDay();
                });
            });
            container.querySelectorAll('.sa-duty-btn').forEach(btn => {
                btn.addEventListener('click', () => {
                    const p = staff[Number(btn.dataset.idx)];
                    window.openStaffDutyModal(p.person_type, p.person_id, p.name, renderDay);
                });
            });
        }

        async function renderMonth() {
            container.innerHTML = '<div class="loading-overlay">Loading…</div>';
            const r = await api(`/api/staff-attendance/summary${month ? `?month=${month}` : ''}`);
            if (!r?.success) { container.innerHTML = `<div class="error">${esc(r?.error || 'Failed to load summary')}</div>`; return; }
            month = r.month;
            const hasSalary = r.staff.some(p => p.salary !== undefined);
            const [y, m] = month.split('-').map(Number);
            container.innerHTML = `
                <div class="sa-wrap">
                    <div class="sa-toolbar">
                        <div class="sa-viewtabs">
                            <button class="sa-viewtab" data-view="day">Daily register</button>
                            <button class="sa-viewtab sa-viewtab--on" data-view="month">Monthly summary</button>
                        </div>
                        <div class="sa-datenav"><input type="month" id="saMonth" value="${month}"></div>
                    </div>
                    <p class="sa-muted sa-date-heading">${MONTHS[m - 1]} ${y} · ${r.working_days} working day${r.working_days === 1 ? '' : 's'} so far (Mon–Sat)</p>
                    <div class="sa-table-scroll">
                    <table class="bookings-table sa-table">
                        <thead><tr><th>Name</th><th>Role</th><th>Phone</th><th>Shifts</th><th>Present</th><th>Absent</th><th>Not marked</th>${hasSalary ? '<th>Monthly salary</th>' : ''}</tr></thead>
                        <tbody>
                            ${r.staff.map(p => `
                                <tr>
                                    <td><strong>${esc(p.name)}</strong></td>
                                    <td><span class="role-badge role-${p.role.toLowerCase()}">${p.role}</span></td>
                                    <td>${p.mobile_no ? esc(p.mobile_no) : '-'}</td>
                                    <td>${p.shift_count}</td>
                                    <td class="sa-num sa-num--ok">${p.present}</td>
                                    <td class="sa-num sa-num--bad">${p.absent}</td>
                                    <td class="sa-num ${p.unmarked ? 'sa-num--warn' : ''}">${p.unmarked}</td>
                                    ${hasSalary ? `<td>${p.salary == null ? '<span class="sa-muted">Not set</span>' : '₹' + Number(p.salary).toLocaleString('en-IN')}</td>` : ''}
                                </tr>`).join('')}
                        </tbody>
                    </table>
                    </div>
                </div>`;
            wireCommon();
            document.getElementById('saMonth').onchange = e => { month = e.target.value; renderMonth(); };
        }

        function wireCommon() {
            container.querySelectorAll('.sa-viewtab').forEach(b => {
                b.addEventListener('click', () => {
                    view = b.dataset.view;
                    view === 'day' ? renderDay() : renderMonth();
                });
            });
        }

        await renderDay();
    };
})();
