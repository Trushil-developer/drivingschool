// js/exam/actions.js
import { state, toggleMarkForReview, finalScore, isUnanswered, PASS_MARK } from "./state.js";
import { dom } from "./dom.js";
import { renderQuestion, updateLiveScore, updateNavigationPanel, updateMarkForReviewBtn, updateProgressBar } from "./render.js";
import { startTimer, stopTimer } from "./timer.js";

/* ================= SELECT ANSWER ================= */
export function selectAnswer(index) {
    if (!state.questions[state.currentQuestionIndex]) return; // still loading

    // Block if already answered in practice mode
    if (
        state.mode === "practice" &&
        state.userAnswers[state.currentQuestionIndex] !== null
    ) {
        return;
    }

    state.userAnswers[state.currentQuestionIndex] = index;

    // Update selected state visually
    const options = document.querySelectorAll(".options-list li");
    options.forEach((li, i) => {
        li.classList.toggle("selected", i === index);
        const label = li.querySelector("label");
        if (label) label.classList.toggle("selected", i === index);
    });

    /* ========= PRACTICE MODE ========= */
    if (state.mode === "practice") {
        const q = state.questions[state.currentQuestionIndex];

        options.forEach((li, i) => {
            const mark = li.querySelector(".option-mark");

            li.style.pointerEvents = "none";
            li.classList.remove("correct", "wrong");
            mark.textContent = "";

            if (i === q.answer) {
                li.classList.add("correct");
                mark.textContent = "✔";
            }

            if (i === index && index !== q.answer) {
                li.classList.add("wrong");
                mark.textContent = "✖";
            }
        });

        dom.nextBtn.disabled = false;
        updateProgressBar();
        updateNavigationPanel();

        // Save practice answer to server
        if (state.sessionUser) {
            fetch("/api/exam/practice/answer", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    question_number: q.qNumber,
                    category: state.selectedCategory,
                    language: state.language,
                    selected_answer: index,
                    is_correct: index === q.answer ? 1 : 0
                })
            })
            .then(res => res.json())
            .then(data => {
                if (!data.success) console.error("Save practice answer failed:", data);
            })
            .catch(err => console.error("Failed to save practice answer", err));
        }
        return;
    }

    /* ========= MOCK MODE ========= */
    // A changed answer has to be confirmed again before the live score shows it
    state.confirmed[state.currentQuestionIndex] = false;
    updateLiveScore();
    dom.nextBtn.disabled = false;
    updateProgressBar();
    updateNavigationPanel();
}

/* ================= GO TO SPECIFIC QUESTION ================= */
export function goToQuestion(index) {
    if (index < 0 || index >= state.questions.length) return;

    if (state.mode === "mock") {
        // In mock mode, stop and restart timer when navigating
        stopTimer();
    }

    state.currentQuestionIndex = index;
    renderQuestion();

    if (state.mode === "mock") {
        startTimer();
    }
}

/* ================= PREVIOUS QUESTION ================= */
export function previousQuestion() {
    if (state.currentQuestionIndex > 0) {
        goToQuestion(state.currentQuestionIndex - 1);
    }
}

/* ================= NEXT QUESTION (without confirming) ================= */
export function nextQuestion() {
    if (state.currentQuestionIndex < state.questions.length - 1) {
        goToQuestion(state.currentQuestionIndex + 1);
    }
}

/* ================= MARK FOR REVIEW ================= */
export function markCurrentForReview() {
    toggleMarkForReview(state.currentQuestionIndex);
    updateMarkForReviewBtn();
    updateNavigationPanel();
}

/* ================= CONFIRM ANSWER ================= */
export function confirmAnswer({ timedOut = false } = {}) {
    if (!state.questions.length) return;

    if (state.mode === "practice") {
        // After the last question, go back for any that were jumped over
        const next = state.currentQuestionIndex + 1 < state.questions.length
            ? state.currentQuestionIndex + 1
            : state.userAnswers.findIndex(isUnanswered);

        if (next === -1) {
            showPracticeComplete();
        } else {
            state.currentQuestionIndex = next;
            renderQuestion();
        }
        return;
    }

    state.confirmed[state.currentQuestionIndex] = true;
    updateLiveScore();

    if (state.currentQuestionIndex + 1 < state.questions.length) {
        goToQuestion(state.currentQuestionIndex + 1);
        return;
    }

    // Last question: don't end the test over skipped ones without asking
    const firstSkipped = state.userAnswers.findIndex(isUnanswered);
    if (!timedOut && firstSkipped !== -1 && !confirmSubmit()) {
        goToQuestion(firstSkipped);
        return;
    }
    finishExam();
}

function confirmSubmit() {
    const unanswered = state.userAnswers.filter(isUnanswered).length;
    return window.confirm(unanswered > 0
        ? `You have ${unanswered} unanswered question(s). Are you sure you want to submit?`
        : "Are you sure you want to submit the exam?");
}

/* ================= SUBMIT EXAM EARLY ================= */
export function submitExamEarly() {
    if (!state.questions.length) return;
    if (confirmSubmit()) finishExam();
}

/* ================= SAVE ATTEMPT ================= */
// Start and finish calls run strictly one after another: the server closes
// whichever attempt is open, so they must never overlap.
let attemptQueue = Promise.resolve();
let attemptOpen = false;

