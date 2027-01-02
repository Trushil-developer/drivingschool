import {
    downloadCertificate,
    uploadCertificate,
} from "./globals/certificates.js";
import { openSlotPicker } from "./globals/slotPicker.js";

(async () => {
    await window.CommonReady;

    const detailsTable = document.getElementById('detailsTable');
    const editBtn = document.getElementById('editBtn');
    const saveBtn = document.getElementById('saveBtn');
    const backBtn = document.getElementById('backBtn');
    const attendanceBtn = document.getElementById('attendanceBtn');

    const REQUIRED_FIELDS = [
        "branch",
        "training_days",
        "car_name",
        "customer_name",
        "address",
        "pincode",
        "mobile_no",
        "whatsapp_no",
        "sex",
        "birth_date",
        "email",
        "occupation",
        "starting_from",
        "total_fees",
        "advance",
        "instructor_name"
    ];

    const params = new URLSearchParams(window.location.search);
    const id = params.get('id');

    if (!id) {
        detailsTable.innerHTML = `<tr><td colspan="2" class="error">No booking selected.</td></tr>`;
        return;
    }

    function formatDate(dateStr) {
        if (!dateStr) return '';
        return new Date(dateStr).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    }

    function formatDateTime(dateStr) {
        if (!dateStr) return '';
        const d = new Date(dateStr);
        const date = d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
        const time = d.toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });
        return `${date} ${time}`;
    }

    backBtn.addEventListener('click', () => window.location.href = 'admin.html');

    function escapeHtml(str) {
        return String(str ?? '').replace(/[&<>"']/g, c => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[c]));
    }

    let booking = null;
    let provenSessions = 0;
    let viewerRole = '';

    // =========================
    // LOAD BOOKING
    // =========================
    async function loadBooking() {
        try {
            const res = await window.api(`/api/bookings/${id}`);
            if (!res.success) throw new Error(res.error || 'Failed to fetch booking');
            booking = res.booking;
            provenSessions = Number(res.provenSessions) || 0;
            viewerRole = res.viewerRole || '';
            if (!booking) {
                detailsTable.innerHTML = `<tr><td colspan="2" class="error">Booking not found.</td></tr>`;
                return;
            }

            const attRes = await window.api(`/api/attendance/${booking.id}`);
            const existingAttendance = attRes.records || [];

            detailsTable.innerHTML = '';

            // ------------------- Build Booking Rows -------------------
            detailsTable.insertAdjacentHTML("beforeend", `
                <tr>
                    <th>ID</th>
                    <td>${booking.id}</td>
                </tr>
                ${billRowHtml()}
                <tr>
                    <th>Attendance Status</th>
                    <td class="status-${booking.attendance_status.toLowerCase()}" data-key="attendance_status">
                        ${booking.attendance_status}
                    </td>
                </tr>
                <tr>
                    <th>Slots</th>
                    <td>${booking.present_days} / ${booking.training_days}</td>
                </tr>
                ${completionRowHtml()}
                <tr>
                    <th>Hold Status</th>
                    <td data-key="hold_status" class="${booking.hold_status ? 'status-hold' : ''}">
                        ${booking.hold_status ? 'Yes' : 'No'}
                    </td>
                </tr>
                <tr>
                    <th>Hold From</th>
                    <td>${booking.hold_from ? formatDate(booking.hold_from) : '-'}</td>
                </tr>
                <tr>
                    <th>Resume From</th>
                    <td>${booking.resume_from ? formatDate(booking.resume_from) : '-'}</td>
                </tr>
                <tr>
                    <th>Extended Days</th>
                    <td>${booking.extended_days || 0}</td>
                </tr>
                <tr>
                    <th>Days Added (school cancelled)</th>
                    <td>${booking.school_cancelled_days || 0}</td>
                </tr>
                <tr>
                    <th>Created At</th>
                    <td>${booking.created_at ? formatDateTime(booking.created_at) : '-'}</td>
                </tr>
            `);

            // ------------------- Other Booking Fields -------------------
            for (const key in booking) {
                if ([
                    'id',
                    'attendance_status',
                    'present_days',
                    'hold_status',
                    'hold_from',
                    'resume_from',
                    'extended_days',
                    'school_cancelled_days',
                    'created_at',
                    'certificate_url',
                    'manually_completed_at',
                    'manual_completion_reason',
                    'manually_completed_by_id',
                    'manually_completed_by_type',
                    'manually_completed_by_name',
                    'allotted_time',
                    'allotted_time2',
                    'allotted_time3',
                    'allotted_time4',
                    'bill_no',
                    'bill_branch'
                ].includes(key)) continue;

                let value = booking[key];

                if (value === null || value === undefined) value = '';
                if (key.includes('date') || key === 'starting_from') value = formatDate(value);
                if (['cov_lmv','cov_mc','ac_facility','pickup_drop'].includes(key)) {
                    value = Number(value) === 1 ? 'Yes' : 'No';
                }

                const LABEL_OVERRIDES = {
                    licence_fee:   'Licence Fee (₹)',
                    total_fees:    'Total Fees (₹)',
                    advance:       'Advance (₹)',
                };
                let label = LABEL_OVERRIDES[key] || key.replace(/_/g, " ");

                if (key.startsWith('allotted_time')) {
                    const index = key.replace('allotted_time', '') || '1';
                    label = `Session Slot ${index}`;
                }

                detailsTable.insertAdjacentHTML("beforeend", `
                    <tr>
                        <th>${label}</th>
                        <td data-key="${key}">${value}</td>
                    </tr>
                `);
            }

            // ------------------- Session Slots -------------------
            const slotKeys = ['allotted_time', 'allotted_time2', 'allotted_time3', 'allotted_time4'];

            function to12Hour(t) {
                if (!t) return '';
                const [hh, mm] = t.split(':').map(Number);
                const ampm = hh >= 12 ? 'PM' : 'AM';
                const h = hh % 12 || 12;
                return `${h}:${String(mm).padStart(2,'0')} ${ampm}`;
            }

            slotKeys.forEach((slotKey, i) => {
                detailsTable.insertAdjacentHTML("beforeend", `
                    <tr id="slotRow${i}">
                        <th>Session Slot ${i + 1}</th>
                        <td id="slotCell${i}" data-key="${slotKey}"></td>
                    </tr>
                `);
            });
            detailsTable.insertAdjacentHTML("beforeend", `
                <tr id="slotActionRow">
                    <th></th>
                    <td id="slotActionCell"></td>
                </tr>
            `);

            function refreshSlotView() {
                slotKeys.forEach((k, i) => {
                    const val = booking[k];
                    const row = document.getElementById(`slotRow${i}`);
                    const cell = document.getElementById(`slotCell${i}`);
                    if (!row || !cell) return;
                    row.style.display = (i === 0 || val) ? '' : 'none';
                    cell.innerHTML = val
                        ? `<span class="slot-time-badge">${to12Hour(val)}</span>`
                        : '<span style="color:#9ca3af;">—</span>';
                });
                const actionCell = document.getElementById('slotActionCell');
                actionCell.innerHTML = `<button id="editSlotsBtn" class="btn-slot-edit">✏ Edit Slots</button>`;
                document.getElementById('editSlotsBtn').addEventListener('click', () => {
                    openSlotPicker({
                        branch:          booking.branch,
                        car:             booking.car_name,
                        startingFrom:    booking.starting_from,
                        durationMinutes: Number(booking.duration_minutes) || 60,
                        currentSlots:    slotKeys.map(k => booking[k]).filter(Boolean),
                        excludeId:       id,
                        onSave: async (selectedSlots) => {
                            const res = await window.api(`/api/bookings/${id}`, {
                                method: 'PUT',
                                body: JSON.stringify({ selected_slots: selectedSlots })
                            });
                            if (!res.success) throw new Error(res.error || 'Failed to save');
                            slotKeys.forEach((k, i) => { booking[k] = selectedSlots[i] || null; });
                            refreshSlotView();
                        }
                    });
                });
            }

            refreshSlotView();


            attendanceBtn.onclick = () => openAttendanceHistory(booking);
            wireCompletionButtons();
            wireBillEdit();

            // ------------------- Certificate Row -------------------
            detailsTable.insertAdjacentHTML("beforeend", `
                <tr data-cert-row="1">
                    <th>Certificate</th>
                    <td data-key="certificate_url" id="certCell">
                        ${booking.certificate_url
                            ? `<button id="downloadCertBtn" class="btn btn-primary">Download Certificate</button>
                               <button id="replaceCertBtn" class="btn btn-warning">Replace</button>`
                            : `<button id="uploadCertBtn" class="btn btn-success">Upload Certificate</button>`
                        }
                    </td>
                </tr>
            `);

            setTimeout(() => {
                const uploadBtn = document.getElementById("uploadCertBtn");
                const replaceBtn = document.getElementById("replaceCertBtn");
                const downloadBtn = document.getElementById("downloadCertBtn");

                if (uploadBtn) uploadBtn.onclick = () => uploadCertificate(booking.id, loadBooking);
                if (replaceBtn) replaceBtn.onclick = () => uploadCertificate(booking.id, loadBooking);
                if (downloadBtn) downloadBtn.onclick = () => downloadCertificate(booking.id);

            }, 50);

        } catch (err) {
            console.error(err);
            detailsTable.innerHTML = `<tr><td colspan="2" class="error">Failed to load booking details.</td></tr>`;
        }
    }

    // =============================================
    // MANUAL COMPLETION (admin only, reason required)
    // =============================================
    // For a student who finished the course but whose attendance records show
    // fewer sessions than training_days. The server re-checks the admin role.
    function completionRowHtml() {
        if (booking.manually_completed_at) {
            const by = booking.manually_completed_by_name ? ` by ${escapeHtml(booking.manually_completed_by_name)}` : '';
            const undo = viewerRole === 'admin'
                ? `<button id="undoManualCompleteBtn" class="btn btn-warning" style="margin-left:8px;">Undo</button>`
                : '';
            return `
                <tr>
                    <th>Completion</th>
                    <td>
                        Marked completed manually${by} on ${formatDateTime(booking.manually_completed_at)}
                        (attendance shows ${provenSessions} of ${booking.training_days} sessions)${undo}
                        <div style="color:#6b7280;margin-top:4px;">Reason: ${escapeHtml(booking.manual_completion_reason)}</div>
                    </td>
                </tr>`;
        }
        if (viewerRole === 'admin' && booking.attendance_status !== 'Completed') {
            return `
                <tr>
                    <th>Completion</th>
                    <td>
                        Attendance shows ${provenSessions} of ${booking.training_days} sessions.
                        <button id="manualCompleteBtn" class="btn btn-success" style="margin-left:8px;">Mark as Completed</button>
                    </td>
                </tr>`;
        }
        return '';
    }

    // Bill number row. Approved bookings can have their bill book branch /
    // number corrected here with the admin lock password (server re-checks).
    function billRowHtml() {
        const canEdit = ['admin', 'manager'].includes(viewerRole) && booking.attendance_status !== 'Unapproved';
        const value = booking.bill_no != null
            ? `${escapeHtml(booking.bill_no)}${booking.bill_branch ? ` <span style="color:#6b7280">(${escapeHtml(booking.bill_branch)} bill book)</span>` : ''}`
            : (booking.attendance_status === 'Unapproved' ? 'Not approved yet' : '-');
        return `
            <tr>
                <th>Bill No.</th>
                <td id="billCell">
                    <span id="billValue">${value}</span>
                    ${canEdit ? `<button type="button" id="editBillBtn" class="btn" style="margin-left:8px;">🔒 Edit bill no.</button>` : ''}
                    <form id="billEditForm" autocomplete="off" style="display:none;margin-top:8px;gap:8px;flex-wrap:wrap;align-items:center;">
                        <select id="billBranchInput" aria-label="Bill book branch" required><option value="">Select branch</option></select>
                        <input type="number" id="billNoInput" min="1" step="1" placeholder="Bill no." aria-label="Bill number" required style="width:110px">
                        <input type="password" id="billPwInput" placeholder="Admin password" aria-label="Admin password" required style="width:150px">
                        <button type="submit" class="btn btn-success">Save</button>
                        <button type="button" id="billCancelBtn" class="btn">Cancel</button>
                        <div id="billEditErr" role="alert" style="flex-basis:100%;color:#dc2626;font-size:13px;"></div>
                    </form>
                </td>
            </tr>`;
    }

    function wireBillEdit() {
        const btn = document.getElementById('editBillBtn');
        if (!btn) return;
        const form = document.getElementById('billEditForm');
        const branchSel = document.getElementById('billBranchInput');
        const noInput = document.getElementById('billNoInput');
        const pwInput = document.getElementById('billPwInput');
        const err = document.getElementById('billEditErr');
        btn.addEventListener('click', async () => {
            btn.style.display = 'none';
            form.style.display = 'flex';
            err.textContent = '';
            try {
                const r = await window.api('/api/branches');
                branchSel.innerHTML = '<option value="">Select branch</option>' + (r.branches || [])
                    .map(b => `<option value="${escapeHtml(b.branch_name)}">${escapeHtml(b.branch_name)}</option>`).join('');
            } catch (_) {}
            branchSel.value = booking.bill_branch || '';
            noInput.value = booking.bill_no ?? '';
            pwInput.value = '';
            (branchSel.value ? noInput : branchSel).focus();
        });
        document.getElementById('billCancelBtn').addEventListener('click', () => {
            form.style.display = 'none';
            btn.style.display = '';
        });
        form.addEventListener('submit', async e => {
            e.preventDefault();
            err.textContent = '';
            const submit = form.querySelector('button[type="submit"]');
            submit.disabled = true;
            try {
                const r = await window.api(`/api/booking-approvals/${id}/bill`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ bill_branch: branchSel.value, bill_no: noInput.value.trim(), password: pwInput.value }),
                });
                if (!r?.success) throw new Error(r?.error || 'Could not save the bill number');
                await loadBooking();
            } catch (ex) {
                err.textContent = ex.message;
                pwInput.value = '';
                submit.disabled = false;
            }
        });
    }

    function wireCompletionButtons() {
        document.getElementById('manualCompleteBtn')?.addEventListener('click', async () => {
            const reason = prompt(
                `Mark ${booking.customer_name || 'this student'}'s course as Completed?\n\n` +
                `Attendance only shows ${provenSessions} of ${booking.training_days} sessions. ` +
                `Enter the reason (required) — it is saved with your name:`
            );
            if (reason === null) return;
            if (reason.trim().length < 5) {
                alert('Please give a reason (at least 5 characters).');
                return;
            }
            const res = await window.api(`/api/bookings/${id}/manual-complete`, {
                method: 'POST',
                body: JSON.stringify({ reason: reason.trim() })
            });
            if (!res.success) return alert(res.error || 'Failed to mark as completed');
            await loadBooking();
        });

        document.getElementById('undoManualCompleteBtn')?.addEventListener('click', async () => {
            if (!confirm('Undo the manual completion? The status will go back to what attendance shows.')) return;
            const res = await window.api(`/api/bookings/${id}/manual-complete`, { method: 'DELETE' });
            if (!res.success) return alert(res.error || 'Failed to undo');
            await loadBooking();
        });
    }

    await loadBooking();

    // =============================================
    // ATTENDANCE HISTORY
    // =============================================
    async function openAttendanceHistory(bk) {
        document.getElementById('ahOverlay')?.remove();

        const overlay = document.createElement('div');
        overlay.id = 'ahOverlay';
        overlay.className = 'ah-overlay';
        overlay.innerHTML = `
            <div class="ah-modal">
                <div class="ah-header">
                    <div>
                        <h3>Attendance History</h3>
                        <p>${escHtml(bk.customer_name)} &middot; ${escHtml(bk.branch)}</p>
                    </div>
                    <div class="ah-header-actions">
                        <button class="ah-print-btn" id="ahPrintBtn" disabled title="Print or save as PDF">Print / PDF</button>
                        <button class="ah-close">&times;</button>
                    </div>
                </div>
                <div class="ah-summary" id="ahSummary">
                    <span class="ah-stat ah-stat--total"><strong id="ahTotal">…</strong> Recorded</span>
                    <span class="ah-stat ah-stat--present"><strong id="ahPresent">…</strong> Present</span>
                    <span class="ah-stat ah-stat--absent"><strong id="ahAbsent">…</strong> Absent</span>
                    <span class="ah-stat" id="ahCancelledStat" style="display:none;"><strong id="ahCancelled">0</strong> Cancelled by school</span>
                </div>
                <div class="ah-body">
                    <table class="ah-table">
                        <thead>
                            <tr>
                                <th>Date</th>
                                <th>Slot</th>
                                <th>Status</th>
                                <th>Car</th>
                                <th>Instructor</th>
                                <th>Trip</th>
                                <th>Marked At</th>
                                <th></th>
                            </tr>
                        </thead>
                        <tbody id="ahBody"><tr><td colspan="8" class="ah-empty">Loading…</td></tr></tbody>
                    </table>
                </div>
            </div>
        `;
        document.body.appendChild(overlay);
        requestAnimationFrame(() => overlay.classList.add('active'));

        const close = () => {
            overlay.classList.remove('active');
            setTimeout(() => overlay.remove(), 280);
        };
        overlay.querySelector('.ah-close').addEventListener('click', close);
        overlay.addEventListener('click', e => { if (e.target === overlay) close(); });

        try {
            const res = await window.api(`/api/attendance/${bk.id}`);
            const records = res.records || [];
            const tbody = overlay.querySelector('#ahBody');

            if (records.length === 0) {
                tbody.innerHTML = `<tr><td colspan="8" class="ah-empty">No attendance recorded yet.</td></tr>`;
                overlay.querySelector('#ahTotal').textContent = 0;
                overlay.querySelector('#ahPresent').textContent = 0;
                overlay.querySelector('#ahAbsent').textContent = 0;
                return;
            }

            const renderRows = (recs) => {
                // A future ad-hoc/replacement slot (schedule_slots row for a date that
                // hasn't happened yet) defaults to present=0 until the lesson actually
                // occurs — counting it as "Absent" here would flag a not-yet-attended
                // future class as a missed one. Only tally present/absent for
                // today-or-earlier records; the table below still lists everything,
                // including upcoming ones, for visibility.
                const now = new Date();
                const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
                const recordedSoFar = recs.filter(r => r.date <= todayStr);
                const presentCount = recordedSoFar.filter(r => r.present == 1).length;
                const absentCount  = recordedSoFar.filter(r => r.present == 0 && !isSchoolCancel(r)).length;
                const cancelledCount = recordedSoFar.filter(isSchoolCancel).length;
                overlay.querySelector('#ahTotal').textContent   = recordedSoFar.length;
                overlay.querySelector('#ahPresent').textContent = presentCount;
                overlay.querySelector('#ahAbsent').textContent  = absentCount;
                overlay.querySelector('#ahCancelled').textContent = cancelledCount;
                overlay.querySelector('#ahCancelledStat').style.display = cancelledCount ? '' : 'none';

                tbody.innerHTML = recs.map(r => {
                    const slotLabel = r.time ? to12HourFromDB(r.time) : '—';
                    const isPresent = r.present == 1;
                    const isAdHoc  = r.source === 'ad_hoc';
                    const badge = isPresent
                        ? `<span class="ah-badge ah-badge--present">Present</span>`
                        : isSchoolCancel(r)
                            ? `<span class="ah-badge ah-badge--cancelled">Cancelled · ${SCHOOL_CANCEL_LABEL[r.change_source]}</span>`
                            : `<span class="ah-badge ah-badge--absent">Absent</span>`;
                    const sourceTag = isAdHoc
                        ? `<span style="font-size:10px;color:#7c3aed;background:#ede9fe;padding:1px 5px;border-radius:3px;margin-left:4px;">Ad-hoc</span>`
                        : '';
                    // Ad-hoc slots live in schedule_slots, not attendance — deleting one goes
                    // through /api/schedule-slots/:id, which snapshots it into
                    // schedule_slots_deletions (who created it, who removed it) before the
                    // row is gone, same as the Schedule page's own delete.
                    const deleteBtn = `<button class="ah-delete-btn" data-id="${r.id}" data-source="${r.source}" title="Delete"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#dc2626" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg></button>`;
                    return `
                        <tr data-id="${r.id}">
                            <td>${r.date}</td>
                            <td>${slotLabel}${sourceTag}</td>
                            <td>${badge}</td>
                            <td>${escHtml(r.car_name) || '—'}</td>
                            <td>${escHtml(r.instructor_name) || '—'}</td>
                            <td class="ah-trip-cell">${tripCellHtml(r)}</td>
                            <td style="color:#64748b; font-size:12px;">${r.marked_at || '—'}</td>
                            <td>${deleteBtn}</td>
                        </tr>`;
                }).join('');

                tbody.querySelectorAll('.ah-delete-btn').forEach(btn => {
                    btn.addEventListener('click', async () => {
                        const recId = btn.dataset.id;
                        const recSource = btn.dataset.source;
                        const isAdHocRow = recSource === 'ad_hoc';
                        const confirmMsg = isAdHocRow
                            ? 'Delete this ad-hoc slot? A record of who created and who removed it is kept.'
                            : 'Delete this attendance record?';
                        if (!confirm(confirmMsg)) return;
                        const url = isAdHocRow
                            ? `/api/schedule-slots/${recId}`
                            : `/api/attendance/${bk.id}/${recId}`;
                        try {
                            const del = await window.api(url, { method: 'DELETE' });
                            if (!del.success) return alert(del.error || 'Failed to delete.');
                            const updated = records.filter(r => !(String(r.id) === String(recId) && r.source === recSource));
                            records.length = 0;
                            updated.forEach(r => records.push(r));
                            renderRows(records);
                        } catch (e) {
                            alert('Error deleting record.');
                        }
                    });
                });
            };

            renderRows(records);

            const printBtn = overlay.querySelector('#ahPrintBtn');
            printBtn.disabled = false;
            printBtn.addEventListener('click', () => printAttendanceReport(bk, records));

        } catch (err) {
            overlay.querySelector('#ahBody').innerHTML =
                `<tr><td colspan="8" class="ah-empty" style="color:#dc2626;">Failed to load history.</td></tr>`;
        }
    }

    // The school cancelled this class itself, so it isn't an absence.
    function isSchoolCancel(r) {
        return r.present == 0 && r.change_source in SCHOOL_CANCEL_LABEL;
    }

    function escHtml(v) {
        if (v === null || v === undefined) return '';
        return String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    const SCHOOL_CANCEL_LABEL = { car_maintenance: 'car maintenance', instructor_absent: 'instructor not available' };
    const TRIP_APPROVAL_LABEL = { approved: 'Approved', pending: 'Pending approval', rejected: 'Rejected' };

    // Same format as Trip Logs: "45 min", "1h 5m".
    function fmtMins(mins) {
        if (mins === null || mins === undefined) return '—';
        const m = Number(mins);
        return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${m % 60}m`;
    }

    // A present day with no trip log was marked straight from the Schedule
    // (or by hand) — say so, and by whom, as Trip Logs does.
    function noTripLabel(r) {
        return `Marked from schedule${r.marked_by_type ? ` by ${escHtml(r.marked_by_type)}` : ''}`;
    }

    // Trip log details for a present day: real start–end time, duration,
    // odometer readings and km, plus the manager's approval status.
    function tripCellHtml(r) {
        const t = r.trip;
        if (!t) return r.present == 1 ? `<span class="ah-trip-none">No trip log · ${noTripLabel(r)}</span>` : '—';
        const time = `${to12HourFromDB(t.start_time)} – ${t.end_time ? to12HourFromDB(t.end_time) : '—'}`;
        const meter = t.start_odometer != null
            ? `Meter ${t.start_odometer} → ${t.end_odometer ?? '—'}${t.km != null ? ` (${t.km} km)` : ''}`
            : '';
        const status = t.approval_status || 'pending';
        return `
            <div>${time} · ${fmtMins(t.duration_mins)}</div>
            ${meter ? `<div class="ah-trip-sub">${meter}</div>` : ''}
            <span class="ah-trip-status ah-trip-status--${status}">${TRIP_APPROVAL_LABEL[status] || status}</span>`;
    }

    // Opens a printable attendance report (the browser's print dialog can
    // "Save as PDF"), with the trip details for every present day.
    function printAttendanceReport(bk, recs) {
        const now = new Date();
        const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        // Upcoming (future) slots aren't attendance yet — leave them out of the report.
        const soFar = [...recs]
            .filter(r => r.date <= todayStr)
            .sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')));
        const present = soFar.filter(r => r.present == 1);
        const cancelled = soFar.filter(isSchoolCancel);
        const absent = soFar.filter(r => r.present == 0 && !isSchoolCancel(r));
        const totalKm = present.reduce((sum, r) => sum + (r.trip?.km ?? 0), 0);
        const totalMins = present.reduce((sum, r) => sum + (r.trip?.duration_mins ?? 0), 0);
        const withTrip = present.filter(r => r.trip).length;

        const rowsHtml = soFar.map((r, i) => {
            const t = r.trip;
            const isPresent = r.present == 1;
            const statusLabel = isPresent ? 'Present' : isSchoolCancel(r) ? `Cancelled (${SCHOOL_CANCEL_LABEL[r.change_source]})` : 'Absent';
            return `
                <tr class="${isPresent ? 'present' : 'absent'}">
                    <td>${i + 1}</td>
                    <td>${escHtml(r.date)}</td>
                    <td>${r.time ? to12HourFromDB(r.time) : '—'}${r.source === 'ad_hoc' ? ' <small>(Ad-hoc)</small>' : ''}</td>
                    <td>${statusLabel}</td>
                    <td>${escHtml(r.car_name) || '—'}</td>
                    <td>${escHtml(r.instructor_name) || '—'}</td>
                    <td>${t ? to12HourFromDB(t.start_time) : '—'}</td>
                    <td>${t && t.end_time ? to12HourFromDB(t.end_time) : '—'}</td>
                    <td>${t ? fmtMins(t.duration_mins) : '—'}</td>
                    <td>${t && t.start_odometer != null ? t.start_odometer : '—'}</td>
                    <td>${t && t.end_odometer != null ? t.end_odometer : '—'}</td>
                    <td>${t && t.km != null ? t.km : '—'}</td>
                    <td>${t ? (TRIP_APPROVAL_LABEL[t.approval_status] || escHtml(t.approval_status)) : (isPresent ? `No trip log (${noTripLabel(r)})` : '—')}</td>
                </tr>`;
        }).join('');

        const info = [
            ['Student', bk.customer_name],
            ['Mobile', bk.mobile_no],
            ['Branch', bk.branch],
            ['Booked Car', bk.car_name],
            ['Instructor', bk.instructor_name],
            ['Course', bk.training_days ? `${bk.training_days} days` : ''],
            ['Starting From', bk.starting_from ? formatDate(bk.starting_from) : ''],
            ['Booking ID', bk.id],
        ].map(([k, v]) => `<div><span>${k}:</span> <strong>${escHtml(v) || '—'}</strong></div>`).join('');

        const title = `Attendance Report - ${escHtml(bk.customer_name)}`;
        const w = window.open('', '', 'width=1100,height=800');
        if (!w) return alert('Please allow pop-ups to print the report.');
        w.document.write(`
            <html>
            <head>
                <title>${title}</title>
                <style>
                    @page { size: A4 landscape; margin: 12mm; }
                    body { font-family: Arial, sans-serif; color: #111; font-size: 12px; margin: 0; padding: 8px; }
                    h2 { margin: 0 0 4px; font-size: 18px; }
                    .generated { color: #555; font-size: 11px; margin-bottom: 12px; }
                    .info { display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px 16px; margin-bottom: 12px; }
                    .info span { color: #555; }
                    .summary { display: flex; gap: 18px; flex-wrap: wrap; padding: 8px 10px; border: 1px solid #ccc; background: #f6f6f6; margin-bottom: 12px; }
                    table { width: 100%; border-collapse: collapse; }
                    th, td { border: 1px solid #888; padding: 5px 6px; text-align: left; font-size: 11px; }
                    th { background: #eee; }
                    tr.absent td { color: #777; }
                    tr { page-break-inside: avoid; }
                    .sign { display: flex; justify-content: space-between; margin-top: 40px; }
                    .sign div { border-top: 1px solid #000; padding-top: 4px; width: 200px; text-align: center; }
                </style>
            </head>
            <body>
                <h2>Attendance Report</h2>
                <div class="generated">Generated on ${now.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}</div>
                <div class="info">${info}</div>
                <div class="summary">
                    <div>Recorded: <strong>${soFar.length}</strong></div>
                    <div>Present: <strong>${present.length}</strong></div>
                    <div>Absent: <strong>${absent.length}</strong></div>
                    ${cancelled.length ? `<div>Cancelled by school: <strong>${cancelled.length}</strong></div>` : ''}
                    <div>Present days with trip log: <strong>${withTrip}</strong></div>
                    <div>Total driving time: <strong>${fmtMins(totalMins)}</strong></div>
                    <div>Total distance: <strong>${totalKm} km</strong></div>
                </div>
                <table>
                    <thead>
                        <tr>
                            <th>#</th><th>Date</th><th>Slot</th><th>Status</th><th>Car</th><th>Instructor</th>
                            <th>Trip Start</th><th>Trip End</th><th>Duration</th><th>Start Meter</th><th>End Meter</th><th>KM</th><th>Trip Status</th>
                        </tr>
                    </thead>
                    <tbody>${rowsHtml || '<tr><td colspan="13">No attendance recorded yet.</td></tr>'}</tbody>
                </table>
                <div class="sign"><div>Student Signature</div><div>Authorised Signature</div></div>
            </body>
            </html>
        `);
        w.document.close();
        w.focus();
        w.onafterprint = () => w.close();
        setTimeout(() => w.print(), 200);
    }

    function to12HourFromDB(t) {
        if (!t) return '—';
        const [hh, mm] = t.split(':').map(Number);
        const ampm = hh >= 12 ? 'PM' : 'AM';
        const h = hh % 12 || 12;
        return `${h}:${String(mm).padStart(2,'0')} ${ampm}`;
    }

    // =============================================
    // EDIT MODE
    // =============================================
    editBtn.addEventListener('click', async () => {
        saveBtn.style.display = 'inline-block';
        editBtn.style.display = 'none';

        try {
            const [branchRes, carRes, instructorRes] = await Promise.all([
                window.api("/api/branches"),
                window.api("/api/cars"),
                window.api("/api/instructors?role=Instructor")
            ]);

            const allBranches = branchRes.branches || [];
            const allCars = carRes.cars || [];
            const allInstructors = (instructorRes.instructors || []).filter(i => i.is_active == 1); 

            const tds = detailsTable.querySelectorAll('td[data-key]');

            for (const td of tds) {
                const key = td.dataset.key;
                if (!key || key === 'attendance_status') continue;

                let val = td.textContent.trim() || '';
                td.innerHTML = "";

                if (key === "branch") {
                    const select = document.createElement("select");
                    select.innerHTML = `<option value="">Select Branch</option>`;
                    allBranches.forEach(b => {
                        const opt = document.createElement("option");
                        opt.value = b.branch_name;
                        opt.textContent = b.branch_name;
                        if (val === b.branch_name) opt.selected = true;
                        select.appendChild(opt);
                    });
                    select.addEventListener("change", () => {
                        const carCell = detailsTable.querySelector('td[data-key="car_name"]');
                        loadCarsDropdown(carCell, select.value, allCars, booking.car_name);
                    });
                    td.appendChild(select);
                    continue;
                }

                if (key === "car_name") {
                    const branchCell = detailsTable.querySelector('td[data-key="branch"] select');
                    const currentBranch = branchCell ? branchCell.value : booking.branch;
                    loadCarsDropdown(td, currentBranch, allCars, val);
                    continue;
                }

                // ------------------ Instructor Dropdown ------------------
                if (key === "instructor_name") {
                    const select = document.createElement("select");
                    select.innerHTML = `<option value="">Select Instructor</option>`;

                    allInstructors.forEach(instr => {
                        const opt = document.createElement("option");
                        opt.value = instr.instructor_name;
                        opt.textContent = instr.instructor_name;

                        if (val === instr.instructor_name) opt.selected = true;
                        select.appendChild(opt);
                    });

                    td.appendChild(select);
                    continue;
                }


                if (key === "training_days") {
                    const container = document.createElement("div");
                    td.appendChild(container);
                    try {
                        const res = await fetch("/api/training-days");
                        const data = await res.json();
                        const activeDays = (data.training_days || []).filter(d => d.is_active == 1);
                        container.innerHTML = activeDays.map(d => {
                            const checked = String(d.days) === val ? 'checked' : '';
                            return `<label style="margin-right:10px;">
                                        <input type="radio" name="training_days" value="${d.days}" ${checked}>
                                        ${d.days} Days
                                    </label>`;
                        }).join("");
                    } catch (err) {
                        container.innerHTML = "<p style='color:red;'>Error loading training days</p>";
                        console.error(err);
                    }
                    continue;
                }

                if (['cov_lmv','cov_mc','ac_facility','pickup_drop','hold_status'].includes(key)) {
                    const checkbox = document.createElement('input');
                    checkbox.type = 'checkbox';
                    checkbox.checked = (val === 'Yes');
                    td.appendChild(checkbox);
                    continue;
                }

                if (key.includes('date') || key === 'starting_from') {
                    const dateInput = document.createElement('input');
                    dateInput.type = 'date';
                    dateInput.value = val;
                    td.appendChild(dateInput);
                    continue;
                }

                if (key.startsWith('allotted_time')) {
                    // Slots are managed by the inline slot editor — skip in main edit form
                    td.innerHTML = val;
                    continue;
                }


                if (['licence_fee', 'total_fees', 'advance'].includes(key)) {
                    const numInput = document.createElement('input');
                    numInput.type = 'number';
                    numInput.min = '0';
                    numInput.step = '1';
                    numInput.value = val || '0';
                    td.appendChild(numInput);
                    continue;
                }

                if (key === 'duration_minutes') {
                    const select = document.createElement('select');
                    const options = [
                        { value: 30, label: '30 mins' },
                        { value: 60, label: '1 hr' },
                        { value: 90, label: '1.5 hr' },
                        { value: 120, label: '2 hr' }
                    ];
                    select.innerHTML = options.map(opt => {
                        const selected = String(opt.value) === val ? 'selected' : '';
                        return `<option value="${opt.value}" ${selected}>${opt.label}</option>`;
                    }).join('');
                    td.appendChild(select);
                    continue;
                }

                const textInput = document.createElement('input');
                textInput.type = 'text';
                textInput.value = val;
                td.appendChild(textInput);
            }
        } catch (err) {
            console.error("Failed to enter edit mode:", err);
            alert("Error enabling edit mode.");
        }
    });

    // =============================================
    // SAVE BOOKING
    // =============================================
    saveBtn.addEventListener('click', async () => {
        const updatedData = {};
        let missingFields = [];

        detailsTable.querySelectorAll('td').forEach(td => {
            const key = td.dataset.key;
            if (!key || key === 'attendance_status') return;

            const input = td.querySelector('input, select');
            if (!input) return;

            let value;
            if (key === "training_days") {
                const selectedRadio = td.querySelector('input[name="training_days"]:checked');
                value = selectedRadio ? selectedRadio.value : null;
            } else if (input.type === "checkbox") {
                value = input.checked ? 1 : 0;
            } else {
                value = input.value.trim();
            }

            updatedData[key] = value;

            if (REQUIRED_FIELDS.includes(key) && (value === '' || value === null)) {
                missingFields.push(key);
            }
        });

        // Slots are managed by the inline slot editor — preserve current values
        ['allotted_time', 'allotted_time2', 'allotted_time3', 'allotted_time4'].forEach(k => {
            delete updatedData[k];
        });
        updatedData.allotted_time  = booking.allotted_time  || null;
        updatedData.allotted_time2 = booking.allotted_time2 || null;
        updatedData.allotted_time3 = booking.allotted_time3 || null;
        updatedData.allotted_time4 = booking.allotted_time4 || null;

        if (missingFields.length > 0) {
            alert(`Please fill all required fields: ${missingFields.join(', ')}`);
            return;
        }

        try {
            const res = await window.api(`/api/bookings/${id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(updatedData)
            });

            if (res.success) {
                alert('Booking updated successfully!');
                saveBtn.style.display = 'none';
                editBtn.style.display = 'inline-block';
                await loadBooking();
            } else {
                alert('Failed to update booking: ' + res.error);
            }
        } catch (err) {
            console.error(err);
            alert('Error updating booking.');
        }
    });

    // ------------------- Helper: Cars Dropdown -------------------
    function loadCarsDropdown(td, selectedBranch, allCars, selectedCar) {
        td.innerHTML = "";
        const carSelect = document.createElement("select");
        carSelect.name = "car_name";

        if (!selectedBranch) {
            carSelect.innerHTML = `<option value="">Select Branch First</option>`;
            td.appendChild(carSelect);
            return;
        }

        const carsForBranch = allCars.filter(c => (c.branch || "").toLowerCase() === selectedBranch.toLowerCase());
        carSelect.innerHTML = `<option value="">Select Car</option>`;

        carsForBranch.forEach(car => {
            const opt = document.createElement("option");
            opt.value = car.car_name;
            opt.textContent = car.car_name;
            if (selectedCar === car.car_name) opt.selected = true;
            carSelect.appendChild(opt);
        });

        td.appendChild(carSelect);
    }

})();