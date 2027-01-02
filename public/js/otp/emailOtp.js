const RESEND_WAIT_SECS = 30;

export function initEmailOtp({
    emailInput,
    sendBtn,
    otpInputs,
    statusEl,
    onVerified,
    DEV_MODE = false
}) {
    let verified = false;
    let verifying = false;
    let resendTimer = null;

    const inputs = Array.from(otpInputs);
    const otpBox = document.getElementById("gate-otp-box");
    const otpTarget = document.getElementById("otpTarget");
    const otpTimerEl = document.getElementById("otpTimer");
    const resendBtn = document.getElementById("resendOtpBtn");
    const changeEmailBtn = document.getElementById("changeEmailBtn");
    const emailErrorEl = document.getElementById("gate-email-error");

    /* =====================================
       RESET (back to typing an email)
    ===================================== */
    function resetOtp() {
        verified = false;
        clearInterval(resendTimer);
        statusEl.textContent = "";
        emailErrorEl.textContent = "";
        emailInput.readOnly = false;
        sendBtn.disabled = false;
        sendBtn.textContent = "Send Verification Code";
        clearCode();
        otpBox.style.display = "none";
    }

    function clearCode() {
        inputs.forEach(i => (i.value = ""));
    }

    function startResendCountdown() {
        let left = RESEND_WAIT_SECS;
        clearInterval(resendTimer);
        resendBtn.disabled = true;
        otpTimerEl.textContent = `Resend in ${left}s`;
        resendTimer = setInterval(() => {
            left--;
            otpTimerEl.textContent = left > 0 ? `Resend in ${left}s` : "";
            if (left <= 0) {
                clearInterval(resendTimer);
                resendBtn.disabled = false;
            }
        }, 1000);
    }

    /* =====================================
       SEND OTP
    ===================================== */
    // Returns an error message, or null once the code is on its way.
    async function requestCode(email) {
        if (DEV_MODE) return null;
        try {
            const res = await fetch("/api/enquiries/send-email-otp", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ email })
            });
            const data = await res.json();
            return data.success ? null : data.message || "Could not send the code. Please try again.";
        } catch (err) {
            console.error(err);
            return "Could not send the code. Please check your internet connection and try again.";
        }
    }

    async function sendOtp() {
        if (sendBtn.disabled) return;
        const email = emailInput.value.trim();
        emailErrorEl.textContent = "";

        if (!/^\S+@\S+\.\S+$/.test(email)) {
            emailErrorEl.textContent = "Please enter a valid email address.";
            emailInput.focus();
            return;
        }

        emailInput.readOnly = true;
        sendBtn.disabled = true;
        sendBtn.textContent = "Sending...";

        const error = await requestCode(email);
        if (error) {
            resetOtp();
            emailErrorEl.textContent = error;
            return;
        }

        sendBtn.textContent = "Code Sent";
        otpTarget.textContent = email;
        statusEl.textContent = DEV_MODE ? "DEV MODE: Enter any 4 digits" : "";
        otpBox.style.display = "block";
        clearCode();
        inputs[0].focus();
        startResendCountdown();
    }

    async function resendOtp() {
        resendBtn.disabled = true;
        statusEl.textContent = "Sending a new code...";
        const error = await requestCode(emailInput.value.trim());
        statusEl.textContent = error || "New code sent. Please use the latest one.";
        if (!error) {
            clearCode();
            inputs[0].focus();
        }
        startResendCountdown();
    }

    /* =====================================
       VERIFY OTP
    ===================================== */
    async function verifyOtp() {
        if (verified || verifying) return;

        const otp = inputs.map(i => i.value).join("");
        if (otp.length !== inputs.length) return;

        const email = emailInput.value.trim();
        verifying = true;
        statusEl.textContent = "Checking...";

        try {
            let data = { success: true };
            if (!DEV_MODE) {
                const res = await fetch("/api/enquiries/verify-email-otp", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ email, otp })
                });
                data = await res.json();
            }

            if (data.success) {
                verified = true;
                statusEl.textContent = "Email verified ✅";
                onVerified(email);
            } else {
                statusEl.textContent = "That code is wrong or has expired. Please try again.";
                clearCode();
                inputs[0].focus();
            }
        } catch (err) {
            console.error(err);
            statusEl.textContent = "Could not check the code. Please check your internet connection and try again.";
            clearCode();
            inputs[0].focus();
        } finally {
            verifying = false;
        }
    }

    /* =====================================
       EVENTS
    ===================================== */
    sendBtn.addEventListener("click", sendOtp);
    resendBtn.addEventListener("click", resendOtp);
    changeEmailBtn.addEventListener("click", () => {
        resetOtp();
        emailInput.focus();
    });
    emailInput.addEventListener("keydown", e => {
        if (e.key === "Enter") sendOtp();
    });

    // Spread typed, pasted or auto-filled digits over the boxes
    function fillFrom(index, text) {
        const digits = text.replace(/\D/g, "").slice(0, inputs.length - index);
        inputs[index].value = "";
        [...digits].forEach((d, i) => (inputs[index + i].value = d));
        if (digits) inputs[Math.min(index + digits.length, inputs.length - 1)].focus();
        verifyOtp();
    }

    inputs.forEach((input, index) => {
        input.addEventListener("input", () => fillFrom(index, input.value));

        input.addEventListener("paste", e => {
            e.preventDefault();
            fillFrom(index, e.clipboardData.getData("text"));
        });

        input.addEventListener("focus", () => input.select());

        input.addEventListener("keydown", e => {
            if (e.key === "Backspace" && !input.value && index > 0) {
                e.preventDefault();
                inputs[index - 1].value = "";
                inputs[index - 1].focus();
            }
        });
    });

    return { resetOtp };
}

document.addEventListener("submit", e => {
    e.preventDefault();
});
