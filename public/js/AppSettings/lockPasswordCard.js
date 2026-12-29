// App Settings → "Lock password" card. Admins change the owner's lock
// password (dashboard lock, staff attendance changes, bill edits, revenue).
// Managers see that it exists but can't change it; the server re-checks.
(function () {
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const inputStyle = 'width:100%;box-sizing:border-box;border:1.5px solid var(--border,#e2e8f0);border-radius:8px;padding:9px 12px;font-size:14px;outline:none;font-family:inherit';

    function fmtWhen(str) {
        if (!str) return '';
        return new Intl.DateTimeFormat('en-IN', {
            timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true,
        }).format(new Date(str));
    }

    window.renderLockPasswordCard = async function (el) {
        if (!el) return;
        let st;
        try { st = await window.api('/api/lock-password/status'); } catch (_) { st = null; }
        if (!st?.success) { el.innerHTML = ''; return; }

        const statusText = st.source === 'app'
            ? `Set in App Settings · last changed ${esc(fmtWhen(st.updated_at))}`
            : st.source === 'env'
                ? 'Using the starting password from the server. Set your own below.'
                : 'No password set yet — nothing can be unlocked until you set one.';

        el.innerHTML = `
            <div class="as-section-label" style="margin-top:28px">SECURITY</div>
            <div class="as-card">
                <div class="as-item" style="align-items:flex-start;flex-direction:column;gap:12px">
                    <div style="display:flex;align-items:center;gap:12px;width:100%">
                        <div class="as-item-icon">🔒</div>
                        <div class="as-item-info">
                            <div class="as-item-title">Lock password</div>
                            <div class="as-item-desc">Unlocks the dashboard, changes a staff attendance mark, edits a bill number and shows revenue. After 5 wrong tries a user is blocked for 15 minutes.<br><strong>${statusText}</strong></div>
                        </div>
                    </div>
                    ${st.can_change ? `
                    <form id="lockPwForm" autocomplete="off" style="display:flex;flex-direction:column;gap:10px;width:100%;padding-left:52px;box-sizing:border-box">
                        ${st.source === 'none' ? '' : `<input type="password" id="lockPwCurrent" placeholder="Current password" aria-label="Current lock password" autocomplete="current-password" required style="${inputStyle}">`}
                        <input type="password" id="lockPwNew" placeholder="New password (at least ${st.min_length} characters)" aria-label="New lock password" autocomplete="new-password" minlength="${st.min_length}" required style="${inputStyle}">
                        <input type="password" id="lockPwConfirm" placeholder="Confirm new password" aria-label="Confirm new lock password" autocomplete="new-password" required style="${inputStyle}">
                        <div style="display:flex;align-items:center;gap:10px">
                            <button type="submit" class="as-msg-save-btn" style="margin:0">Change password</button>
                            <span id="lockPwMsg" role="status" style="font-size:13px"></span>
                        </div>
                    </form>` : `
                    <p class="as-item-desc" style="padding-left:52px;margin:0">Only an admin can change this password.</p>`}
                </div>
            </div>`;

        const form = document.getElementById('lockPwForm');
        if (!form) return;
        const msg = document.getElementById('lockPwMsg');
        const show = (text, ok) => { msg.textContent = text; msg.style.color = ok ? '#16a34a' : '#dc2626'; };

        form.addEventListener('submit', async e => {
            e.preventDefault();
            const current = document.getElementById('lockPwCurrent')?.value ?? '';
            const next = document.getElementById('lockPwNew').value;
            const confirm = document.getElementById('lockPwConfirm').value;
            if (next.length < st.min_length) return show(`The new password must be at least ${st.min_length} characters.`);
            if (next !== confirm) return show('The new passwords don\'t match.');
            const btn = form.querySelector('button[type="submit"]');
            btn.disabled = true;
            show('');
            try {
                const r = await window.api('/api/lock-password', {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ current_password: current, new_password: next }),
                });
                if (!r?.success) throw new Error(r?.error || 'Could not change the password');
                await window.renderLockPasswordCard(el);
                const m = document.getElementById('lockPwMsg');
                if (m) { m.textContent = 'Password changed ✓'; m.style.color = '#16a34a'; }
            } catch (err) {
                show(err.message);
                btn.disabled = false;
            }
        });
    };
})();
