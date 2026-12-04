// "Waiting for approval" block at the top of All Bookings.
// New bookings (mostly from the website form) wait here until an admin or
// manager gives them a bill number; only then do they go on the schedule.
// Reuses the Upcoming Bookings banner styles from css/schedule.css.
(function () {
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    function fmtTime(t) {
        if (!t) return '';
        const [h, m] = String(t).slice(0, 5).split(':').map(Number);
        return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
    }

    function fmtDate(ymd) {
        if (!ymd) return '-';
        const [y, m, d] = ymd.split('-');
        return `${parseInt(d, 10)} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][parseInt(m, 10) - 1]} ${y}`;
    }

    function fmtCreated(str) {
        if (!str) return '-';
        return new Intl.DateTimeFormat('en-IN', {
            timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true,
        }).format(new Date(str));
    }

    async function refreshBadge() {
        try {
            const r = await window.api('/api/booking-approvals/count');
            const badge = document.getElementById('bookingApprovalsBadge');
            if (!badge) return;
            const cnt = r?.count || 0;
            badge.textContent = cnt > 99 ? '99+' : cnt;
            badge.style.display = cnt > 0 ? 'inline' : 'none';
        } catch (_) {}
    }
    window.refreshBookingApprovalsBadge = refreshBadge;

    // Renders into `container`; calls onApproved() after a successful approval
    // so the caller can reload the main bookings table.
    window.renderBookingApprovals = async function (container, onApproved) {
        if (!container) return;
        let res;
        try {
            res = await window.api('/api/booking-approvals');
        } catch (_) {
            container.innerHTML = '';
            return;
        }
        refreshBadge();
        const rows = res?.success ? res.bookings : [];
        if (!rows.length) { container.innerHTML = ''; return; }

        const next = res.next_bill_no;
        const lastInfo = res.last_bill_no == null
            ? 'No bills issued yet — enter the first bill number from the bill book.'
            : `Last bill no. <strong>${res.last_bill_no}</strong> · next must be ${res.last_bill_no + 1}–${res.last_bill_no + res.max_gap}`;

        container.innerHTML = `
            <div class="upcoming-bookings-wrap approval-wrap">
                <h3 class="upcoming-bookings-title">⏳ Waiting for approval — give a bill number to add to the schedule
                    <span class="upcoming-count-badge">${rows.length}</span></h3>
                <p class="approval-hint">${lastInfo}</p>
                <div class="approval-table-scroll">
                <table class="upcoming-bookings-table">
                    <thead><tr>
                        <th>ID</th><th>Name</th><th>Mobile</th><th>Branch</th><th>Car</th><th>Instructor</th>
                        <th>Start</th><th>Time</th><th>Fees</th><th>Submitted</th>
                        ${res.can_approve ? '<th>Bill No.</th><th></th>' : ''}
                    </tr></thead>
                    <tbody>
                        ${rows.map(b => `
                            <tr data-id="${b.id}">
                                <td>${b.id}</td>
                                <td><a href="details.html?id=${b.id}" class="customer-link">${esc(b.customer_name || '-')}</a></td>
                                <td>${esc(b.mobile_no || '-')}</td>
                                <td>${esc(b.branch || '-')}</td>
                                <td>${esc(b.car_name || '-')}</td>
                                <td>${esc(b.instructor_name || '-')}</td>
                                <td>${fmtDate(b.starting_from)}</td>
                                <td>${[b.allotted_time, b.allotted_time2, b.allotted_time3, b.allotted_time4].filter(Boolean).map(fmtTime).join(', ') || '-'}</td>
                                <td>₹${Number(b.total_fees || 0)}</td>
                                <td>${fmtCreated(b.created_at)}${b.created_by_type ? '' : ' <span class="approval-src">website</span>'}</td>
                                ${res.can_approve ? `
                                <td><input type="number" min="1" step="1" class="approval-bill-input" placeholder="${next ?? 'Bill no.'}" aria-label="Bill number for booking ${b.id}"></td>
                                <td><button class="btn approval-approve-btn" data-id="${b.id}">Approve</button></td>` : ''}
                            </tr>`).join('')}
                    </tbody>
                </table>
                </div>
            </div>`;

        container.querySelectorAll('.approval-approve-btn').forEach(btn => {
            btn.addEventListener('click', async () => {
                const tr = btn.closest('tr');
                const input = tr.querySelector('.approval-bill-input');
                const billNo = (input.value || '').trim();
                if (!billNo) { input.focus(); return alert('Enter the bill number first.'); }
                const name = tr.children[1].textContent.trim();
                if (!confirm(`Approve booking #${btn.dataset.id} (${name}) with bill no. ${billNo}?\nIt will be added to the schedule.`)) return;
                btn.disabled = true;
                try {
                    const r = await window.api(`/api/booking-approvals/${btn.dataset.id}/approve`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ bill_no: billNo }),
                    });
                    if (!r?.success) throw new Error(r?.error || 'Could not approve');
                    await window.renderBookingApprovals(container, onApproved);
                    if (typeof onApproved === 'function') onApproved();
                } catch (err) {
                    alert(err.message);
                    btn.disabled = false;
                }
            });
        });
        container.querySelectorAll('.approval-bill-input').forEach(inp => {
            inp.addEventListener('keydown', e => {
                if (e.key === 'Enter') inp.closest('tr').querySelector('.approval-approve-btn')?.click();
            });
        });
    };
})();
