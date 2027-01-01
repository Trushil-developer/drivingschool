// Admin → App Users. Everyone signs in to the app (and soon the website) with
// a code sent to their email, so:
//   • Fix emails — staff and active students whose saved email is missing,
//     fake (xyz@…) or shared by several people. Until fixed, staff can't sign
//     in by email, and students sign in as normal users without their classes.
//   • App users — everyone who has signed in to the app with an email code.
window.renderAppUsersModule = async function (tableWrap) {
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const fmtDT = str => str ? new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true,
    }).format(new Date(str)) : '—';
    const PROBLEM = {
        missing: 'No email', invalid: 'Not a valid email', placeholder: 'Fake email', shared: 'Shared email',
    };
    const problemText = r => r.problem === 'shared' ? `Shared by ${r.used_by} people` : PROBLEM[r.problem] || r.problem;
    const params = new URLSearchParams(location.search);
    let view = params.get('view') === 'users' ? 'users' : 'fix';

    tableWrap.innerHTML = `
        <div class="tl-wrap">
            <div class="tl-header">
                <h2 class="tl-title">App Users</h2>
                <p class="tl-subtitle">Everyone signs in with a code sent to their own email. Fix missing or fake emails so staff and students can sign in.</p>
            </div>
            <div class="au-tabs" role="tablist">
                <button type="button" role="tab" class="au-tab" data-view="fix">Fix emails</button>
                <button type="button" role="tab" class="au-tab" data-view="users">App users</button>
            </div>
            <div id="auBody"></div>
        </div>`;
    const body = document.getElementById('auBody');
    const tabs = tableWrap.querySelectorAll('.au-tab');
    tabs.forEach(t => t.addEventListener('click', () => { view = t.dataset.view; render(); }));

    async function render() {
        tabs.forEach(t => t.setAttribute('aria-selected', String(t.dataset.view === view)));
        body.innerHTML = '<div class="loading-overlay">Loading...</div>';
        if (view === 'fix') await renderFix(); else await renderUsers();
    }

    /* ── Fix emails ── */
    async function renderFix() {
        const r = await window.api('/api/admin/email-health');
        if (!r?.success) { body.innerHTML = `<div class="tl-empty">${esc(r?.error || 'Could not load emails.')}</div>`; return; }
        const { staff, students, summary, can_edit_admins } = r;

        body.innerHTML = `
            <div class="tl-stat-cards">
                <div class="tl-stat ${summary.staff ? 'au-stat--warn' : ''}"><span class="tl-stat-val">${summary.staff}</span><span class="tl-stat-label">Staff need an email</span></div>
                <div class="tl-stat ${summary.students ? 'au-stat--warn' : ''}"><span class="tl-stat-val">${summary.students}</span><span class="tl-stat-label">of ${summary.active_students} active students need an email</span></div>
            </div>

            <h3 class="au-h3">Staff</h3>
            <p class="au-note">Staff sign in with this email. Each person needs their own — not shared, not made up.</p>
            ${staff.length ? `
            <div class="tl-table-wrap"><table class="tl-table">
                <thead><tr><th>Name</th><th>Role</th><th>Current email</th><th>Problem</th><th>New email</th></tr></thead>
                <tbody>${staff.map(s => {
                    const editable = s.type !== 'admin' || can_edit_admins;
                    return `<tr>
                        <td class="tl-name">${esc(s.name)}${s.employee_no ? ` <span class="au-muted">${esc(s.employee_no)}</span>` : ''}</td>
                        <td>${esc(s.role)}</td>
                        <td>${esc(s.email || '—')}</td>
                        <td><span class="au-badge">${esc(problemText(s))}</span></td>
                        <td>${editable ? `
                            <form class="au-email-form" data-type="${s.type}" data-id="${s.id}">
                                <input type="email" required placeholder="their own email" aria-label="New email for ${esc(s.name)}">
                                <button type="submit">Save</button>
                                <span class="au-msg" role="status"></span>
                            </form>` : '<span class="au-muted">Only an admin can change this</span>'}
                        </td></tr>`;
                }).join('')}</tbody>
            </table></div>` : '<div class="tl-empty">✓ Every staff member has their own email.</div>'}

            <h3 class="au-h3">Active students</h3>
            <p class="au-note">Until their email is fixed they can't sign in to the new app with an email code. Open the booking and edit the email, or ask the student to add it themselves in the app (Profile → Change email).</p>
            ${summary.students_with_app ? `
            <div class="au-remind">
                <button type="button" id="auRemindBtn">Send "add your email" notification</button>
                <span>to ${summary.students_with_app} ${summary.students_with_app === 1 ? 'student who has' : 'students who have'} the app with notifications on. At most once a week per student.</span>
                <span class="au-msg" id="auRemindMsg" role="status"></span>
            </div>` : ''}
            ${students.length ? `
            <div class="tl-table-wrap"><table class="tl-table">
                <thead><tr><th>Booking</th><th>Student</th><th>Mobile</th><th>Branch</th><th>Status</th><th>Current email</th><th>Problem</th><th>App</th></tr></thead>
                <tbody>${students.map(s => `<tr>
                    <td><a href="details.html?id=${encodeURIComponent(s.booking_id)}">#${esc(s.booking_id)}</a></td>
                    <td class="tl-name">${esc(s.name)}</td>
                    <td>${esc(s.mobile_no || '—')}</td>
                    <td>${esc(s.branch || '—')}</td>
                    <td>${esc(s.status)}</td>
                    <td>${esc(s.email || '—')}</td>
                    <td><span class="au-badge">${esc(problemText(s))}</span></td>
                    <td>${s.has_app ? `Yes${s.reminded_at ? `<br><span class="au-muted">reminded ${esc(fmtDT(s.reminded_at))}</span>` : ''}` : '<span class="au-muted">No</span>'}</td>
                </tr>`).join('')}</tbody>
            </table></div>` : '<div class="tl-empty">✓ Every active student has their own email.</div>'}`;

        document.getElementById('auRemindBtn')?.addEventListener('click', async e => {
            const btn = e.currentTarget;
            const msg = document.getElementById('auRemindMsg');
            if (!confirm('Send an "add your email" notification to these students now?')) return;
            btn.disabled = true;
            msg.textContent = '';
            try {
                const r = await window.api('/api/admin/email-reminders', { method: 'POST' });
                if (!r?.success) throw new Error(r?.error || 'Could not send');
                const parts = [`Sent to ${r.sent}`];
                if (r.recently_reminded) parts.push(`${r.recently_reminded} reminded in the last week (skipped)`);
                if (r.failed) parts.push(`${r.failed} couldn't be reached`);
                msg.style.color = '#16a34a';
                msg.textContent = parts.join(' · ');
            } catch (err) {
                msg.style.color = '#dc2626';
                msg.textContent = err.message;
            } finally {
                btn.disabled = false;
            }
        });

        body.querySelectorAll('.au-email-form').forEach(form => form.addEventListener('submit', async e => {
            e.preventDefault();
            const input = form.querySelector('input');
            const msg = form.querySelector('.au-msg');
            const btn = form.querySelector('button');
            btn.disabled = true;
            msg.textContent = '';
            try {
                const res = await window.api('/api/admin/staff-email', {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ type: form.dataset.type, id: Number(form.dataset.id), email: input.value }),
                });
                if (!res?.success) throw new Error(res?.error || 'Could not save');
                await renderFix();
            } catch (err) {
                msg.textContent = err.message;
                btn.disabled = false;
            }
        }));
    }

    /* ── App users ── */
    let q = '', type = '';
    async function renderUsers() {
        const qs = new URLSearchParams({ q, type }).toString();
        const r = await window.api(`/api/admin/app-users?${qs}`);
        if (!r?.success) { body.innerHTML = `<div class="tl-empty">${esc(r?.error || 'Could not load app users.')}</div>`; return; }
        const c = r.counts || {};
        body.innerHTML = `
            <div class="tl-stat-cards">
                <div class="tl-stat"><span class="tl-stat-val">${c.total || 0}</span><span class="tl-stat-label">App users</span></div>
                <div class="tl-stat"><span class="tl-stat-val">${c.students || 0}</span><span class="tl-stat-label">Your students</span></div>
                <div class="tl-stat"><span class="tl-stat-val">${c.public_users || 0}</span><span class="tl-stat-label">Other users</span></div>
                <div class="tl-stat tl-stat--active"><span class="tl-stat-val">${c.last_7_days || 0}</span><span class="tl-stat-label">Joined in the last 7 days</span></div>
            </div>
            <form class="au-filter" id="auFilter">
                <input type="search" id="auQ" placeholder="Search name, email or mobile" aria-label="Search app users" value="${esc(q)}">
                <select id="auType" aria-label="Type of user">
                    <option value="">Everyone</option>
                    <option value="student" ${type === 'student' ? 'selected' : ''}>Your students</option>
                    <option value="public" ${type === 'public' ? 'selected' : ''}>Other users</option>
                </select>
                <button type="submit">Search</button>
            </form>
            ${r.users.length ? `
            <div class="tl-table-wrap"><table class="tl-table">
                <thead><tr><th>#</th><th>Name</th><th>Email</th><th>Mobile</th><th>Type</th><th>Joined</th><th>Last sign-in</th><th>Exams</th></tr></thead>
                <tbody>${r.users.map((u, i) => `<tr>
                    <td class="tl-num">${i + 1}</td>
                    <td class="tl-name">${esc(u.full_name || '—')}</td>
                    <td>${esc(u.email)}</td>
                    <td>${esc(u.mobile_no || '—')}</td>
                    <td>${u.source === 'student' ? 'Student' : 'Other'}</td>
                    <td class="tl-time">${fmtDT(u.app_registered_at)}</td>
                    <td class="tl-time">${fmtDT(u.last_login_at)}</td>
                    <td>${u.total_attempts ? `${u.total_attempts} · best ${esc(u.best_score)}` : '—'}</td>
                </tr>`).join('')}</tbody>
            </table></div>
            ${r.users.length >= 500 ? '<p class="au-note">Showing the newest 500. Search to find others.</p>' : ''}`
            : '<div class="tl-empty">No one has signed in to the app with an email code yet.</div>'}`;
        document.getElementById('auFilter').addEventListener('submit', e => {
            e.preventDefault();
            q = document.getElementById('auQ').value.trim();
            type = document.getElementById('auType').value;
            renderUsers();
        });
    }

    await render();
};
