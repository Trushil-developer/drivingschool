// "Waiting for approval" block at the top of All Bookings.
// New bookings (mostly from the website form) wait here until an admin or
// manager picks the branch whose bill book was used and gives them a bill
// number from it; only then do they go on the schedule. Each branch has its
// own bill book, so numbers are checked within the chosen branch.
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

    // A booking without an instructor is offered to the free ones in the app;
    // the office can still pick one itself from the booking's edit form.
    function instructorCell(b) {
        if (b.instructor_name) return esc(b.instructor_name);
        if (!b.offers_sent) return 'No free instructor. Choose one in Edit';
        if (b.offers_declined >= b.offers_sent) return 'All declined. Choose one in Edit';
        return `Waiting for an instructor to accept (sent to ${b.offers_sent})`;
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

        const books = res.bill_books || [];
        const lastByBranch = new Map(books.map(b => [b.branch, b.last_bill_no]));
        const lastInfo = books.length
            ? 'Select the bill book branch, then enter the bill number. ' + books.map(b => b.last_bill_no == null
                ? `<span class="approval-book"><strong>${esc(b.branch)}</strong>: no bills yet</span>`
                : `<span class="approval-book"><strong>${esc(b.branch)}</strong>: last ${b.last_bill_no} · next ${b.last_bill_no + 1}–${b.last_bill_no + res.max_gap}</span>`).join(' · ')
            : 'Select the bill book branch, then enter the bill number.';
        const branchOptions = books.map(b => `<option value="${esc(b.branch)}">${esc(b.branch)}</option>`).join('');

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
                        ${res.can_approve ? '<th>Bill Book</th><th>Bill No.</th><th></th>' : ''}
                    </tr></thead>
                    <tbody>
                        ${rows.map(b => `
                            <tr data-id="${b.id}">
                                <td>${b.id}</td>
                                <td><a href="details.html?id=${b.id}" class="customer-link">${esc(b.customer_name || '-')}</a></td>
                                <td>${esc(b.mobile_no || '-')}</td>
                                <td>${esc(b.branch || '-')}</td>
                                <td>${esc(b.car_name || '-')}</td>
                                <td>${instructorCell(b)}</td>
                                <td>${fmtDate(b.starting_from)}</td>
                                <td>${[b.allotted_time, b.allotted_time2, b.allotted_time3, b.allotted_time4].filter(Boolean).map(fmtTime).join(', ') || '-'}</td>
                                <td>₹${Number(b.total_fees || 0)}</td>
                                <td>${fmtCreated(b.created_at)}${b.created_by_type ? '' : ' <span class="approval-src">website</span>'}</td>
                                ${res.can_approve ? `
                                <td><select class="approval-branch-select" aria-label="Bill book branch for booking ${b.id}">
                                    <option value="">Select branch</option>${branchOptions}</select></td>
                                <td><input type="number" min="1" step="1" class="approval-bill-input" placeholder="Select branch first" disabled aria-label="Bill number for booking ${b.id}"></td>
                                <td><button class="btn approval-approve-btn" data-id="${b.id}">Approve</button></td>` : ''}
                            </tr>`).join('')}
                    </tbody>
                </table>
                </div>
            </div>`;

        container.querySelectorAll('.approval-approve-btn').forEach(btn => {
            btn.addEventListener('click', async () => {
                const tr = btn.closest('tr');
                const select = tr.querySelector('.approval-branch-select');
                const input = tr.querySelector('.approval-bill-input');
                const billBranch = select.value;
                if (!billBranch) { select.focus(); return alert('Select the branch whose bill book this bill is from.'); }
                const billNo = (input.value || '').trim();
                if (!billNo) { input.focus(); return alert('Enter the bill number first.'); }
                const name = tr.children[1].textContent.trim();
                if (!confirm(`Approve booking #${btn.dataset.id} (${name}) with ${billBranch} bill no. ${billNo}?\nIt will be added to the schedule.`)) return;
                btn.disabled = true;
                try {
                    const r = await window.api(`/api/booking-approvals/${btn.dataset.id}/approve`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ bill_no: billNo, bill_branch: billBranch }),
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
        container.querySelectorAll('.approval-branch-select').forEach(sel => {
            sel.addEventListener('change', () => {
                const inp = sel.closest('tr').querySelector('.approval-bill-input');
                const last = lastByBranch.get(sel.value);
                inp.disabled = !sel.value;
                inp.placeholder = !sel.value ? 'Select branch first' : (last == null ? 'Bill no.' : String(last + 1));
                if (sel.value) inp.focus();
            });
        });
        container.querySelectorAll('.approval-bill-input').forEach(inp => {
            inp.addEventListener('keydown', e => {
                if (e.key === 'Enter') inp.closest('tr').querySelector('.approval-approve-btn')?.click();
            });
        });
    };
})();
