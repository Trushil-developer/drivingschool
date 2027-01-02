// Car Leads: students who answered yes to "Planning to buy a car in the next 6
// months?" in the app. Only those who agreed to be contacted by a dealer show a
// number and go into the CSV (the server leaves the others' numbers out).
window.renderCarLeadsModule = async function (container) {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtDate = s => s.split('-').reverse().join('/');
  container.innerHTML = '<div class="loading-spinner">Loading car leads...</div>';

  const res = await window.api('/api/admin/car-leads').catch(err => ({ success: false, error: err.message }));
  if (!res.success) {
    container.innerHTML = `<div class="error">${esc(res.error || 'Could not load car leads')}</div>`;
    return;
  }
  const { leads, counts } = res;
  const shareable = leads.filter(l => l.can_share);
  const stat = (n, label) => `<div style="background:#fff;border:1px solid #e3e8ef;border-radius:10px;padding:12px 18px;min-width:130px">
    <div style="font-size:24px;font-weight:700">${n}</div><div style="color:#5a6478;font-size:13px">${label}</div></div>`;

  container.innerHTML = `
    <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:center;margin-bottom:12px">
      ${stat(counts.yes, 'Planning to buy')}${stat(counts.can_share, 'Agreed to dealer contact')}${stat(counts.answered, 'Answered in total')}
      <button class="btn btn-primary" id="carLeadsCsv" style="margin-left:auto" ${shareable.length ? '' : 'disabled'}>Download list for dealer (${shareable.length})</button>
    </div>
    <p style="color:#5a6478;font-size:13px;margin:0 0 16px">Only give a dealer the numbers of students who agreed. Students can change their answer in the app under Profile, so download a fresh list each time.</p>
    ${leads.length ? `
    <table class="bookings-table">
      <thead><tr><th>Student</th><th>Mobile</th><th>Branch</th><th>Course</th><th>Answered</th></tr></thead>
      <tbody>${leads.map(l => `
        <tr>
          <td style="font-weight:600">${esc(l.customer_name || '—')}</td>
          <td>${l.can_share ? `<a href="tel:${esc(l.mobile_no)}">${esc(l.mobile_no)}</a>` : '<span style="color:#9ba3b2">Did not agree to share</span>'}</td>
          <td>${esc(l.branch || '—')}</td>
          <td>${esc(l.attendance_status || '—')}</td>
          <td>${fmtDate(l.answered_on)}</td>
        </tr>`).join('')}</tbody>
    </table>` : '<div class="empty">No one has said yes yet. The question shows in the student app from build 36.</div>'}`;

  document.getElementById('carLeadsCsv').addEventListener('click', () => {
    // A leading quote stops a spreadsheet running a typed-in name as a formula.
    const cell = v => `"${String(v ?? '').replace(/^(?=[=+\-@])/, "'").replace(/"/g, '""')}"`;
    const rows = [['Name', 'Mobile', 'Branch', 'Answered'], ...shareable.map(l => [l.customer_name, l.mobile_no, l.branch, fmtDate(l.answered_on)])];
    const url = URL.createObjectURL(new Blob(['\ufeff' + rows.map(r => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: 'car-leads.csv' });
    a.click();
    URL.revokeObjectURL(url);
    window.api('/api/admin/car-leads/exported', { method: 'POST', body: { count: shareable.length } }).catch(() => {});
  });
};
