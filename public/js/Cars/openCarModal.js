// ========================
// INTERNAL BRANCH FETCHER
// ========================
async function fetchBranchOptions(selected = "") {
    try {
        const res = await window.api("/api/branches");

        if (!res.success || !res.branches) {
            console.error("Failed to load branches:", res.error);
            return `<option value="">Error loading branches</option>`;
        }

        return res.branches
            .map(b => {
                const sel = b.branch_name === selected ? "selected" : "";
                return `<option value="${b.branch_name}" ${sel}>${b.branch_name}</option>`;
            })
            .join("");

    } catch (err) {
        console.error("Branch load error:", err);
        return `<option value="">Error</option>`;
    }
}


function formatDate(dateStr) {
        if (!dateStr) return '-';
        return new Date(dateStr).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}
    
// ========================
// ADD CAR MODAL
// ========================
window.openCarAddModal = function (tabRenderers, currentTab) {
    return async function () {
        try {
            if (!window.Modal) throw new Error("Modal not initialized");
            if (!window.Modal.el) window.Modal.init();

            const formHTML = `
                <h2>Add Car</h2>
                <div class="modal-content-form car-modal">
                    <label>Car Name</label>
                    <input id="car_name" type="text">

                    <label>Tag (optional)</label>
                    <input id="tag" type="text" placeholder="e.g. NEW">

                    <label>Branch</label>
                    <select id="branch"><option>Loading...</option></select>

                    <label>Registration No</label>
                    <input id="car_registration_no" type="text">

                    <label>Insurance Policy No</label>
                    <input id="insurance_policy_no" type="text">

                    <label>Insurance Company</label>
                    <input id="insurance_company" type="text">

                    <label>Insurance Issue Date</label>
                    <input id="insurance_issue_date" type="date">

                    <label>Insurance Expiry Date</label>
                    <input id="insurance_expiry_date" type="date">

                    <label>PUC Issue Date</label>
                    <input id="puc_issue_date" type="date">

                    <label>PUC Expiry Date</label>
                    <input id="puc_expiry_date" type="date">

                    <label>15 Days Price</label>
                    <input id="price_15_days" type="number" step="0.01" min="0" value="0">

                    <label>21 Days Price</label>
                    <input id="price_21_days" type="number" step="0.01" min="0" value="0">

                    <button id="saveCar" class="btn primary">Save Car</button>
                </div>
            `;

            window.Modal.setContent(formHTML);
            window.Modal.show();

            // Load branches directly
            setTimeout(async () => {
                document.getElementById("branch").innerHTML =
                    await fetchBranchOptions();
            }, 10);

            // Save handler
            document.getElementById("saveCar").onclick = async () => {
                const payload = {
                    car_name: document.getElementById("car_name").value.trim(),
                    tag: document.getElementById("tag").value.trim() || null,
                    branch: document.getElementById("branch").value.trim(),
                    car_registration_no: document.getElementById("car_registration_no").value.trim(),
                    insurance_policy_no: document.getElementById("insurance_policy_no").value.trim(),
                    insurance_company: document.getElementById("insurance_company").value.trim(),
                    insurance_issue_date: document.getElementById("insurance_issue_date").value,
                    insurance_expiry_date: document.getElementById("insurance_expiry_date").value,
                    puc_issue_date: document.getElementById("puc_issue_date").value,
                    puc_expiry_date: document.getElementById("puc_expiry_date").value,
                    price_15_days: parseFloat(document.getElementById("price_15_days").value) || 0,
                    price_21_days: parseFloat(document.getElementById("price_21_days").value) || 0
                };

                if (!payload.car_name) return alert("Car name required");

                try {
                    const res = await window.api("/api/cars", {
                        method: "POST",
                        body: JSON.stringify(payload),
                        headers: { "Content-Type": "application/json" }
                    });

                    if (!res.success) throw new Error(res.error || "Failed to add car");

                    alert("Car added successfully!");
                    window.Modal.hide();
                    tabRenderers[currentTab]?.();
                } catch (err) {
                    alert("Error: " + err.message);
                }
            };
        } catch (err) {
            console.error(err);
            alert("Error opening modal: " + err.message);
        }
    };
};


