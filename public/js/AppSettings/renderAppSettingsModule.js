window.renderAppSettingsModule = async function (tableWrap) {

    // ── Fetch current settings (fail gracefully) ────────────────────────────────
    let settings = [];
    let serverError = null;

    try {
        const res = await window.api('/api/admin/app-settings');
        if (res?.success) {
            settings = res.settings ?? [];
        } else {
            serverError = res?.error || 'Could not load settings from server.';
        }
    } catch (err) {
        serverError = err?.message || 'Unexpected error loading settings.';
    }

    const sm = {};
    for (const s of settings) sm[s.key] = s;

    const val  = key => sm[key]?.value ?? '';
    const isOn = key => val(key) === 'true';

    // App ads: the first switch turns everything off; the rest pick which ads show.
    // `on` = value used until the setting has been saved once.
    const AD_SWITCHES = [
        { key: 'feature_ads', on: false, icon: '📢', title: 'All Ads (main switch)',
          desc: 'When OFF, no ads are shown anywhere in the app, whatever the switches below say.' },
        { key: 'ads_home_banner', on: true, icon: '🏠', title: 'Home Page Banner',
          desc: 'Small ad at the bottom of the home page for students, instructors and admins.' },
        { key: 'ads_exam_page_banner', on: true, icon: '📚', title: 'RTO Exam Page Banner',
          desc: 'Small ad below the Mock Exam and Practice Questions cards.' },
        { key: 'ads_question_banner', on: true, icon: '📝', title: 'Banner Below Questions',
          desc: 'Small ad below each question in mock exams and practice.' },
        { key: 'ads_full_page', on: false, icon: '🖥', title: 'Full-Page Ad After Mock Test',
          desc: 'Covers the screen after a student finishes a mock test, before their results.' },
    ];
    const adIsOn = a => (sm[a.key] ? isOn(a.key) : a.on);

    // ── Render layout ───────────────────────────────────────────────────────────
    tableWrap.innerHTML = `
        <div class="as-wrap">
            <div class="as-header">
                <h2 class="as-title">App Settings</h2>
                <p class="as-subtitle">Control app features and maintenance mode. Changes take effect immediately — drivers and students will see them on their next app launch.</p>
            </div>

            ${serverError ? `
            <div class="as-error-banner">
                ⚠️ Could not connect to server: <strong>${serverError}</strong><br>
                <span style="font-size:12px;opacity:.8">Deploy the latest server.js to EC2 and reload this page to enable controls.</span>
            </div>` : ''}

            <!-- Maintenance Mode -->
            <div class="as-section-label">GLOBAL</div>
            <div class="as-card as-card--maintenance ${isOn('maintenance_mode') ? 'as-card--maintenance-on' : ''}">
                <div class="as-item">
                    <div class="as-item-icon">🔧</div>
                    <div class="as-item-info">
                        <div class="as-item-title">Maintenance Mode</div>
                        <div class="as-item-desc">When <strong>ON</strong>, all drivers and students see a maintenance screen instead of the app. You can still manage everything here from the admin panel.</div>
                    </div>
                    <label class="as-toggle ${isOn('maintenance_mode') ? 'as-toggle--on' : ''}">
                        <input type="checkbox" id="toggle_maintenance_mode" ${isOn('maintenance_mode') ? 'checked' : ''} ${serverError ? 'disabled' : ''}>
                        <span class="as-slider"></span>
                    </label>
                </div>

                <div class="as-maintenance-extra" id="maintenanceExtra" style="${isOn('maintenance_mode') ? '' : 'display:none'}">
                    <label class="as-msg-label">Message shown to users</label>
                    <textarea class="as-msg-input" id="maintenanceMsg" rows="3" ${serverError ? 'disabled' : ''}>${val('maintenance_message') || 'We are currently performing maintenance. Please check back soon.'}</textarea>
                    <button class="as-msg-save-btn" id="saveMsgBtn" ${serverError ? 'disabled' : ''}>Save Message</button>
                    <span class="as-msg-saved" id="msgSavedLabel" style="display:none">Saved</span>
                </div>
            </div>

            <!-- Driver App Features -->
            <div class="as-section-label" style="margin-top:28px">DRIVER APP FEATURES</div>
            <div class="as-card">
                <div class="as-item" id="featureRow_leave_request">
                    <div class="as-item-icon">🗓</div>
                    <div class="as-item-info">
                        <div class="as-item-title">Leave Request</div>
                        <div class="as-item-desc">Drivers can submit leave requests from the app. When OFF, the button is hidden from all drivers.</div>
                    </div>
                    <label class="as-toggle ${isOn('feature_leave_request') ? 'as-toggle--on' : ''}">
                        <input type="checkbox" id="toggle_feature_leave_request" ${isOn('feature_leave_request') ? 'checked' : ''} ${serverError ? 'disabled' : ''}>
                        <span class="as-slider"></span>
                    </label>
                </div>
            </div>

            <!-- Customer App Features -->
            <div class="as-section-label" style="margin-top:28px">CUSTOMER APP FEATURES</div>
            <div class="as-card">
                <div class="as-item" id="featureRow_find_driver">
                    <div class="as-item-icon">🚗</div>
                    <div class="as-item-info">
                        <div class="as-item-title">Find a Driver</div>
                        <div class="as-item-desc">Customers can request a hired driver for their own car from the app. When OFF, the tile is hidden from all customers and new requests are rejected.</div>
                    </div>
                    <label class="as-toggle ${isOn('feature_find_driver') ? 'as-toggle--on' : ''}">
                        <input type="checkbox" id="toggle_feature_find_driver" ${isOn('feature_find_driver') ? 'checked' : ''} ${serverError ? 'disabled' : ''}>
                        <span class="as-slider"></span>
                    </label>
                </div>
                <div class="as-item" id="featureRow_vehicle_reminders">
                    <div class="as-item-icon">🔔</div>
                    <div class="as-item-info">
                        <div class="as-item-title">My Vehicle Reminders</div>
                        <div class="as-item-desc">Students, including past ones, can save their vehicles and get reminders for insurance, PUC, service, licence and EMI dates. When OFF, it is hidden in the app and no reminders are sent.</div>
                    </div>
                    <label class="as-toggle ${isOn('feature_vehicle_reminders') ? 'as-toggle--on' : ''}">
                        <input type="checkbox" id="toggle_feature_vehicle_reminders" ${isOn('feature_vehicle_reminders') ? 'checked' : ''} ${serverError ? 'disabled' : ''}>
                        <span class="as-slider"></span>
                    </label>
                </div>
                <div class="as-item" id="featureRow_car_leads">
                    <div class="as-item-icon">🚘</div>
                    <div class="as-item-info">
                        <div class="as-item-title">Car Buying Question</div>
                        <div class="as-item-desc">Asks students in the app: "Planning to buy a car in the next 6 months?" Answers are in <strong>Car Leads</strong>. When OFF, nobody is asked.</div>
                    </div>
                    <label class="as-toggle ${isOn('feature_car_leads') ? 'as-toggle--on' : ''}">
                        <input type="checkbox" id="toggle_feature_car_leads" ${isOn('feature_car_leads') ? 'checked' : ''} ${serverError ? 'disabled' : ''}>
                        <span class="as-slider"></span>
                    </label>
                </div>
            </div>

            <!-- Ads -->
            <div class="as-section-label" style="margin-top:28px">ADS</div>
            <div class="as-card">
                ${AD_SWITCHES.map(a => `
                <div class="as-item" id="featureRow_${a.key}">
                    <div class="as-item-icon">${a.icon}</div>
                    <div class="as-item-info">
                        <div class="as-item-title">${a.title}</div>
                        <div class="as-item-desc">${a.desc}</div>
                    </div>
                    <label class="as-toggle ${adIsOn(a) ? 'as-toggle--on' : ''}">
                        <input type="checkbox" id="toggle_${a.key}" ${adIsOn(a) ? 'checked' : ''} ${serverError ? 'disabled' : ''}>
                        <span class="as-slider"></span>
                    </label>
                </div>`).join('')}
            </div>

            <!-- Connectivity -->
            <div class="as-section-label" style="margin-top:28px">CONNECTIVITY</div>
            <div class="as-card">
                <div class="as-item">
                    <div class="as-item-icon">📶</div>
                    <div class="as-item-info">
                        <div class="as-item-title">WiFi SSID — configured per branch</div>
                        <div class="as-item-desc">Each branch has its own WiFi SSID. Instructors can only clock in when connected to their branch's WiFi network. Set the SSID for each branch under <strong>School Setup → Branches → Edit</strong>.</div>
                    </div>
                </div>
            </div>

            <!-- App Version Control -->
            <div class="as-section-label" style="margin-top:28px">APP VERSION CONTROL</div>
            <div class="as-card">
                <div class="as-item" style="align-items:flex-start;flex-direction:column;gap:12px">
                    <div style="display:flex;align-items:center;gap:12px;width:100%">
                        <div class="as-item-icon">📦</div>
                        <div class="as-item-info">
                            <div class="as-item-title">Minimum Required Version</div>
                            <div class="as-item-desc">Users on a version older than the threshold below will see a forced-update screen and cannot use the app until they update. Leave a platform empty to allow all versions on it. Android and iOS are versioned independently — don't assume they match. Format: <strong>1.0.13</strong></div>
                        </div>
                    </div>
                    <div style="display:flex;gap:10px;width:100%;align-items:center;padding-left:52px">
                        <span style="width:64px;font-size:13px;font-weight:600;color:#555">Android</span>
                        <input
                            type="text"
                            id="minVersionAndroidInput"
                            placeholder="e.g. 1.0.13 (empty = no minimum)"
                            value="${val('min_version_android')}"
                            ${serverError ? 'disabled' : ''}
                            style="flex:1;border:1.5px solid var(--border,#e2e8f0);border-radius:8px;padding:9px 12px;font-size:14px;outline:none;font-family:inherit"
                        >
                        <button class="as-msg-save-btn" id="saveMinVersionAndroidBtn" ${serverError ? 'disabled' : ''}>Save</button>
                        <span class="as-msg-saved" id="minVersionAndroidSaved" style="display:none">Saved ✓</span>
                    </div>
                    <div style="display:flex;gap:10px;width:100%;align-items:center;padding-left:52px">
                        <span style="width:64px;font-size:13px;font-weight:600;color:#555">iOS</span>
                        <input
                            type="text"
                            id="minVersionIosInput"
                            placeholder="e.g. 1.0.13 (empty = no minimum)"
                            value="${val('min_version_ios')}"
                            ${serverError ? 'disabled' : ''}
                            style="flex:1;border:1.5px solid var(--border,#e2e8f0);border-radius:8px;padding:9px 12px;font-size:14px;outline:none;font-family:inherit"
                        >
                        <button class="as-msg-save-btn" id="saveMinVersionIosBtn" ${serverError ? 'disabled' : ''}>Save</button>
                        <span class="as-msg-saved" id="minVersionIosSaved" style="display:none">Saved ✓</span>
                    </div>
                </div>
            </div>

            <div id="lockPwSection"></div>
            <div id="websiteLoginSection"></div>

            <p class="as-hint">More features will appear here as they are added to the app.</p>
        </div>
    `;

    window.renderLockPasswordCard?.(document.getElementById('lockPwSection'));
    window.renderWebsiteLoginCard?.(document.getElementById('websiteLoginSection'));

    // Don't wire up events if server is unreachable — toggles are already disabled above
    if (serverError) return;

    // ── Helper: update one setting ──────────────────────────────────────────────
    async function updateSetting(key, value) {
        try {
            const res = await window.api(`/api/admin/app-settings/${encodeURIComponent(key)}`, {
                method: 'PATCH',
                body: { value: String(value) },
            });
            if (!res?.success) throw new Error(res?.error || 'Save failed');
        } catch (err) {
            alert(`Failed to save setting: ${err.message}`);
        }
    }

    // ── Wire: Maintenance Mode toggle ───────────────────────────────────────────
    document.getElementById('toggle_maintenance_mode').addEventListener('change', async function () {
        const on = this.checked;
        const label = this.closest('label');
        const card  = tableWrap.querySelector('.as-card--maintenance');
        label.classList.toggle('as-toggle--on', on);
        card.classList.toggle('as-card--maintenance-on', on);
        document.getElementById('maintenanceExtra').style.display = on ? '' : 'none';
        await updateSetting('maintenance_mode', on);
    });

    // ── Wire: Save maintenance message ──────────────────────────────────────────
    document.getElementById('saveMsgBtn').addEventListener('click', async function () {
        const msg = document.getElementById('maintenanceMsg').value.trim();
        this.disabled = true;
        this.textContent = 'Saving…';
        await updateSetting('maintenance_message', msg || 'We are currently performing maintenance. Please check back soon.');
        this.textContent = 'Save Message';
        this.disabled = false;
        const saved = document.getElementById('msgSavedLabel');
        saved.style.display = 'inline';
        setTimeout(() => { saved.style.display = 'none'; }, 2500);
    });

    // ── Wire: Feature toggles ───────────────────────────────────────────────────
    document.getElementById('toggle_feature_leave_request').addEventListener('change', async function () {
        this.closest('label').classList.toggle('as-toggle--on', this.checked);
        await updateSetting('feature_leave_request', this.checked);
    });

    document.getElementById('toggle_feature_find_driver').addEventListener('change', async function () {
        this.closest('label').classList.toggle('as-toggle--on', this.checked);
        await updateSetting('feature_find_driver', this.checked);
    });

    document.getElementById('toggle_feature_vehicle_reminders').addEventListener('change', async function () {
        this.closest('label').classList.toggle('as-toggle--on', this.checked);
        await updateSetting('feature_vehicle_reminders', this.checked);
    });

    document.getElementById('toggle_feature_car_leads').addEventListener('change', async function () {
        this.closest('label').classList.toggle('as-toggle--on', this.checked);
        await updateSetting('feature_car_leads', this.checked);
    });

    for (const { key } of AD_SWITCHES) {
        document.getElementById(`toggle_${key}`).addEventListener('change', async function () {
            this.closest('label').classList.toggle('as-toggle--on', this.checked);
            await updateSetting(key, this.checked);
        });
    }

    // ── Wire: Minimum required version (per platform) ───────────────────────────
    function wireMinVersionInput(platform, settingKey) {
        const btn = document.getElementById(`saveMinVersion${platform}Btn`);
        btn.addEventListener('click', async function () {
            const raw = document.getElementById(`minVersion${platform}Input`).value.trim();
            // Basic format validation
            if (raw && !/^\d+\.\d+\.\d+$/.test(raw)) {
                alert('Invalid format. Use X.Y.Z (e.g. 1.0.13)');
                return;
            }
            this.disabled = true;
            this.textContent = 'Saving…';
            await updateSetting(settingKey, raw);
            this.textContent = 'Save';
            this.disabled = false;
            const saved = document.getElementById(`minVersion${platform}Saved`);
            saved.style.display = 'inline';
            setTimeout(() => { saved.style.display = 'none'; }, 2500);
        });
    }
    wireMinVersionInput('Android', 'min_version_android');
    wireMinVersionInput('Ios', 'min_version_ios');

};
