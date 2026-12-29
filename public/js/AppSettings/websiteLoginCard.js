// App Settings → "Website login" card. Everyone is moving to email-code
// sign-in; while admins and managers still lack their own email, password
// login stays on. An admin turns it off here once nobody would be locked out
// (the server re-checks). Emergency undo on the server:
//   node scripts/enablePasswordLogin.js
(function () {
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const PROBLEM = { missing: 'no email', invalid: 'invalid email', placeholder: 'fake email', shared: 'shared email' };

    window.renderWebsiteLoginCard = async function (el) {
        if (!el) return;
        let st;
        try { st = await window.api('/api/admin/website-login'); } catch (_) { st = null; }
        if (!st?.success) { el.innerHTML = ''; return; }

        const on = st.password_login;
        const blockers = st.blockers || [];
        const ready = blockers.length === 0;

        el.innerHTML = `
            <div class="as-card" style="margin-top:12px">
                <div class="as-item" style="align-items:flex-start;flex-direction:column;gap:12px">
                    <div style="display:flex;align-items:center;gap:12px;width:100%">
                        <div class="as-item-icon">✉️</div>
                        <div class="as-item-info">
                            <div class="as-item-title">Website login</div>
                            <div class="as-item-desc">
                                Admins and managers can sign in with a code sent to their email.
                                ${on
                                    ? 'Username + password login is still <strong>on</strong>. Turn it off once everyone has their own email.'
                                    : 'Username + password login is <strong>off</strong> — email code only.'}
                            </div>
                        </div>
                        ${st.can_change ? `
                        <label class="as-toggle ${on ? 'as-toggle--on' : ''}" title="Password login">
                            <input type="checkbox" id="pwLoginToggle" ${on ? 'checked' : ''} ${on && !ready ? 'disabled' : ''} aria-label="Allow username and password login">
                            <span class="as-slider"></span>
                        </label>` : ''}
                    </div>
                    <div style="padding-left:52px;box-sizing:border-box;width:100%">
                        ${ready
                            ? '<p class="as-item-desc" style="margin:0;color:#16a34a">✓ Every admin and manager has their own email.</p>'
                            : `<p class="as-item-desc" style="margin:0 0 6px">Needs an email before password login can be turned off:</p>
                               <ul class="as-item-desc" style="margin:0;padding-left:18px">
                                   ${blockers.map(b => `<li>${esc(b.name)} (${esc(b.role)}) — ${esc(PROBLEM[b.problem] || b.problem)}</li>`).join('')}
                               </ul>
                               <p class="as-item-desc" style="margin:6px 0 0">Fix them in <a href="admin.html?tab=appUsers">App Users → Fix emails</a>.</p>`}
                        <span id="pwLoginMsg" role="status" style="font-size:13px;display:block;margin-top:6px"></span>
                    </div>
                </div>
            </div>`;

        const toggle = document.getElementById('pwLoginToggle');
        if (!toggle) return;
        toggle.addEventListener('change', async () => {
            const want = toggle.checked;
            const msg = document.getElementById('pwLoginMsg');
            if (!want && !confirm('Turn off username + password login? Everyone will need an email code to sign in to the website.')) {
                toggle.checked = true;
                return;
            }
            toggle.disabled = true;
            try {
                const r = await window.api('/api/admin/website-login', {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ password_login: want }),
                });
                if (!r?.success) throw new Error(r?.error || 'Could not change website login');
                await window.renderWebsiteLoginCard(el);
            } catch (err) {
                toggle.checked = !want;
                toggle.disabled = false;
                msg.textContent = err.message;
                msg.style.color = '#dc2626';
            }
        });
    };
})();