// ========================
// RESET CAR METER MODAL
// ========================
window.openCarMeterModal = function (id, carName, tabRenderers, currentTab) {
    return async function () {
        try {
            if (!window.Modal) throw new Error("Modal not initialized");
            if (!window.Modal.el) window.Modal.init();

            const nfmt = n => Number(n || 0).toLocaleString('en-IN');

            window.Modal.setContent(`<h2>Car Meter — ${carName || ''}</h2>
                <div class="modal-content-form"><p>Loading…</p></div>`);
            window.Modal.show();

            const res = await window.api(`/api/cars/${id}/meter`);
            if (!res.success) throw new Error(res.error || "Failed to load meter");

            const resets = res.resets || [];
            const resetsHTML = resets.length
                ? `<ul style="margin:6px 0 0; padding-left:18px;">${resets.map(r => {
                        const when = new Date(r.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
                        return `<li>${nfmt(r.reading)} km &middot; ${when}${r.note ? ` &middot; ${r.note}` : ''}</li>`;
                    }).join('')}</ul>`
                : `<p style="color:#6b7280; margin:6px 0 0;">No resets recorded yet.</p>`;

            window.Modal.setContent(`
                <h2>Car Meter — ${carName || ''}</h2>
                <div class="modal-content-form car-modal">
                    <p><strong>Current meter:</strong> ${nfmt(res.current_meter)} km<br>
                       <span style="color:#6b7280; font-size:13px;">
                       The next start / end reading an instructor enters for this car
                       must be at least this value.</span></p>

                    <label>New meter reading (km)</label>
                    <input id="meter_reading" type="number" min="0" step="1" value="${res.current_meter || 0}">

                    <label>Reason (optional)</label>
                    <input id="meter_note" type="text" maxlength="255"
                        placeholder="e.g. wrong reading entered, odometer replaced">

                    <p style="color:#b45309; font-size:13px; margin:8px 0 0;">
                        This sets a new baseline for the car. Trip readings recorded before
                        now are ignored for the minimum-reading check from here on.
                    </p>

                    <button id="saveMeter" class="btn primary">Reset Meter</button>

                    <h3 style="margin:18px 0 0;">Recent resets</h3>
                    ${resetsHTML}
                </div>
            `);

            document.getElementById("saveMeter").onclick = async () => {
                const reading = parseInt(document.getElementById("meter_reading").value, 10);
                const note = document.getElementById("meter_note").value.trim();
                if (!Number.isInteger(reading) || reading < 0) {
                    return alert("Enter a valid meter reading (a whole number, 0 or more).");
                }
                if (!confirm(`Set ${carName || 'this car'}'s meter baseline to ${reading.toLocaleString('en-IN')} km?`)) return;
                try {
                    const r = await window.api(`/api/cars/${id}/meter/reset`, {
                        method: "POST",
                        body: JSON.stringify({ reading, note }),
                        headers: { "Content-Type": "application/json" }
                    });
                    if (!r.success) throw new Error(r.error || "Failed to reset meter");
                    alert(`Meter reset. New baseline: ${Number(r.current_meter).toLocaleString('en-IN')} km`);
                    window.Modal.hide();
                    tabRenderers?.[currentTab]?.();
                } catch (err) {
                    alert("Error: " + err.message);
                }
            };
        } catch (err) {
            console.error(err);
            alert("Error opening meter modal: " + err.message);
        }
    };
};


