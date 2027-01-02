// common.js
window.CommonReady = (async () => {

    /* =====================================
       LOAD HTML INCLUDES
    ===================================== */
    async function loadHTML(selectorOrId, url) {
        try {
            const res = await fetch(url);
            if (!res.ok) throw new Error(`Failed to load ${url}`);
            const html = await res.text();

            if (selectorOrId.startsWith('#')) {
                const el = document.getElementById(selectorOrId.slice(1));
                if (el) el.innerHTML = html;
            } else {
                document.querySelectorAll(selectorOrId).forEach(el => {
                    el.innerHTML = html;
                });
            }
        } catch (err) {
            console.error(err);
        }
    }

    /* =====================================
       DATA-INCLUDE SUPPORT
    ===================================== */
    // Fetched in parallel (they don't depend on each other) — one at a time
    // cost a full round trip each before the page could start.
    const includeElements = [...document.querySelectorAll('[data-include]')];
    await Promise.all(includeElements.map(async el => {
        const file = el.getAttribute('data-include');
        if (!file) return;
        try {
            const res = await fetch(file);
            // Never inject an error page (e.g. a 404) into the layout.
            if (!res.ok) throw new Error(`Failed to load ${file} (${res.status})`);
            const html = await res.text();
            el.innerHTML = html;
        } catch (err) {
            console.error(err);
        }
    }));

    /* =====================================
       HAMBURGER MENU
    ===================================== */
    const hamburger = document.getElementById("hamburger");
    const navMenu = document.getElementById("nav-menu");
    const navOverlay = document.getElementById("navOverlay");

    function closeMenu() {
        hamburger?.classList.remove("active");
        navMenu?.classList.remove("open");
        navOverlay?.classList.remove("open");
    }

    if (hamburger && navMenu) {
        hamburger.addEventListener("click", () => {
            const isOpen = navMenu.classList.toggle("open");
            hamburger.classList.toggle("active", isOpen);
            navOverlay?.classList.toggle("open", isOpen);
        });
    }

    navOverlay?.addEventListener("click", closeMenu);
    document.getElementById("navCloseBtn")?.addEventListener("click", closeMenu);

    /* =====================================
       CLOSE MOBILE MENU ON LINK CLICK (FIX)
    ===================================== */
    document.addEventListener("click", (e) => {
        const navLink = e.target.closest(".header-nav a");
        if (!navLink) return;
        if (window.innerWidth <= 768) closeMenu();
    });

    /* =====================================
       HIGHLIGHT ACTIVE HEADER TAB
    ===================================== */
    function highlightActiveNav() {
        const currentPage =
            location.pathname.split("/").pop() || "index.html";

        document.querySelectorAll(".header-nav a").forEach(link => {
            const href = link.getAttribute("href");
            if (href === currentPage) {
                link.classList.add("active");
            }
        });
    }

    // Header loads async → wait briefly
    setTimeout(highlightActiveNav, 80);

    /* =====================================
       OPTIONAL ADMIN INCLUDES
    ===================================== */
    await loadHTML('#topbar', '/includes/topbar.html');
    await loadHTML('#sidebar', '/includes/sidebar.html');
    await loadHTML('#attendanceModalContainer', '/includes/attendance-modal.html');

    // IST Clock — runs after topbar HTML is injected into DOM
    (function startISTClock() {
        const dateEl = document.getElementById('ist-date');
        const timeEl = document.getElementById('ist-time');
        if (!dateEl || !timeEl) return;
        function tick() {
            const now = new Date();
            const opts = { timeZone: 'Asia/Kolkata' };
            dateEl.textContent = now.toLocaleDateString('en-IN', { ...opts, weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
            timeEl.textContent = now.toLocaleTimeString('en-IN', { ...opts, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true });
        }
        tick();
        setInterval(tick, 1000);
    })();

    /* =====================================
       LOGOUT
    ===================================== */
    document.getElementById('logoutBtn')?.addEventListener('click', async () => {
        const res = await fetch('/api/logout', {
            method: 'POST',
            credentials: 'same-origin'
        });
        const j = await res.json();

        if (j?.success) {
            window.location.href = 'login.html';
        } else {
            alert('Logout failed');
        }
    });

    /* =====================================
       SIDEBAR NAVIGATION (ADMIN)
    ===================================== */
    const sidebarItems = document.querySelectorAll('.sidebar li');

    const tabMapping = {
        dashboard: 'admin.html?tab=dashboard',
        bookings: 'admin.html?tab=bookings',
        instructors: 'admin.html?tab=instructors',
        branches: 'admin.html?tab=branches',
        cars: 'admin.html?tab=cars',
        schedule: 'admin.html?tab=schedule',
        trainingDays: 'admin.html?tab=trainingDays',
        enquiries: 'admin.html?tab=enquiries',
        courses: 'admin.html?tab=courses',
        packages: 'admin.html?tab=packages',
        exams: 'admin.html?tab=exams',
        appUsage: 'admin.html?tab=appUsage',
        appUsers: 'admin.html?tab=appUsers',
        cms: 'admin.html?tab=cms',
        expenses: 'admin.html?tab=expenses',
        tripLogs: 'admin.html?tab=tripLogs',
        appSettings: 'admin.html?tab=appSettings',
        complaints: 'admin.html?tab=complaints',
        ratings: 'admin.html?tab=ratings',
        inbox: 'admin.html?tab=inbox',
        scheduleRequests: 'admin.html?tab=scheduleRequests',
        driverHire: 'admin.html?tab=driverHire',
        carLeads: 'admin.html?tab=carLeads'
    };

    sidebarItems.forEach(li => {
        li.addEventListener('click', () => {
            const section = li.dataset.section;
            if (!section || !tabMapping[section]) return;
            window.location.href = tabMapping[section];
        });
    });

    /* =====================================
       API HELPER
    ===================================== */
    window.api = async function (path, opts = {}) {
        opts.headers = {
            'Content-Type': 'application/json',
            ...opts.headers
        };
        opts.credentials = 'same-origin';

        if (opts.body && typeof opts.body === 'object') {
            opts.body = JSON.stringify(opts.body);
        }

        const res = await fetch(path, opts);

        if (res.status === 401) {
            window.location.href = 'login.html';
            return { success: false, error: 'Unauthorized' };
        }

        try {
            return await res.json();
        } catch {
            return { success: false, error: `Non-JSON response (HTTP ${res.status})` };
        }
    };

})();

/* =====================================
   OPTIONAL MODAL INIT
===================================== */
window.addEventListener("DOMContentLoaded", () => {
    if (window.Modal) {
        Modal.init();
    }
});
