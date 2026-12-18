// includeHTML.js
function includeHTML() {
    // common.js loads [data-include] itself and then wires up the header
    // (hamburger menu etc.). Loading the same includes here too raced with it:
    // whichever finished last replaced the header, and if that was this one the
    // menu lost its click handler (mobile menu wouldn't open). Only act on
    // pages that don't have common.js.
    if (window.CommonReady) return;
    const elements = document.querySelectorAll('[data-include]');
    elements.forEach(async el => {
        const file = el.getAttribute('data-include');
        if (file) {
            try {
                const response = await fetch(file);
                if (!response.ok) throw new Error(`Could not load ${file}`);
                const text = await response.text();
                el.innerHTML = text;
            } catch (err) {
                console.error(err);
            }
        }
    });
}

document.addEventListener("DOMContentLoaded", includeHTML);