// ========================
// EDIT CAR MODAL
// ========================
window.openCarEditModal = function (id, data, tabRenderers, currentTab) {
    return async function () {
        try {
            if (!window.Modal) throw new Error("Modal not initialized");
            if (!window.Modal.el) window.Modal.init();

            const formHTML = `
                <h2>Edit Car</h2>
                <div class="modal-content-form car-modal">
                    <label>Car Name</label>
                    <input id="car_name" type="text" value="${data.car_name || ''}">

                    <label>Tag (optional)</label>
                    <input id="tag" type="text" value="${data.tag || ''}" placeholder="e.g. NEW ARRIVAL">

                    <label>Branch</label>
                    <select id="branch"><option>Loading...</option></select>

                    <label>Registration No</label>
                    <input id="car_registration_no" type="text" value="${data.car_registration_no || ''}">

                    <label>Insurance Policy No</label>
                    <input id="insurance_policy_no" type="text" value="${data.insurance_policy_no || ''}">

                    <label>Insurance Company</label>
                    <input id="insurance_company" type="text" value="${data.insurance_company || ''}">

                    <label>Insurance Issue Date</label>
                    <input id="insurance_issue_date" type="date" value="${formatDate(data.insurance_issue_date)}">

                    <label>Insurance Expiry Date</label>
                    <input id="insurance_expiry_date" type="date" value="${formatDate(data.insurance_expiry_date)}">

                    <label>PUC Issue Date</label>
                    <input id="puc_issue_date" type="date" value="${formatDate(data.puc_issue_date)}">

                    <label>PUC Expiry Date</label>
                    <input id="puc_expiry_date" type="date" value="${formatDate(data.puc_expiry_date)}">

                    <label>15 Days Price</label>
                    <input id="price_15_days" type="number" step="0.01" min="0"
                        value="${data.price_15_days ?? 0}">

                    <label>21 Days Price</label>
                    <input id="price_21_days" type="number" step="0.01" min="0"
                        value="${data.price_21_days ?? 0}">

                    <button id="saveCar" class="btn primary">Save Changes</button>
                </div>
            `;

            window.Modal.setContent(formHTML);
            window.Modal.show();

            // Load branches directly
            setTimeout(async () => {
                document.getElementById("branch").innerHTML =
                    await fetchBranchOptions(data.branch);
            }, 10);

            // Save handler
            document.getElementById("saveCar").onclick = async () => {
                const payload = {
                    car_name: document.getElementById("car_name").value.trim(),
                    tag: document.getElementById("tag").value.trim() || null,
                    branch: document.getElementById("branch").value.trim(),
                    car_registration_no: document.getElementById("car_registration_no").value.trim(),
                    insurance_policy_no: document.getElementById("insurance_policy_no").value.trim(),
                    insurance_company: document.getElementById("insurance_company").value.trim(),
                    insurance_issue_date: document.getElementById("insurance_issue_date").value,
                    insurance_expiry_date: document.getElementById("insurance_expiry_date").value,
                    puc_issue_date: document.getElementById("puc_issue_date").value,
                    puc_expiry_date: document.getElementById("puc_expiry_date").value,
                    price_15_days: parseFloat(document.getElementById("price_15_days").value) || 0,
                    price_21_days: parseFloat(document.getElementById("price_21_days").value) || 0
                };

                try {
                    const res = await window.api(`/api/cars/${id}`, {
                        method: "PUT",
                        body: JSON.stringify(payload),
                        headers: { "Content-Type": "application/json" }
                    });

                    if (!res.success) throw new Error(res.error || "Failed to update car");

                    alert("Car updated successfully!");
                    window.Modal.hide();
                    tabRenderers[currentTab]?.();
                } catch (err) {
                    alert("Error: " + err.message);
                }
            };
        } catch (err) {
            console.error(err);
            alert("Error opening modal: " + err.message);
        }
    };
};


