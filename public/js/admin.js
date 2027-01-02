import { downloadCertificate, uploadCertificate } from "./globals/certificates.js";
import { loadFilterBranches, loadFilterCars, filterData, attachFilterListeners } from "./globals/filters.js";
import { initExpiryReasonNag } from "./globals/expiryReasonNag.js";
import { renderDashboardModule } from "./Dashboard/renderDashboardModule.js";
import { renderExamsModule } from "./Exams/renderExamsModule.js";

(async () => {
    await window.CommonReady;

    loadFilterBranches();
    loadFilterCars();

    const tableWrap = document.getElementById('tableWrap');
    const searchInput = document.getElementById('searchInput');
    const addBtn = document.getElementById('addBtn');

    // Menu toggle functionality
    const menuToggle = document.getElementById('menuToggle');
    const sidebar = document.getElementById('sidebar');
    const sidebarOverlay = document.getElementById('sidebarOverlay');

    function closeSidebar() {
        sidebar?.classList.remove('open');
        menuToggle?.classList.remove('active');
        sidebarOverlay?.classList.remove('active');
    }

    function openSidebar() {
        sidebar?.classList.add('open');
        menuToggle?.classList.add('active');
        if (window.innerWidth < 1024) {
            sidebarOverlay?.classList.add('active');
        }
    }

    if (menuToggle && sidebar) {
        menuToggle.addEventListener('click', (e) => {
            e.stopPropagation();
            if (sidebar.classList.contains('open')) {
                closeSidebar();
            } else {
                openSidebar();
            }
        });

        // Close sidebar when clicking on overlay
        sidebarOverlay?.addEventListener('click', closeSidebar);

        // Close sidebar when clicking on a menu item
        sidebar.addEventListener('click', (e) => {
            if (e.target.tagName === 'LI' && window.innerWidth < 1024) {
                closeSidebar();
            }
        });

        // Handle window resize
        window.addEventListener('resize', () => {
            if (window.innerWidth >= 1024) {
                closeSidebar();
            }
        });
    }

    const urlParams = new URLSearchParams(window.location.search);
    let currentTab = urlParams.get('tab') || 'dashboard';
    document.querySelectorAll('.sidebar li').forEach(li => {
        li.classList.toggle('active', li.dataset.section === currentTab);
    });

    // Pending schedule-request count on the sidebar nav item — visible from any
    // section (including right after login), refreshed periodically and again
    // right after an admin approves/rejects/reverts one (see
    // renderScheduleRequestsModule.js) so it never lags behind an action taken
    // in the same session.
    async function refreshScheduleRequestsBadge() {
        try {
            const r = await window.api('/api/admin/schedule-requests?status=Pending');
            const cnt = (r.requests || []).length;
            const badge = document.getElementById('scheduleRequestsPendingBadge');
            if (!badge) return;
            if (cnt > 0) {
                badge.textContent = cnt > 99 ? '99+' : cnt;
                badge.style.display = 'inline';
            } else {
                badge.style.display = 'none';
            }
        } catch (_) {}
    }
    window.refreshScheduleRequestsBadge = refreshScheduleRequestsBadge;
    refreshScheduleRequestsBadge();
    setInterval(refreshScheduleRequestsBadge, 60000);

    // Open/active driver-hire request count on its sidebar nav item — same
    // lifecycle as the schedule-requests badge above.
    async function refreshDriverHireBadge() {
        try {
            const r = await window.api('/api/admin/driver-hire-requests/pending-count');
            const cnt = r?.count || 0;
            const badge = document.getElementById('driverHirePendingBadge');
            if (!badge) return;
            if (cnt > 0) {
                badge.textContent = cnt > 99 ? '99+' : cnt;
                badge.style.display = 'inline';
            } else {
                badge.style.display = 'none';
            }
        } catch (_) {}
    }
    window.refreshDriverHireBadge = refreshDriverHireBadge;
    refreshDriverHireBadge();
    setInterval(refreshDriverHireBadge, 60000);

    // Open/in-review complaint count on its sidebar nav item — same lifecycle
    // as the schedule-requests and driver-hire badges above.
    async function refreshComplaintsBadge() {
        try {
            const r = await window.api('/api/admin/complaints/pending-count');
            const cnt = r?.count || 0;
            const badge = document.getElementById('complaintsPendingBadge');
            if (!badge) return;
            if (cnt > 0) {
                badge.textContent = cnt > 99 ? '99+' : cnt;
                badge.style.display = 'inline';
            } else {
                badge.style.display = 'none';
            }
        } catch (_) {}
    }
    window.refreshComplaintsBadge = refreshComplaintsBadge;
    refreshComplaintsBadge();
    setInterval(refreshComplaintsBadge, 60000);

    // Bookings waiting for a bill number (All Bookings sidebar badge).
    window.refreshBookingApprovalsBadge?.();
    setInterval(() => window.refreshBookingApprovalsBadge?.(), 60000);

    // Staff attendance alarm banner (missed clock-in / clock-out).
    window.startStaffAlarmBanner?.();

    let lastSearch = '';

    const MS_PER_DAY = 1000 * 60 * 60 * 24;

    function showLoading() {
        tableWrap.innerHTML = `<div class="loading-overlay">Loading...</div>`;
    }

    function hideLoading() {
        const overlay = tableWrap.querySelector('.loading-overlay');
        if (overlay) overlay.remove();
    }

    function formatDate(dateStr) {
        if (!dateStr) return '-';
        const d = new Date(dateStr);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
    }

    function filterUpcoming(bookings) {
        const today = new Date(); 
        today.setHours(0,0,0,0);

        return bookings.filter(b => {
            if (!b.starting_from) return false;
            if (b.attendance_fulfilled) return false;
            if (b.attendance_status !== "Active") return false;

            const start = new Date(b.starting_from); 
            start.setHours(0,0,0,0);
            const diffDays = (today - start) / MS_PER_DAY;
            return diffDays >= 0 && diffDays <= 30;
        });
    }


    
    const tabRenderers = {
        dashboard: async () => {
            showLoading();
            try {
                if (typeof renderDashboardModule !== "function") {
                    tableWrap.innerHTML = '<div class="error">Dashboard module not loaded</div>';
                    return;
                }
                const renderer = renderDashboardModule(tableWrap);
                await renderer();
            } finally {
                hideLoading();
            }
        },
        bookings: async (page = 1) => {
            showLoading();
            try {
                const filterBranch = document.getElementById('filterBranch');
                const filterStatus = document.getElementById('filterStatus');
                const filterPending = document.getElementById('filterPending');
                const filterCar = document.getElementById('filterCar');
                const params = new URLSearchParams({ page, limit: 50 });
                if (lastSearch) params.set('search', lastSearch);
                if (filterBranch?.value) params.set('branch', filterBranch.value);
                if (filterStatus?.value) params.set('status', filterStatus.value);
                if (filterPending?.value) params.set('pending', filterPending.value);
                if (filterCar?.value) params.set('car', filterCar.value);

                const res = await window.api(`/api/bookings?${params}`);
                if (!res.success) throw new Error(res.error || 'Failed to fetch bookings');

                const rows = res.bookings;
                const total = res.total || 0;
                const limit = res.limit || 50;
                const totalPages = Math.ceil(total / limit);

                // Bookings waiting for a bill number sit above the main table.
                const loadApprovals = () => {
                    const wrap = document.getElementById('bookingApprovalsWrap');
                    if (wrap && window.renderBookingApprovals) {
                        window.renderBookingApprovals(wrap, () => tabRenderers.bookings(page));
                    }
                };

                if (!rows.length) {
                    tableWrap.innerHTML = '<div id="bookingApprovalsWrap"></div><div class="empty">No bookings found</div>';
                    loadApprovals();
                    return;
                }

                const scrollTop = window.scrollY || document.documentElement.scrollTop;

                const tableHtml = `
                    <table class="bookings-table">
                        <thead>
                            <tr>
                                <th>ID</th>
                                <th>Bill No.</th>
                                <th>Name</th>
                                <th>Car</th>
                                <th>Instructor</th>
                                <th>Branch</th>
                                <th>Attendance</th>
                                <th>Status</th>
                                <th>Total Fees</th>
                                <th>Starting From</th>
                                <th>Certificate</th>
                                <th>Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${rows.map(b => `
                                <tr id="booking-${b.id}">
                                    <td>${b.id}</td>
                                    <td>${b.bill_no ?? '-'}${b.bill_no != null && b.bill_branch ? `<br><small style="color:#6b7280">${b.bill_branch}</small>` : ''}</td>
                                    <td>
                                        <a href="details.html?id=${b.id}" class="customer-link">
                                            ${b.customer_name || '-'}
                                        </a>
                                    </td>
                                    <td>${b.car_name || '-'}</td>
                                    <td>${b.instructor_name || '-'}</td>
                                    <td>${b.branch || '-'}</td>
                                    <td>${b.present_days || 0}/${b.training_days || '-'}</td>
                                    <td class="status-${(b.attendance_status || '').toLowerCase()}">${b.attendance_status || '-'}</td>
                                    <td>
                                        ${b.advance || 0}/${b.total_fees || 0}
                                        ${Math.round((parseFloat(b.total_fees || 0) - parseFloat(b.advance || 0)) * 100) / 100 > 0
                                            ? `<span class="pending-badge">₹${Math.round((parseFloat(b.total_fees || 0) - parseFloat(b.advance || 0)) * 100) / 100} due</span>`
                                            : ''}
                                    </td>
                                    <td>${b.starting_from ? formatDate(b.starting_from) : '-'}</td>
                                    <td>
                                        ${
                                            b.certificate_url && b.certificate_url !== "null"
                                                ? `<a class="btn download-cert" data-id="${b.id}">Download</a>`
                                                : b.attendance_status === "Completed"
                                                    ? `<span class="missing">Missing...</span>`
                                                    : `<button class="btn upload" data-id="${b.id}">Upload</button>`
                                        }
                                    </td>
                                    <td>
                                        <button class="btn delete" data-id="${b.id}">Delete</button>
                                    </td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>
                `;

                const paginationHtml = totalPages > 1
                    ? `<div class="pagination-bar">
                        <button class="pg-btn" data-page="${page - 1}" ${page <= 1 ? 'disabled' : ''}>← Prev</button>
                        <span class="pg-info">Page ${page} of ${totalPages} (${total} total)</span>
                        <button class="pg-btn" data-page="${page + 1}" ${page >= totalPages ? 'disabled' : ''}>Next →</button>
                       </div>`
                    : `<div class="pg-info-only">Showing ${rows.length} of ${total} booking${total !== 1 ? 's' : ''}</div>`;

                tableWrap.innerHTML = '<div id="bookingApprovalsWrap"></div>' + tableHtml + paginationHtml;
                loadApprovals();
                window.scrollTo(0, scrollTop);

                tableWrap.querySelectorAll('.pg-btn').forEach(btn => {
                    btn.addEventListener('click', () => {
                        const p = parseInt(btn.dataset.page);
                        if (p >= 1 && p <= totalPages) tabRenderers.bookings(p);
                    });
                });
            } catch (err) {
                console.error(err);
                tableWrap.innerHTML = `<div class="error">${err.message}</div>`;
            } finally {
                hideLoading();
            }
        },
        instructors: async () => {
            showLoading();
            try {
                if (typeof window.renderInstructorsModule !== "function") {
                    tableWrap.innerHTML = '<div class="error">Instructors module not loaded</div>';
                    return;
                }
                const renderer = window.renderInstructorsModule(tableWrap, tabRenderers, currentTab);
                await renderer();
            } finally {
                hideLoading();
            }
        },
        cars: async () => {
            showLoading();
            try {
                if (typeof window.renderCarsModule !== "function") {
                    tableWrap.innerHTML = '<div class="error">Cars module not loaded</div>';
                    return;
                }
                await window.renderCarsModule(tableWrap, tabRenderers, currentTab)();
            } finally {
                hideLoading();
            }
        },
        branches: async () => {
            showLoading();
            try {
                if (typeof window.renderBranchesModule !== "function") {
                    tableWrap.innerHTML = '<div class="error">Branches module not loaded</div>';
                    return;
                }
                const renderer = window.renderBranchesModule(tableWrap);
                await renderer();
            } finally {
                hideLoading();
            }
        },
        schedule: async () => {
            showLoading();
            try {
                if (typeof window.renderScheduleModule !== "function") {
                    tableWrap.innerHTML = '<div class="error">Schedule module not loaded</div>';
                    return;
                }
                const renderer = window.renderScheduleModule(tableWrap);
                await renderer();
            } finally {
                hideLoading();
            }
        },
        trainingDays: async () => {
            showLoading();
            try {
                if(typeof window.renderTrainingDaysModule !== "function") {
                    tableWrap.innerHTML = '<div class="error">Training Days module not loaded</div>';
                    return;
                }
                const renderer = window.renderTrainingDaysModule(tableWrap);
                await renderer();
            } finally {
                hideLoading();
            }
        },
        enquiries: async () => {
            showLoading();
            try {
                if (typeof window.renderEnquiryModule !== "function") {
                    tableWrap.innerHTML = '<div class="error">Enquiries module not loaded</div>';
                    return;
                }
                await window.renderEnquiryModule(tableWrap);
            } finally {
                hideLoading();
            }
        },
        courses: async () => {
            showLoading();
            try {
                if (typeof window.renderCoursesModule !== "function") {
                    tableWrap.innerHTML = '<div class="error">Courses module not loaded</div>';
                    return;
                }
                const renderer = window.renderCoursesModule(tableWrap, tabRenderers, currentTab);
                await renderer();
            } finally {
                hideLoading();
            }
        },
        cms: async () => {
            showLoading();
            try {
                if (typeof window.renderCMSModule !== "function") {
                    tableWrap.innerHTML = '<div class="error">CMS module not loaded</div>';
                    return;
                }
                const renderer = window.renderCMSModule(tableWrap, tabRenderers, currentTab);
                await renderer();
            } finally {
                hideLoading();
            }
        },
        packages: async () => {
            showLoading();
            try {
                if (typeof window.renderPackagesModule !== "function") {
                    tableWrap.innerHTML = '<div class="error">Packages module not loaded</div>';
                    return;
                }
                const renderer = window.renderPackagesModule(tableWrap, tabRenderers, currentTab);
                await renderer();
            } finally {
                hideLoading();
            }
        },
        exams: async () => {
            showLoading();
            try {
                if (typeof renderExamsModule !== "function") {
                    tableWrap.innerHTML = '<div class="error">Exams module not loaded</div>';
                    return;
                }
                const renderer = renderExamsModule(tableWrap);
                await renderer();
            } finally {
                hideLoading();
            }
        },
        expenses: async () => {
            showLoading();
            try {
                if (typeof window.renderExpensesModule !== "function") {
                    tableWrap.innerHTML = '<div class="error">Expenses module not loaded</div>';
                    return;
                }
                await window.renderExpensesModule(tableWrap);
            } finally {
                hideLoading();
            }
        },
        tripLogs: async () => {
            showLoading();
            try {
                if (typeof window.renderTripLogsModule !== "function") {
                    tableWrap.innerHTML = '<div class="error">Trip Logs module not loaded</div>';
                    return;
                }
                await window.renderTripLogsModule(tableWrap);
            } finally {
                hideLoading();
            }
        },
        appUsage: async () => {
            showLoading();
            try {
                if (typeof window.renderAppUsageModule !== "function") {
                    tableWrap.innerHTML = '<div class="error">App Usage module not loaded</div>';
                    return;
                }
                await window.renderAppUsageModule(tableWrap);
            } finally {
                hideLoading();
            }
        },
        appUsers: async () => {
            showLoading();
            try {
                if (typeof window.renderAppUsersModule !== "function") {
                    tableWrap.innerHTML = '<div class="error">App Users module not loaded</div>';
                    return;
                }
                await window.renderAppUsersModule(tableWrap);
            } finally {
                hideLoading();
            }
        },
        appSettings: async () => {
            showLoading();
            try {
                if (typeof window.renderAppSettingsModule !== "function") {
                    tableWrap.innerHTML = '<div class="error">App Settings module not loaded</div>';
                    return;
                }
                await window.renderAppSettingsModule(tableWrap);
            } finally {
                hideLoading();
            }
        },
        complaints: async () => {
            showLoading();
            try {
                if (typeof window.renderComplaintsModule !== "function") {
                    tableWrap.innerHTML = '<div class="error">Complaints module not loaded</div>';
                    return;
                }
                await window.renderComplaintsModule(tableWrap);
            } finally {
                hideLoading();
            }
        },
        ratings: async () => {
            showLoading();
            try {
                if (typeof window.renderRatingsModule !== "function") {
                    tableWrap.innerHTML = '<div class="error">Ratings module not loaded</div>';
                    return;
                }
                await window.renderRatingsModule(tableWrap);
            } finally {
                hideLoading();
            }
        },
        inbox: async () => {
            showLoading();
            try {
                if (typeof window.renderInboxModule !== "function") {
                    tableWrap.innerHTML = '<div class="error">Inbox module not loaded</div>';
                    return;
                }
                await window.renderInboxModule(tableWrap);
            } finally {
                hideLoading();
            }
        },
        scheduleRequests: async () => {
            showLoading();
            try {
                if (typeof window.renderScheduleRequestsModule !== "function") {
                    tableWrap.innerHTML = '<div class="error">Schedule Requests module not loaded</div>';
                    return;
                }
                await window.renderScheduleRequestsModule(tableWrap)();
            } finally {
                hideLoading();
            }
        },
        driverHire: async () => {
            showLoading();
            try {
                if (typeof window.renderDriverHireModule !== "function") {
                    tableWrap.innerHTML = '<div class="error">Driver Hire module not loaded</div>';
                    return;
                }
                await window.renderDriverHireModule(tableWrap)();
            } finally {
                hideLoading();
            }
        },
        carLeads: async () => {
            showLoading();
            try {
                if (typeof window.renderCarLeadsModule !== "function") {
                    tableWrap.innerHTML = '<div class="error">Car Leads module not loaded</div>';
                    return;
                }
                await window.renderCarLeadsModule(tableWrap);
            } finally {
                hideLoading();
            }
        },
        whatsapp: async () => {
            showLoading();
            try {
                if (typeof window.renderWhatsAppModule !== "function") {
                    tableWrap.innerHTML = '<div class="error">WhatsApp module not loaded</div>';
                    return;
                }
                await window.renderWhatsAppModule(tableWrap);
            } finally {
                hideLoading();
            }
        },
    };

    attachFilterListeners(tabRenderers, () => currentTab);


    async function switchTab(tab) {
        currentTab = tab;

        const filterBar = document.getElementById('filterBar');

        if (filterBar) {
            if (tab === 'bookings') {
                filterBar.classList.remove('hidden');
            } else {
                filterBar.classList.add('hidden');
            }
        }

        if (tab === 'schedule' || tab === 'enquiries' || tab === 'dashboard' || tab == 'cms' || tab === 'exams' || tab === 'expenses' || tab === 'tripLogs' || tab === 'appSettings' || tab === 'complaints' || tab === 'ratings' || tab === 'inbox' || tab === 'scheduleRequests' || tab === 'driverHire' || tab === 'carLeads' || tab === 'whatsapp') {
            searchInput?.classList.add('hidden');
            addBtn?.classList.add('hidden');
        } else if (tab === 'trainingDays' || tab === 'courses' || tab === 'packages') {
            searchInput?.classList.add('hidden');
            addBtn?.classList.remove('hidden');
        } else if (tab === 'instructors') {
            searchInput?.classList.add('hidden');
            addBtn?.classList.add('hidden');
        } else if (tab === 'cars' || tab === 'branches') {
            searchInput?.classList.add('hidden');
            addBtn?.classList.remove('hidden');
        } else {
            searchInput?.classList.remove('hidden');
            addBtn?.classList.remove('hidden');
        }

        if(tabRenderers[tab]) await tabRenderers[tab]();
    }

    searchInput?.addEventListener('input', e => {
        lastSearch = e.target.value;
        if(tabRenderers[currentTab]) tabRenderers[currentTab]();
    });

    addBtn?.addEventListener("click", e => {
        e.preventDefault();
        if (currentTab === "cars") window.openCarAddModal(tabRenderers, currentTab)();
        else if (currentTab === "branches") openBranchModal(tabRenderers, currentTab)();
        else if (currentTab === "trainingDays") openTrainingDaysModal(tabRenderers, currentTab);
        else if (currentTab === "courses") window.openCourseAddModal(tabRenderers, currentTab)();
        else if (currentTab === "packages") window.openPackageAddModal(tabRenderers, currentTab)();
        else window.location.href = "/";
    });

    tableWrap.addEventListener('click', async e => {
        const id = e.target.dataset.id;
        if (!id) return;
        

        if (e.target.classList.contains('upload')) {
            const bookingId = e.target.dataset.id;
            uploadCertificate(bookingId, () => {
                if (tabRenderers[currentTab]) tabRenderers[currentTab]();
            });
        }

        if (e.target.classList.contains("download-cert")) {
            const bookingId = e.target.dataset.id;
            downloadCertificate(bookingId);
        }

        if (e.target.classList.contains('customer-link')) {
            e.preventDefault();
            const id = e.target.dataset.id;
            if(currentTab === 'bookings') {
                window.location.href = `details.html?id=${id}`;
            } else if(currentTab === 'upcoming') {
                const bookings = (await window.api('/api/bookings')).bookings;
                const booking = bookings.find(b => b.id == id);
                window.openAttendanceModal({ ...booking, refresh: () => tabRenderers[currentTab]() });
            }
        }
        
        if (e.target.classList.contains('delete')) {
            const pwd = prompt("Enter admin password to delete:");
            if (!pwd) return alert("Deletion cancelled");
            if (pwd !== "1234") return alert("Incorrect password!");
            const deleteApiMap = {
                bookings: '/api/bookings',
                instructors: '/api/instructors',
                cars: '/api/cars',
                branches: '/api/branches',
                trainingDays: '/api/training-days',
                courses: '/api/courses',
                packages: '/api/packages'
            };
            try {
                const res = await window.api(`${deleteApiMap[currentTab]}/${id}`, { method: "DELETE" });
                if (!res.success) return alert(res.error || "Delete failed");
                alert("Deleted successfully!");
                if (tabRenderers[currentTab]) tabRenderers[currentTab]();
            } catch (err) { console.error(err); alert("Error deleting record"); }
        }

        if(e.target.classList.contains('details') && currentTab === 'bookings') {
            window.location.href = `details.html?id=${id}`;
        }
        if(e.target.classList.contains('attendance') && currentTab === 'upcoming') {
            const bookings = (await window.api('/api/bookings')).bookings;
            const booking = bookings.find(b => b.id == id);
            window.openAttendanceModal({ ...booking, refresh: () => tabRenderers[currentTab]() });
        }
        if(e.target.classList.contains('edit-car') && currentTab === 'cars') {
            const data = {
                car_name: e.target.dataset.name || '',
                branch: e.target.dataset.branch || '', 
                car_registration_no: e.target.dataset.car_registration_no || '',
                insurance_policy_no: e.target.dataset.insurance_policy_no || '',
                insurance_company: e.target.dataset.insurance_company || '',
                insurance_issue_date: e.target.dataset.insurance_issue_date || '',
                insurance_expiry_date: e.target.dataset.insurance_expiry_date || '',
                puc_issue_date: e.target.dataset.puc_issue_date || '',
                puc_expiry_date: e.target.dataset.puc_expiry_date || ''
            };
            window.openCarEditModal(id, data, tabRenderers, currentTab)();
        }
        if(e.target.classList.contains('edit-instructor') && currentTab === 'instructors') {
            const data = {
                instructor_name: e.target.dataset.name,
                email: e.target.dataset.email,
                mobile_no: e.target.dataset.mobile,
                branch: e.target.dataset.branch,
                drivers_license: e.target.dataset.license,
                adhar_no: e.target.dataset.adhar,
                address: e.target.dataset.address,
            };
            openInstructorEditModal(id, data);
        }
        if (e.target.classList.contains('edit-branch') && currentTab === 'branches') {
            const data = {
                branch_name: e.target.dataset.name,
                city: e.target.dataset.city,
                state: e.target.dataset.state,
                mobile_no: e.target.dataset.mobile,
                email: e.target.dataset.email,
                wifi_ssid: e.target.dataset.wifi,
            };
            openBranchEditModal(id, data, tabRenderers, currentTab)();
        }
        if (e.target.classList.contains("edit-course") && currentTab === "courses") {
            const data = {
                name: e.target.dataset.name || "",
                duration: e.target.dataset.duration || "",
                fees: e.target.dataset.fees || "",
                description: e.target.dataset.description || "",
                status: e.target.dataset.status || "active"
            };
            window.openCourseEditModal(id, data, tabRenderers, currentTab)();
        }


    });
    await switchTab(currentTab);

    initExpiryReasonNag();
})();

window.addEventListener("DOMContentLoaded", () => {
    const sidebar = document.getElementById("sidebar");
    const toggleBtn = document.getElementById("sidebarToggle");

    if (!toggleBtn) return;

    toggleBtn.addEventListener("click", () => {
        sidebar.classList.toggle("active");
    });

    // Optional: close sidebar when clicking outside
    document.addEventListener("click", (e) => {
        if (!sidebar.contains(e.target) && !toggleBtn.contains(e.target)) {
            sidebar.classList.remove("active");
        }
    });
});
