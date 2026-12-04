window.renderWhatsAppModule = async function (tableWrap) {

    function escHtml(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function fmtDT(str) {
        if (!str) return '—';
        return new Intl.DateTimeFormat('en-IN', {
            timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short',
            hour: '2-digit', minute: '2-digit', hour12: true,
        }).format(new Date(str));
    }

    function toast(msg, ok = true) {
        const el = document.createElement('div');
        el.className = `wa-toast ${ok ? 'ok' : 'err'}`;
        el.textContent = msg;
        document.body.appendChild(el);
        setTimeout(() => el.remove(), 3500);
    }

    const APP_LINKS = 'Android: https://play.google.com/store/apps/details?id=com.bookmydrive.app\niPhone: https://apps.apple.com/gb/app/book-my-drive/id6795655402';

    // Ready-made templates mirroring the emails we already send, so the admin
    // only has to click "Submit to Meta". param_map says which field fills
    // each {{n}} when the template is used in an automation or campaign.
    const STARTERS = [
        {
            label: 'Welcome + app login (same as welcome email)',
            name: 'welcome_app_login', category: 'UTILITY',
            headerText: 'Welcome to Dwarkesh Motor Driving School',
            bodyText: `Hi {{1}}, thanks for registering with us!\n\nYou can now track your lessons, course progress, fees and more on the Book My Drive app.\n\nYour app login:\nUsername: your Booking ID – {{2}}\nPassword: your registered mobile number\n\n${APP_LINKS}`,
            footerText: 'Dwarkesh Motor Driving School',
            examples: ['Rahul', '1024'],
            param_map: ['customer_name', 'booking_id'],
        },
        {
            label: 'Booking details (course, start date, time, fees)',
            name: 'booking_details', category: 'UTILITY',
            headerText: 'Your booking is confirmed',
            bodyText: 'Hi {{1}}, your driving course is booked.\n\nBooking ID: {{2}}\nBranch: {{3}}\nCar: {{4}}\nStarts: {{5}}\nLesson time: {{6}}\nTotal fees: {{7}}\nPaid: {{8}}\nBalance: {{9}}\n\nSee you soon!',
            footerText: 'Dwarkesh Motor Driving School',
            examples: ['Rahul', '1024', 'South Bopal', 'Swift', '03 Nov 2026', '7:30 AM', '₹6000', '₹2000', '₹4000'],
            param_map: ['customer_name', 'booking_id', 'branch', 'car_name', 'starting_from', 'lesson_time', 'total_fees', 'advance', 'balance_due'],
        },
        {
            label: 'Lesson reminder (2 hours before)',
            name: 'lesson_reminder', category: 'UTILITY',
            headerText: '',
            bodyText: 'Hi {{1}}, reminder: your driving lesson is today at {{2}} ({{3}} branch). If you can’t make it, please reschedule from the Book My Drive app.',
            footerText: '',
            examples: ['Rahul', '7:30 AM', 'South Bopal'],
            param_map: ['customer_name', 'today_time', 'branch'],
        },
        {
            label: 'Enquiry thank you',
            name: 'enquiry_thank_you', category: 'UTILITY',
            headerText: '',
            bodyText: 'Hi {{1}}, thank you for your enquiry about {{2}} at Dwarkesh Motor Driving School. Our team will call you shortly.',
            footerText: '',
            examples: ['Rahul', 'Car Driving Course'],
            param_map: ['customer_name', 'enquiry_course'],
        },
        {
            label: 'App launch announcement (same as launch email)',
            name: 'app_launch_announcement', category: 'MARKETING',
            headerText: 'New: Book My Drive app',
            bodyText: `Hi {{1}}, we've launched a new app — Book My Drive! Track your upcoming lessons, progress, fees and more right from your phone.\n\nUsername: your Booking ID – {{2}}\nPassword: your registered mobile number\n\n${APP_LINKS}`,
            footerText: 'Reply STOP to unsubscribe',
            examples: ['Rahul', '1024'],
            param_map: ['customer_name', 'booking_id'],
        },
        {
            label: 'Offer / promotion (marketing)',
            name: 'special_offer', category: 'MARKETING',
            headerText: 'Special offer',
            bodyText: 'Hi {{1}}, {{2}}\n\nCall or reply to this message to book your slot.',
            footerText: 'Reply STOP to unsubscribe',
            examples: ['Rahul', 'Get 10% off on all car driving courses this Diwali!'],
            param_map: ['customer_name'],
        },
    ];
    const starterByName = Object.fromEntries(STARTERS.map(s => [s.name, s]));

    const FIELD_LABELS = {
        customer_name: 'Customer name', booking_id: 'Booking ID', mobile_no: 'Registered mobile',
        branch: 'Branch', car_name: 'Car', instructor_name: 'Instructor', starting_from: 'Course start date',
        lesson_time: 'Lesson time(s)', training_days: 'Training days', total_fees: 'Total fees',
        advance: 'Advance paid', balance_due: 'Balance due', enquiry_course: 'Enquiry course',
        enquiry_branch: 'Enquiry branch', today_time: "Today's lesson time",
    };
    const STUDENT_FIELDS = ['customer_name', 'booking_id', 'branch', 'car_name', 'instructor_name', 'starting_from', 'lesson_time', 'training_days', 'total_fees', 'advance', 'balance_due'];
    const ENQUIRY_FIELDS = ['customer_name', 'enquiry_course', 'enquiry_branch'];
    const BOOKING_STATUSES = ['Pending', 'Active', 'Completed', 'Expired', 'Hold'];
    const ENQUIRY_STATUSES = ['New', 'Called', 'Interested', 'Not Interested', 'Converted', 'Follow Up'];

    let templates = [];
    let status = null;
    let activeTab = 'automations';
    try { activeTab = localStorage.getItem('waTab') || 'automations'; } catch (_) {}

    tableWrap.innerHTML = `
        <div class="wa-page">
            <div class="wa-header">
                <div>
                    <h2 class="wa-title">WhatsApp</h2>
                    <p class="wa-sub">Automatic messages, marketing campaigns and replies via the Meta WhatsApp Cloud API</p>
                </div>
                <div id="waConn" class="wa-conn"></div>
            </div>
            <div class="wa-tabs" role="tablist">
                ${[['automations', 'Automations'], ['templates', 'Templates'], ['campaigns', 'Campaigns'], ['messages', 'Messages'], ['setup', 'Setup']]
                    .map(([k, l]) => `<button class="wa-tab" data-tab="${k}" role="tab">${l}</button>`).join('')}
            </div>
            <div id="waBody"></div>
        </div>
    `;
    const body = document.getElementById('waBody');

    async function loadTemplates(force = false) {
        if (templates.length && !force) return templates;
        const r = await window.api('/api/whatsapp/templates');
        templates = r.success ? r.templates : [];
        if (!r.success && status?.configured) toast(r.error || 'Could not load templates', false);
        return templates;
    }

    const approved = () => templates.filter(t => t.status === 'APPROVED');

    function templateOptions(selected, lang) {
        const list = approved();
        if (!list.length) return '<option value="">No approved templates yet</option>';
        return '<option value="">— Select template —</option>' + list.map(t => {
            const v = `${t.name}|${t.language}`;
            return `<option value="${escHtml(v)}" ${t.name === selected && t.language === lang ? 'selected' : ''}>${escHtml(t.name)} (${escHtml(t.language)}, ${t.category.toLowerCase()})</option>`;
        }).join('');
    }

    function findTemplate(value) {
        const [name, lang] = (value || '').split('|');
        return templates.find(t => t.name === name && t.language === lang) || null;
    }

    // One dropdown per {{n}} in the template, choosing which field fills it.
    function paramMapHtml(tpl, fields, current = []) {
        if (!tpl) return '';
        if (!tpl.variable_count) return '<p class="wa-hint">This template has no variables.</p>';
        const starter = starterByName[tpl.name];
        return `<div class="wa-params">` + Array.from({ length: tpl.variable_count }, (_, i) => {
            const sel = current[i] || starter?.param_map?.[i] || (i === 0 ? 'customer_name' : '');
            return `<label class="wa-param"><span>{{${i + 1}}}</span>
                <select data-param="${i}">
                    <option value="">— field —</option>
                    ${fields.map(f => `<option value="${f}" ${f === sel ? 'selected' : ''}>${escHtml(FIELD_LABELS[f] || f)}</option>`).join('')}
                </select></label>`;
        }).join('') + `</div><pre class="wa-preview">${escHtml(tpl.body)}</pre>`;
    }

    function readParamMap(container) {
        return [...container.querySelectorAll('[data-param]')].map(s => s.value);
    }

    // ── Automations ────────────────────────────────────────────────────────────
    async function renderAutomations() {
        body.innerHTML = '<div class="wa-loading">Loading…</div>';
        const [r] = await Promise.all([window.api('/api/whatsapp/automations'), loadTemplates()]);
        if (!r.success) { body.innerHTML = `<div class="error">${escHtml(r.error)}</div>`; return; }

        body.innerHTML = `
            <p class="wa-hint">Pick an approved template for each event and match its {{1}}, {{2}}… to booking details. Messages are only sent while the switch is on. Need a template? Create one in the <b>Templates</b> tab (starters for each of these are ready to submit).</p>
            ${r.automations.map(a => `
                <div class="wa-card" data-event="${a.event_key}">
                    <div class="wa-card-head">
                        <div>
                            <h3>${escHtml(a.label)}</h3>
                            <p>${escHtml(a.description)}</p>
                        </div>
                        <label class="wa-switch"><input type="checkbox" class="wa-enabled" ${a.enabled ? 'checked' : ''}><span></span></label>
                    </div>
                    <select class="wa-tpl">${templateOptions(a.template_name, a.language)}</select>
                    <div class="wa-map">${paramMapHtml(findTemplate(`${a.template_name}|${a.language}`), a.fields.map(f => f.key), a.param_map)}</div>
                    <div class="wa-actions"><button class="wa-btn primary wa-save">Save</button></div>
                </div>`).join('')}
        `;

        body.querySelectorAll('.wa-card').forEach(card => {
            const auto = r.automations.find(a => a.event_key === card.dataset.event);
            const fields = auto.fields.map(f => f.key);
            card.querySelector('.wa-tpl').addEventListener('change', e => {
                card.querySelector('.wa-map').innerHTML = paramMapHtml(findTemplate(e.target.value), fields);
            });
            card.querySelector('.wa-save').addEventListener('click', async () => {
                const [template_name, language] = card.querySelector('.wa-tpl').value.split('|');
                const res = await window.api(`/api/whatsapp/automations/${auto.event_key}`, {
                    method: 'PUT',
                    body: {
                        enabled: card.querySelector('.wa-enabled').checked,
                        template_name: template_name || null, language: language || 'en',
                        param_map: readParamMap(card),
                    },
                });
                toast(res.success ? 'Saved' : res.error, res.success);
            });
        });
    }

    // ── Templates ──────────────────────────────────────────────────────────────
    async function renderTemplates() {
        body.innerHTML = '<div class="wa-loading">Loading…</div>';
        await loadTemplates(true);
        const badge = s => `<span class="wa-badge ${s.toLowerCase()}">${escHtml(s)}</span>`;

        body.innerHTML = `
            <div class="wa-card">
                <div class="wa-card-head"><div>
                    <h3>Create a template</h3>
                    <p>Meta reviews every template before it can be sent (usually minutes, sometimes a few hours). Use {{1}}, {{2}}… for details that change per customer. <b>Utility</b> = transactional (booking details, reminders). <b>Marketing</b> = offers and announcements (costs more, needs customer opt-in).</p>
                </div></div>
                <label class="wa-field">Start from
                    <select id="waStarter"><option value="">— Blank —</option>${STARTERS.map((s, i) => `<option value="${i}">${escHtml(s.label)}</option>`).join('')}</select>
                </label>
                <div class="wa-grid">
                    <label class="wa-field">Name <input id="waTName" placeholder="welcome_app_login"></label>
                    <label class="wa-field">Category
                        <select id="waTCat"><option value="UTILITY">Utility</option><option value="MARKETING">Marketing</option></select>
                    </label>
                    <label class="wa-field">Language
                        <select id="waTLang"><option value="en">English</option><option value="en_US">English (US)</option><option value="gu">Gujarati</option><option value="hi">Hindi</option></select>
                    </label>
                </div>
                <label class="wa-field">Header (optional) <input id="waTHeader" maxlength="60"></label>
                <label class="wa-field">Message <textarea id="waTBody" rows="8" maxlength="1024"></textarea></label>
                <div id="waTExamples"></div>
                <label class="wa-field">Footer (optional) <input id="waTFooter" maxlength="60"></label>
                <div class="wa-actions"><button class="wa-btn primary" id="waTSubmit">Submit to Meta for approval</button></div>
            </div>

            <div class="wa-card">
                <div class="wa-card-head"><div><h3>Your templates</h3><p>Pulled live from your WhatsApp Business Account.</p></div>
                    <button class="wa-btn" id="waTRefresh">Refresh</button></div>
                ${templates.length ? `<div class="wa-table-wrap"><table class="wa-table">
                    <thead><tr><th>Name</th><th>Category</th><th>Lang</th><th>Status</th><th>Message</th><th></th></tr></thead>
                    <tbody>${templates.map(t => `
                        <tr>
                            <td><b>${escHtml(t.name)}</b></td>
                            <td>${escHtml(t.category)}</td>
                            <td>${escHtml(t.language)}</td>
                            <td>${badge(t.status)}${t.rejected_reason ? `<div class="wa-err">${escHtml(t.rejected_reason)}</div>` : ''}</td>
                            <td class="wa-body-cell">${escHtml(t.body)}</td>
                            <td class="wa-nowrap">
                                ${t.status === 'APPROVED' ? `<button class="wa-btn small wa-test" data-name="${escHtml(t.name)}" data-lang="${escHtml(t.language)}" data-vars="${t.variable_count}">Send test</button>` : ''}
                                <button class="wa-btn small danger wa-del" data-name="${escHtml(t.name)}">Delete</button>
                            </td>
                        </tr>`).join('')}</tbody></table></div>`
                    : `<p class="wa-hint">${status?.configured ? 'No templates yet.' : 'Connect WhatsApp first (see Setup tab).'}</p>`}
            </div>
        `;

        const bodyEl = document.getElementById('waTBody');
        let starterExamples = [];
        function renderExamples() {
            const n = new Set(bodyEl.value.match(/\{\{\d+\}\}/g) || []).size;
            document.getElementById('waTExamples').innerHTML = n ? `
                <p class="wa-hint">Sample values (Meta shows these to the reviewer):</p>
                <div class="wa-grid">${Array.from({ length: n }, (_, i) =>
                    `<label class="wa-field">{{${i + 1}}} <input class="wa-ex" value="${escHtml(starterExamples[i] || '')}"></label>`).join('')}</div>` : '';
        }
        bodyEl.addEventListener('input', () => {
            starterExamples = [...document.querySelectorAll('.wa-ex')].map(i => i.value);
            renderExamples();
        });
        document.getElementById('waStarter').addEventListener('change', e => {
            const s = STARTERS[e.target.value];
            if (!s) return;
            document.getElementById('waTName').value = s.name;
            document.getElementById('waTCat').value = s.category;
            document.getElementById('waTHeader').value = s.headerText;
            bodyEl.value = s.bodyText;
            document.getElementById('waTFooter').value = s.footerText;
            starterExamples = s.examples;
            renderExamples();
        });
        document.getElementById('waTSubmit').addEventListener('click', async () => {
            const res = await window.api('/api/whatsapp/templates', {
                method: 'POST',
                body: {
                    name: document.getElementById('waTName').value.trim(),
                    category: document.getElementById('waTCat').value,
                    language: document.getElementById('waTLang').value,
                    headerText: document.getElementById('waTHeader').value,
                    bodyText: bodyEl.value,
                    footerText: document.getElementById('waTFooter').value,
                    examples: [...document.querySelectorAll('.wa-ex')].map(i => i.value),
                },
            });
            if (!res.success) return toast(res.error, false);
            toast(`Submitted — status: ${res.status || 'PENDING'}`);
            renderTemplates();
        });
        document.getElementById('waTRefresh').addEventListener('click', renderTemplates);
        body.querySelectorAll('.wa-del').forEach(b => b.addEventListener('click', async () => {
            if (!confirm(`Delete template "${b.dataset.name}" (all languages)? Any automation using it will stop sending.`)) return;
            const res = await window.api(`/api/whatsapp/templates/${encodeURIComponent(b.dataset.name)}`, { method: 'DELETE' });
            toast(res.success ? 'Deleted' : res.error, res.success);
            if (res.success) renderTemplates();
        }));
        body.querySelectorAll('.wa-test').forEach(b => b.addEventListener('click', async () => {
            const to = prompt('Send a test to which WhatsApp number? (10-digit Indian numbers are fine)');
            if (!to) return;
            const params = [];
            for (let i = 1; i <= Number(b.dataset.vars); i++) {
                const v = prompt(`Value for {{${i}}}`, starterByName[b.dataset.name]?.examples?.[i - 1] || '');
                if (v === null) return;
                params.push(v);
            }
            const res = await window.api('/api/whatsapp/send-test', {
                method: 'POST', body: { to, templateName: b.dataset.name, language: b.dataset.lang, params },
            });
            toast(res.success ? 'Test sent' : res.error, res.success);
        }));
    }

    // ── Campaigns ──────────────────────────────────────────────────────────────
    async function renderCampaigns() {
        body.innerHTML = '<div class="wa-loading">Loading…</div>';
        const [r] = await Promise.all([window.api('/api/whatsapp/campaigns'), loadTemplates()]);
        const campaigns = r.success ? r.campaigns : [];

        body.innerHTML = `
            <div class="wa-card">
                <div class="wa-card-head"><div>
                    <h3>New campaign</h3>
                    <p>Send an approved template to a group of students or enquiries, now or at a scheduled time. Numbers that replied STOP are skipped automatically. Meta charges per message delivered — marketing templates cost more than utility ones.</p>
                </div></div>
                <div class="wa-grid">
                    <label class="wa-field">Campaign name <input id="waCName" placeholder="Diwali offer 2026"></label>
                    <label class="wa-field">Send to
                        <select id="waCSource">
                            <option value="students">Students (bookings)</option>
                            <option value="enquiries">Enquiries</option>
                            <option value="both">Students + enquiries</option>
                        </select>
                    </label>
                    <label class="wa-field">Branch (optional) <input id="waCBranch" placeholder="All branches"></label>
                    <label class="wa-field">Created in last N days <input id="waCDays" type="number" min="0" placeholder="Any time"></label>
                </div>
                <div id="waCStatuses" class="wa-checks"></div>
                <div class="wa-audience"><button class="wa-btn" id="waCPreview">Count recipients</button> <span id="waCCount"></span></div>
                <label class="wa-field">Template <select id="waCTpl">${templateOptions()}</select></label>
                <div id="waCMap"></div>
                <label class="wa-field">When <input id="waCWhen" type="datetime-local"> <span class="wa-hint">Leave empty to send now</span></label>
                <div class="wa-actions"><button class="wa-btn primary" id="waCSend">Create campaign</button></div>
            </div>

            <div class="wa-card">
                <div class="wa-card-head"><div><h3>Campaigns</h3></div><button class="wa-btn" id="waCRefresh">Refresh</button></div>
                ${campaigns.length ? `<div class="wa-table-wrap"><table class="wa-table">
                    <thead><tr><th>Name</th><th>Template</th><th>Scheduled</th><th>Status</th><th>Sent</th><th>Delivered</th><th>Read</th><th>Failed</th><th></th></tr></thead>
                    <tbody>${campaigns.map(c => `
                        <tr>
                            <td><b>${escHtml(c.name)}</b>${c.error ? `<div class="wa-err">${escHtml(c.error)}</div>` : ''}</td>
                            <td>${escHtml(c.template_name)}</td>
                            <td class="wa-nowrap">${fmtDT(c.scheduled_at)}</td>
                            <td><span class="wa-badge ${c.status}">${c.status}</span></td>
                            <td>${c.sent}/${c.total}</td>
                            <td>${Number(c.delivered) + Number(c.read_count)}</td>
                            <td>${c.read_count}</td>
                            <td>${c.failed}</td>
                            <td>${['scheduled', 'sending'].includes(c.status) ? `<button class="wa-btn small danger wa-cancel" data-id="${c.id}">Cancel</button>` : ''}</td>
                        </tr>`).join('')}</tbody></table></div>` : '<p class="wa-hint">No campaigns yet.</p>'}
            </div>
        `;

        const sourceEl = document.getElementById('waCSource');
        const fieldsFor = () => sourceEl.value === 'students' ? STUDENT_FIELDS : ENQUIRY_FIELDS;
        function renderStatuses() {
            const src = sourceEl.value;
            const list = src === 'students' ? BOOKING_STATUSES : src === 'enquiries' ? ENQUIRY_STATUSES : [];
            document.getElementById('waCStatuses').innerHTML = list.length
                ? `<span class="wa-hint">Only these statuses (none ticked = all):</span> ` +
                  list.map(s => `<label><input type="checkbox" value="${s}"> ${s}</label>`).join('')
                : '';
            document.getElementById('waCMap').innerHTML = paramMapHtml(findTemplate(document.getElementById('waCTpl').value), fieldsFor());
        }
        sourceEl.addEventListener('change', renderStatuses);
        renderStatuses();

        const audience = () => ({
            source: sourceEl.value,
            statuses: [...document.querySelectorAll('#waCStatuses input:checked')].map(i => i.value),
            branch: document.getElementById('waCBranch').value.trim(),
            created_within_days: Number(document.getElementById('waCDays').value) || 0,
        });

        document.getElementById('waCTpl').addEventListener('change', e => {
            document.getElementById('waCMap').innerHTML = paramMapHtml(findTemplate(e.target.value), fieldsFor());
        });
        document.getElementById('waCPreview').addEventListener('click', async () => {
            const res = await window.api('/api/whatsapp/audience-preview', { method: 'POST', body: audience() });
            document.getElementById('waCCount').textContent = res.success
                ? `${res.count} recipient${res.count === 1 ? '' : 's'}${res.sample.length ? ' — e.g. ' + res.sample.map(s => s.name || s.phone).join(', ') : ''}`
                : res.error;
        });
        document.getElementById('waCSend').addEventListener('click', async () => {
            const [template_name, language] = document.getElementById('waCTpl').value.split('|');
            const name = document.getElementById('waCName').value.trim();
            if (!name || !template_name) return toast('Give the campaign a name and pick a template', false);
            const preview = await window.api('/api/whatsapp/audience-preview', { method: 'POST', body: audience() });
            const when = document.getElementById('waCWhen').value;
            if (!confirm(`${when ? 'Schedule' : 'Send'} "${name}" to ${preview.count ?? '?'} people${when ? ' at ' + when.replace('T', ' ') : ' now'}?`)) return;
            const res = await window.api('/api/whatsapp/campaigns', {
                method: 'POST',
                body: {
                    name, template_name, language, audience: audience(),
                    param_map: readParamMap(document.getElementById('waCMap')),
                    scheduled_at: when ? new Date(when).toISOString() : null,
                },
            });
            toast(res.success ? (when ? 'Campaign scheduled' : 'Campaign sending') : res.error, res.success);
            if (res.success) renderCampaigns();
        });
        document.getElementById('waCRefresh').addEventListener('click', renderCampaigns);
        body.querySelectorAll('.wa-cancel').forEach(b => b.addEventListener('click', async () => {
            if (!confirm('Cancel this campaign? Messages already sent cannot be recalled.')) return;
            const res = await window.api(`/api/whatsapp/campaigns/${b.dataset.id}/cancel`, { method: 'POST' });
            toast(res.success ? 'Cancelled' : res.error, res.success);
            renderCampaigns();
        }));
    }

    // ── Messages ───────────────────────────────────────────────────────────────
    let msgFilter = { direction: '', status: '', search: '', page: 1 };
    async function renderMessages() {
        const params = new URLSearchParams(Object.entries(msgFilter).filter(([, v]) => v));
        const r = await window.api(`/api/whatsapp/messages?${params}`);
        if (!r.success) { body.innerHTML = `<div class="error">${escHtml(r.error)}</div>`; return; }
        const pages = Math.max(1, Math.ceil(r.total / r.limit));

        body.innerHTML = `
            <div class="wa-toolbar">
                <select id="waMDir">
                    <option value="">All</option><option value="in">Received (replies)</option><option value="out">Sent</option>
                </select>
                <select id="waMStatus">
                    <option value="">Any status</option>
                    ${['sent', 'delivered', 'read', 'failed', 'skipped', 'received'].map(s => `<option value="${s}">${s}</option>`).join('')}
                </select>
                <input id="waMSearch" placeholder="Search name, number or text" value="${escHtml(msgFilter.search)}">
                <button class="wa-btn" id="waMGo">Apply</button>
            </div>
            <p class="wa-hint">You can reply with free text only within 24 hours of the customer's last message — after that, use a template.</p>
            ${r.messages.length ? `<div class="wa-table-wrap"><table class="wa-table">
                <thead><tr><th>Time</th><th></th><th>Contact</th><th>Message</th><th>Status</th><th></th></tr></thead>
                <tbody>${r.messages.map(m => `
                    <tr class="${m.direction === 'in' ? 'wa-in' : ''}">
                        <td class="wa-nowrap">${fmtDT(m.created_at)}</td>
                        <td>${m.direction === 'in' ? '⬅️' : '➡️'}</td>
                        <td class="wa-nowrap">${escHtml(m.contact_name || '')}<div class="wa-hint">+${escHtml(m.phone)}</div></td>
                        <td class="wa-body-cell">${m.template_name ? `<span class="wa-tag">${escHtml(m.template_name)}</span> ` : ''}${escHtml(m.body || '')}${m.error ? `<div class="wa-err">${escHtml(m.error)}</div>` : ''}</td>
                        <td><span class="wa-badge ${escHtml(m.status)}">${escHtml(m.status)}</span></td>
                        <td>${m.direction === 'in' ? `<button class="wa-btn small wa-reply" data-phone="${escHtml(m.phone)}">Reply</button>` : ''}</td>
                    </tr>`).join('')}</tbody></table></div>
                <div class="pagination-bar">
                    <button class="pg-btn" id="waMPrev" ${msgFilter.page <= 1 ? 'disabled' : ''}>← Prev</button>
                    <span class="pg-info">Page ${msgFilter.page} of ${pages} (${r.total} total)</span>
                    <button class="pg-btn" id="waMNext" ${msgFilter.page >= pages ? 'disabled' : ''}>Next →</button>
                </div>` : '<p class="wa-hint">No messages yet.</p>'}
        `;
        document.getElementById('waMDir').value = msgFilter.direction;
        document.getElementById('waMStatus').value = msgFilter.status;
        document.getElementById('waMGo').addEventListener('click', () => {
            msgFilter = {
                direction: document.getElementById('waMDir').value,
                status: document.getElementById('waMStatus').value,
                search: document.getElementById('waMSearch').value.trim(),
                page: 1,
            };
            renderMessages();
        });
        document.getElementById('waMPrev')?.addEventListener('click', () => { msgFilter.page--; renderMessages(); });
        document.getElementById('waMNext')?.addEventListener('click', () => { msgFilter.page++; renderMessages(); });
        body.querySelectorAll('.wa-reply').forEach(b => b.addEventListener('click', async () => {
            const text = prompt(`Reply to +${b.dataset.phone}:`);
            if (!text?.trim()) return;
            const res = await window.api('/api/whatsapp/reply', { method: 'POST', body: { to: b.dataset.phone, text } });
            toast(res.success ? 'Reply sent' : res.error, res.success);
            if (res.success) renderMessages();
        }));
    }

    // ── Setup ──────────────────────────────────────────────────────────────────
    async function renderSetup() {
        const r = await window.api('/api/whatsapp/opt-outs');
        const tick = ok => ok ? '<span class="wa-ok">✔ set</span>' : '<span class="wa-err">✘ missing</span>';
        body.innerHTML = `
            <div class="wa-card">
                <div class="wa-card-head"><div><h3>Connection</h3></div></div>
                <ul class="wa-checklist">
                    <li>Access token, phone number ID, business account ID: ${tick(status.configured)}</li>
                    <li>App secret (webhook signature): ${tick(status.webhook_secret_set)}</li>
                    <li>Webhook verify token: ${tick(status.verify_token_set)}</li>
                </ul>
                <p class="wa-hint">These are set in the server's <code>.env</code> (WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_WABA_ID, WHATSAPP_APP_SECRET, WHATSAPP_VERIFY_TOKEN), then restart the app.</p>
                <p class="wa-hint">Webhook callback URL to paste into Meta (subscribe to the <b>messages</b> field):<br><code>${escHtml(status.webhook_url)}</code></p>
            </div>
            <div class="wa-card">
                <div class="wa-card-head"><div>
                    <h3>Opted-out numbers</h3>
                    <p>Customers who reply STOP are added here and never messaged again until they reply START.</p>
                </div></div>
                <div class="wa-toolbar"><input id="waOptPhone" placeholder="Add a number manually"><button class="wa-btn" id="waOptAdd">Opt out</button></div>
                ${(r.optOuts || []).length ? `<table class="wa-table"><tbody>${r.optOuts.map(o => `
                    <tr><td>+${escHtml(o.phone)}</td><td>${fmtDT(o.created_at)}</td>
                    <td><button class="wa-btn small wa-optdel" data-phone="${escHtml(o.phone)}">Remove</button></td></tr>`).join('')}</tbody></table>`
                    : '<p class="wa-hint">None.</p>'}
            </div>
        `;
        document.getElementById('waOptAdd').addEventListener('click', async () => {
            const res = await window.api('/api/whatsapp/opt-outs', { method: 'POST', body: { phone: document.getElementById('waOptPhone').value } });
            toast(res.success ? 'Added' : res.error, res.success);
            if (res.success) renderSetup();
        });
        body.querySelectorAll('.wa-optdel').forEach(b => b.addEventListener('click', async () => {
            await window.api(`/api/whatsapp/opt-outs/${encodeURIComponent(b.dataset.phone)}`, { method: 'DELETE' });
            renderSetup();
        }));
    }

    const renderers = { automations: renderAutomations, templates: renderTemplates, campaigns: renderCampaigns, messages: renderMessages, setup: renderSetup };

    async function show(tab) {
        activeTab = renderers[tab] ? tab : 'automations';
        try { localStorage.setItem('waTab', activeTab); } catch (_) {}
        tableWrap.querySelectorAll('.wa-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === activeTab));
        try {
            await renderers[activeTab]();
        } catch (err) {
            console.error(err);
            body.innerHTML = `<div class="error">${escHtml(err.message)}</div>`;
        }
    }

    tableWrap.querySelectorAll('.wa-tab').forEach(b => b.addEventListener('click', () => show(b.dataset.tab)));

    status = await window.api('/api/whatsapp/status');
    document.getElementById('waConn').innerHTML = status.configured
        ? '<span class="wa-badge approved">Connected</span>'
        : '<span class="wa-badge rejected">Not connected</span>';
    if (!status.configured) activeTab = 'setup';
    await show(activeTab);
};