// ========================
// CAR MAINTENANCE MODAL
// ========================
// Turning maintenance on asks whether to cancel the car's classes. If yes, the
// admin picks a From and To date + time, sees exactly which classes fall in
// that window, and confirms; those classes are cancelled and the students and
// instructors are notified (routes/classCancellation.js).
window.openCarMaintenanceModal = function (car, tabRenderers, currentTab) {
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const pad = n => String(n).padStart(2, '0');
    const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const hm = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const dmy = s => s.split('-').reverse().join('/');
    const t12 = t => { const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}:${pad(m)} ${h < 12 ? 'AM' : 'PM'}`; };
    const carName = esc(car.car_name);
    const refresh = () => tabRenderers?.[currentTab]?.();

    async function patch(body) {
        const r = await window.api(`/api/cars/${car.id}/maintenance`, {
            method: "PATCH",
            body: JSON.stringify(body),
            headers: { "Content-Type": "application/json" }
        });
        if (!r.success) throw new Error(r.error || "Failed to update maintenance");
        return r;
    }

    // Step 1: cancel classes and inform customers — yes / no
    function askCancel() {
        window.Modal.setContent(`
            <h2>Maintenance — ${carName}</h2>
            <div class="modal-content-form car-modal">
                <p style="font-size:16px; margin-top:0;">
                    Do you want to <strong>cancel this car's scheduled classes</strong> and inform the customers?
                </p>
                <p style="color:#6b7280; font-size:13px; margin:0 0 12px;">
                    Yes: you'll pick the From and To date and time, and see the classes before anything is cancelled.<br>
                    No: the car is only marked as in maintenance. No classes are changed.
                </p>
                <div style="display:flex; gap:10px;">
                    <button id="maintYes" class="btn primary">Yes, cancel classes</button>
                    <button id="maintNo" class="btn">No, just mark maintenance</button>
                </div>
            </div>
        `);
        window.Modal.show();
        document.getElementById("maintYes").onclick = () => pickWindow();
        document.getElementById("maintNo").onclick = async () => {
            try {
                await patch({ maintenance: true, cancel_classes: false });
                window.Modal.hide();
                refresh();
            } catch (err) { alert("Error: " + err.message); }
        };
    }

    // Step 2: From / To date and time
    function pickWindow(prev) {
        const now = new Date();
        now.setMinutes(Math.floor(now.getMinutes() / 15) * 15, 0, 0);
        const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
        const v = prev || { fromDate: ymd(now), fromTime: hm(now), toDate: ymd(tomorrow), toTime: hm(tomorrow) };
        window.Modal.setContent(`
            <h2>Maintenance — ${carName}</h2>
            <div class="modal-content-form car-modal">
                <p style="margin-top:0;">Classes of this car between these times will be cancelled.</p>
                <label>From</label>
                <div style="display:flex; gap:8px;">
                    <input id="maintFromDate" type="date" value="${v.fromDate}" style="flex:1;">
                    <input id="maintFromTime" type="time" value="${v.fromTime}" style="flex:1;">
                </div>
                <label>To</label>
                <div style="display:flex; gap:8px;">
                    <input id="maintToDate" type="date" value="${v.toDate}" style="flex:1;">
                    <input id="maintToTime" type="time" value="${v.toTime}" style="flex:1;">
                </div>
                <p id="maintWindowText" style="color:#6b7280; font-size:13px; margin:8px 0 0;"></p>
                <div style="display:flex; gap:10px; margin-top:12px;">
                    <button id="maintBack" class="btn">Back</button>
                    <button id="maintCheck" class="btn primary">Show classes</button>
                </div>
            </div>
        `);
        const read = () => ({
            fromDate: document.getElementById("maintFromDate").value,
            fromTime: document.getElementById("maintFromTime").value,
            toDate: document.getElementById("maintToDate").value,
            toTime: document.getElementById("maintToTime").value,
        });
        const describe = () => {
            const w = read();
            document.getElementById("maintWindowText").textContent = (w.fromDate && w.fromTime && w.toDate && w.toTime)
                ? `${t12(w.fromTime)} ${dmy(w.fromDate)}  →  ${t12(w.toTime)} ${dmy(w.toDate)}`
                : '';
        };
        ["maintFromDate", "maintFromTime", "maintToDate", "maintToTime"].forEach(id =>
            document.getElementById(id).addEventListener("input", describe));
        describe();
        document.getElementById("maintBack").onclick = () => askCancel();
        document.getElementById("maintCheck").onclick = async () => {
            const w = read();
            if (!w.fromDate || !w.fromTime || !w.toDate || !w.toTime) return alert("Pick both dates and both times.");
            const from = `${w.fromDate}T${w.fromTime}`;
            const until = `${w.toDate}T${w.toTime}`;
            if (until <= from) return alert("The To date and time must be after the From date and time.");
            try {
                const r = await window.api(`/api/cars/${car.id}/maintenance/preview`, {
                    method: "POST",
                    body: JSON.stringify({ from, until }),
                    headers: { "Content-Type": "application/json" }
                });
                if (!r.success) throw new Error(r.error || "Failed to load classes");
                confirmCancel(w, from, until, r.classes || []);
            } catch (err) { alert("Error: " + err.message); }
        };
    }

    // Step 3: show the classes that will be cancelled, then confirm
    function confirmCancel(w, from, until, classes) {
        const windowText = `${t12(w.fromTime)} ${dmy(w.fromDate)} → ${t12(w.toTime)} ${dmy(w.toDate)}`;
        const students = new Set(classes.map(c => c.customer_name)).size;
        const rows = classes.map(c => `
            <tr>
                <td>${dmy(c.date)}</td><td>${t12(c.time)}</td>
                <td>${esc(c.customer_name)}</td><td>${esc(c.instructor_name || '-')}</td>
            </tr>`).join('');
        window.Modal.setContent(`
            <h2>Maintenance — ${carName}</h2>
            <div class="modal-content-form car-modal">
                <p style="margin-top:0;"><strong>${windowText}</strong></p>
                ${classes.length ? `
                    <p>${classes.length} class${classes.length === 1 ? '' : 'es'} (${students} customer${students === 1 ? '' : 's'}) will be cancelled.
                       Each customer gets an app notification, an email and a WhatsApp message (if set up), and each instructor gets an app notification.</p>
                    <div style="max-height:280px; overflow:auto; border:1px solid #e5e7eb; border-radius:6px;">
                        <table class="cars-table" style="margin:0;">
                            <thead><tr><th>Date</th><th>Time</th><th>Customer</th><th>Instructor</th></tr></thead>
                            <tbody>${rows}</tbody>
                        </table>
                    </div>
                ` : `<p>This car has no classes in this window. Maintenance will just be switched on until ${windowText.split('→')[1].trim()}.</p>`}
                <div style="display:flex; gap:10px; margin-top:12px;">
                    <button id="maintBack2" class="btn">Back</button>
                    <button id="maintConfirm" class="btn primary">${classes.length ? `Cancel ${classes.length} class${classes.length === 1 ? '' : 'es'} &amp; notify` : 'Turn on maintenance'}</button>
                </div>
            </div>
        `);
        document.getElementById("maintBack2").onclick = () => pickWindow(w);
        const btn = document.getElementById("maintConfirm");
        btn.onclick = async () => {
            btn.disabled = true;
            btn.textContent = "Working…";
            try {
                const r = await patch({ maintenance: true, cancel_classes: true, from, until });
                const n = r.notified || {};
                alert(r.cancelled
                    ? `${r.cancelled} class${r.cancelled === 1 ? '' : 'es'} cancelled.\n` +
                      `Customers: ${n.students || 0} · app notification: ${n.pushed || 0} · email: ${n.emailed || 0} · WhatsApp: ${n.whatsapp || 0}\n` +
                      `Instructors notified: ${n.instructors || 0}`
                    : `${car.car_name} is now in maintenance. No classes needed cancelling.`);
                window.Modal.hide();
                refresh();
            } catch (err) {
                alert("Error: " + err.message);
                btn.disabled = false;
                btn.textContent = "Try again";
            }
        };
    }

    return async function () {
        try {
            if (!window.Modal) throw new Error("Modal not initialized");
            if (!window.Modal.el) window.Modal.init();

            if (car.maintenance) {
                if (!confirm(`End maintenance for ${car.car_name}?\n\nClasses that were already cancelled stay cancelled.`)) return;
                await patch({ maintenance: false });
                refresh();
                return;
            }
            askCancel();
        } catch (err) {
            console.error(err);
            alert("Error: " + err.message);
        }
    };
};
