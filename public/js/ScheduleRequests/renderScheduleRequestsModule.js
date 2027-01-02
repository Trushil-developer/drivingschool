window.renderScheduleRequestsModule = function(container) {
  // Names and the reason are typed by customers, so never put them in as HTML.
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  return async function(filterStatus = '') {
    container.innerHTML = `<div class="loading-spinner">Loading schedule requests...</div>`;
    try {
      const url = '/api/admin/schedule-requests' + (filterStatus ? `?status=${filterStatus}` : '');
      const res = await window.api(url);
      if (!res.success) throw new Error(res.error || 'Failed to load');

      const reqs = res.requests || [];

      const filterBar = `
        <div class="leave-filter-bar" style="display:flex;gap:8px;margin-bottom:16px;flex-wrap:wrap;">
          ${['', 'Pending', 'Approved', 'Rejected', 'Reverted'].map(s => `
            <button class="btn schedule-request-filter-btn ${filterStatus === s ? 'btn-primary' : ''}" data-status="${s}">
              ${s || 'All'}
            </button>`).join('')}
        </div>`;

      const fmtD = s => {
        const d = new Date(s); if (isNaN(d)) return s;
        return d.getDate() + ' ' + ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getMonth()] + ' ' + d.getFullYear();
      };
      const fmtT = t => {
        if (!t) return '—';
        const [hStr, mStr] = t.split(':');
        let h = parseInt(hStr, 10);
        const ampm = h >= 12 ? 'PM' : 'AM';
        h = h % 12 || 12;
        return `${h}:${mStr ?? '00'} ${ampm}`;
      };

      if (!reqs.length) {
        container.innerHTML = filterBar + `<div class="empty">No schedule requests found</div>`;
      } else {
        const rows = reqs.map(r => {
          const statusCls = r.status === 'Approved' ? 'status-active'
            : r.status === 'Rejected' ? 'status-expired'
            : r.status === 'Reverted' ? 'status-reverted'
            : 'status-hold';
          const typeColor = r.request_type === 'Cancel' ? '#a32d2d' : '#185fa5';
          const timeStr = r.request_type === 'Replacement'
            ? `${fmtT(r.original_time)} → ${fmtT(r.new_time)}`
            : fmtT(r.original_time);
          const actions = r.status === 'Pending'
            ? `<button class="btn schedule-request-approve" data-id="${r.id}" style="background:#0f6e56;color:#fff;margin-right:4px">Approve</button>
               <button class="btn schedule-request-reject"  data-id="${r.id}" style="background:#a32d2d;color:#fff">Reject</button>`
            : r.status === 'Approved'
            ? `<button class="btn schedule-request-revert" data-id="${r.id}" style="background:#6b7280;color:#fff">Revert</button>`
            : `<span style="color:#9ba3b2;font-size:13px">—</span>`;
          const noteRow = r.status === 'Rejected' && r.admin_note ? ` <div style="color:#9ba3b2;font-size:12px;margin-top:2px">Note: ${esc(r.admin_note)}</div>` : '';
          // Approved / rejected by the class's own instructor or by the office.
          const decidedBy = ['Approved', 'Rejected'].includes(r.status) && r.decided_by
            ? `<div style="color:#9ba3b2;font-size:12px;margin-top:2px">by ${esc(r.decided_by)}${r.decided_by_type === 'instructor' ? ' (instructor)' : ''}</div>` : '';
          return `
            <tr>
              <td>${esc(r.customer_name || '—')}</td>
              <td>${esc(r.branch || '—')}${r.car_name ? ` · ${esc(r.car_name)}` : ''}${r.instructor_name ? `<br><span style="color:#9ba3b2">${esc(r.instructor_name)}</span>` : ''}</td>
              <td style="color:${typeColor};font-weight:600">${r.request_type}</td>
              <td>${esc(fmtD(r.occurrence_date))}<br><span style="color:#9ba3b2">${esc(timeStr)}</span></td>
              <td>${esc(r.reason || '—')}${noteRow}</td>
              <td><span class="status-badge ${statusCls}">${r.status}</span>${decidedBy}</td>
              <td>${actions}</td>
            </tr>`;
        }).join('');

        container.innerHTML = filterBar + `
          <table class="bookings-table">
            <thead>
              <tr>
                <th>Student</th><th>Branch / Car / Instructor</th><th>Type</th>
                <th>Date · Time</th><th>Reason</th>
                <th>Status</th><th>Actions</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>`;
      }

      // Filter buttons
      container.querySelectorAll('.schedule-request-filter-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          window.renderScheduleRequestsModule(container)(btn.dataset.status);
        });
      });

      // Approve / Reject
      const doAction = async (id, status) => {
        try {
          let admin_note;
          if (status === 'Rejected') {
            admin_note = window.prompt('Rejection reason (optional):') || undefined;
          }
          const r = await window.api(`/api/admin/schedule-requests/${id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status, admin_note }),
          });
          if (!r.success) throw new Error(r.error || 'Failed');
          window.renderScheduleRequestsModule(container)(filterStatus);
          window.refreshScheduleRequestsBadge?.();
        } catch (e) { alert('Error: ' + e.message); }
      };

      container.querySelectorAll('.schedule-request-approve').forEach(b =>
        b.addEventListener('click', () => doAction(b.dataset.id, 'Approved'))
      );
      container.querySelectorAll('.schedule-request-reject').forEach(b =>
        b.addEventListener('click', () => doAction(b.dataset.id, 'Rejected'))
      );

      // Revert — undoes an approved request's attendance/schedule_slots
      // changes and puts the occurrence back to its original state.
      container.querySelectorAll('.schedule-request-revert').forEach(b =>
        b.addEventListener('click', async () => {
          if (!confirm('Revert this request? The original session will be restored to its state before approval.')) return;
          try {
            const r = await window.api(`/api/admin/schedule-requests/${b.dataset.id}/revert`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
            });
            if (!r.success) throw new Error(r.error || 'Failed');
            window.renderScheduleRequestsModule(container)(filterStatus);
            window.refreshScheduleRequestsBadge?.();
          } catch (e) { alert('Error: ' + e.message); }
        })
      );

    } catch (err) {
      console.error(err);
      container.innerHTML = `<div class="error">${esc(err.message)}</div>`;
    }
  };
};