async function postAttempt(action, body = {}) {
    const res = await fetch(`/api/exam/attempt/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
    });
    if (!res.ok) throw new Error(`Attempt ${action} failed (${res.status})`);
}

async function openAttempt() {
    await postAttempt("start");
    attemptOpen = true;
}

export function startAttempt() {
    attemptQueue = attemptQueue
        .then(openAttempt)
        .catch(err => console.error("Failed to start attempt", err)); // retried on finish
}

function saveResult(score, total) {
    const runId = state.runId;
    const box = document.getElementById("result-save-status");
    box.innerHTML = "";

    const attempt = async () => {
        if (!attemptOpen) await openAttempt();
        await postAttempt("finish", { score, total_questions: total });
        attemptOpen = false;
    };

    attemptQueue = attemptQueue.then(attempt)
        .catch(() => new Promise(r => setTimeout(r, 1500)).then(attempt))
        .catch(err => {
            console.error("Failed to save result", err);
            if (runId !== state.runId) return;
            box.innerHTML = `
                <p>Your result could not be saved to your progress.</p>
                <button type="button" id="retrySaveBtn" class="nav-action-btn">Save Again</button>
            `;
            document.getElementById("retrySaveBtn")
                .addEventListener("click", () => saveResult(score, total));
        });
}

/* ================= FINISH EXAM ================= */
function finishExam() {
    stopTimer();
    state.examEndTime = new Date();

    document.getElementById("exam-form").style.display = "none";
    document.getElementById("result-section").hidden = false;
    document.getElementById("result-section").scrollIntoView({ block: "start" });
    document.getElementById("rtoHeader").style.display = "none";
    document.getElementById("candidateBar").style.display = "none";

    // Hide navigation panel
    const navSection = document.getElementById("questionNavSection");
    if (navSection) navSection.style.display = "none";

    const score = finalScore();
    const total = state.questions.length;
    const passed = score >= PASS_MARK;

    // Calculate statistics
    const answered = state.userAnswers.filter(a => !isUnanswered(a)).length;
    const unanswered = total - answered;
    const incorrect = answered - score;
    const accuracy = answered > 0 ? Math.round((score / answered) * 100) : 0;

    // Calculate time taken
    let timeTaken = "N/A";
    if (state.examStartTime && state.examEndTime) {
        const diff = Math.floor((state.examEndTime - state.examStartTime) / 1000);
        const mins = Math.floor(diff / 60);
        const secs = diff % 60;
        timeTaken = `${mins}m ${secs}s`;
    }

    document.getElementById("final-score").textContent = score.toFixed(0);
    document.getElementById("final-total").textContent = total;
    document.getElementById("result-email").textContent = state.sessionUser?.email || "";

    document.getElementById("result-pass").classList.toggle("hidden", !passed);
    document.getElementById("result-fail").classList.toggle("hidden", passed);

    document.getElementById("result-message").textContent =
        passed
            ? "Congratulations! You have passed the LL Test"
            : "You have not passed the LL Test";

    document.getElementById("ll-footer-message").textContent =
        passed
            ? "Great work! This was a practice test — you are ready for the real test at the RTO."
            : "Please reattempt the test after preparation";

    // Render detailed stats
    const statsContainer = document.getElementById("result-stats");
    if (statsContainer) {
        statsContainer.innerHTML = `
            <div class="result-stats-grid">
                <div class="result-stat">
                    <span class="stat-label">Correct</span>
                    <span class="stat-value correct">${score.toFixed(0)}</span>
                </div>
                <div class="result-stat">
                    <span class="stat-label">Incorrect</span>
                    <span class="stat-value incorrect">${incorrect}</span>
                </div>
                <div class="result-stat">
                    <span class="stat-label">Unanswered</span>
                    <span class="stat-value unanswered">${unanswered}</span>
                </div>
                <div class="result-stat">
                    <span class="stat-label">Accuracy</span>
                    <span class="stat-value">${accuracy}%</span>
                </div>
                <div class="result-stat">
                    <span class="stat-label">Time Taken</span>
                    <span class="stat-value">${timeTaken}</span>
                </div>
                <div class="result-stat">
                    <span class="stat-label">Pass Mark</span>
                    <span class="stat-value">${PASS_MARK}/${total}</span>
                </div>
            </div>
        `;
    }

    saveResult(score, total);
}

function showPracticeComplete() {
    const total = state.questions.length;
    const correct = finalScore();
    const category = state.selectedCategory;

    document.getElementById("testSection").style.display = "none";
    document.getElementById("practiceSection").style.display = "block";
    document.getElementById("practicePicker").hidden = true;

    const panel = document.getElementById("practiceCompletePanel");
    panel.hidden = false;
    panel.innerHTML = `
        <div class="practice-complete">
            <div class="complete-icon">✅</div>
            <h2 class="practice-title">Practice Completed!</h2>
            <p class="practice-subtitle">You have completed all questions in this category.</p>

            <div class="practice-stats">
                <div class="practice-stat">
                    <span class="stat-number">${correct}</span>
                    <span class="stat-label">Correct</span>
                </div>
                <div class="practice-stat">
                    <span class="stat-number">${total - correct}</span>
                    <span class="stat-label">Incorrect</span>
                </div>
                <div class="practice-stat">
                    <span class="stat-number">${Math.round((correct / total) * 100)}%</span>
                    <span class="stat-label">Accuracy</span>
                </div>
            </div>

            <div class="practice-complete-actions">
                <button id="practiseAgainBtn" class="nav-action-btn">Practise Again</button>
                <button id="backToCategoriesBtn" class="primary-btn">Back to Practice Categories</button>
            </div>
        </div>
    `;

    // main.js owns moving between screens
    const go = (name, detail) => () => document.dispatchEvent(new CustomEvent(name, { detail }));
    document.getElementById("practiseAgainBtn").addEventListener("click", go("exam:practise-again", category));
    document.getElementById("backToCategoriesBtn").addEventListener("click", go("exam:categories"));
}

// Export for keyboard navigation
export { finishExam };
