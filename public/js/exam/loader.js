import { state } from "./state.js";
import { dom } from "./dom.js";
import { renderQuestion, renderLoadError, renderLoading, updateLiveScore } from "./render.js";
import { startTimer } from "./timer.js";

const MOCK_QUESTIONS = 15;

export async function fetchQuestions(language) {
    const res = await fetch(`/api/questions?lang=${language}`);
    const data = await res.json();
    if (!res.ok || !Array.isArray(data) || !data.length) {
        throw new Error("Questions API did not return any questions");
    }
    return data;
}

function shuffle(list) {
    const out = [...list];
    for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
}

const toQuestion = q => ({
    qNumber: q.Q_NUMBER,
    question: q.QUESTION.replace(/\n/g, " "),
    options: [q.OPTION1, q.OPTION2, q.OPTION3],
    answer: Number(q.ANSWER) - 1,
    image: q.IMAGE ? `/images/questions/${q.IMAGE}` : null
});

// Saved answers are 0-based, but the mobile app used to save them 1-based.
// Repair the ones that are clearly off so a right answer never shows as wrong.
function savedAnswer(prev, answer) {
    if (Number(prev.is_correct)) return answer;
    const saved = Number(prev.selected_answer);
    return saved === answer || saved > 2 ? saved - 1 : saved;
}

export async function loadQuestions({ fresh = false } = {}) {
    const runId = state.runId;
    renderLoading();

    try {
        const data = await fetchQuestions(state.language);
        if (runId !== state.runId) return;

        const questions = state.mode === "mock"
            ? shuffle(data).slice(0, MOCK_QUESTIONS).map(toQuestion)
            // Practice: keep stable order (no shuffle)
            : data.filter(q => q.CATEGORY === state.selectedCategory).map(toQuestion);
        const userAnswers = Array(questions.length).fill(null);
        let startAt = 0;

        // For practice mode: load saved progress from server
        if (state.mode === "practice" && state.sessionUser && !fresh) {
            try {
                const progRes = await fetch(
                    `/api/exam/practice/progress?category=${encodeURIComponent(state.selectedCategory)}&language=${state.language}`
                );
                const progData = await progRes.json();
                if (runId !== state.runId) return;

                if (progData.success) {
                    state.practiceProgress = progData.progress;
                    // Pre-fill userAnswers for previously answered questions
                    questions.forEach((q, i) => {
                        const prev = progData.progress[q.qNumber];
                        if (prev) userAnswers[i] = savedAnswer(prev, q.answer);
                    });

                    // Skip to first unanswered question
                    startAt = Math.max(userAnswers.indexOf(null), 0);
                }
            } catch (err) {
                console.error("Failed to load practice progress", err);
            }
            if (runId !== state.runId) return;
        }

        state.questions = questions;
        state.userAnswers = userAnswers;
        state.currentQuestionIndex = startAt;

        dom.totalQuestionsEl.textContent = questions.length;
        updateLiveScore();
        renderQuestion();
        if (state.mode === "mock") startTimer();
    } catch (err) {
        console.error("Failed to load questions", err);
        if (runId === state.runId) renderLoadError(() => loadQuestions({ fresh }));
    }
}

// Switch the language of a test in progress: same questions, same answers, same
// position. Both question banks share numbering and option order.
export async function translateExam() {
    const { runId, language } = state;
    const data = await fetchQuestions(language);
    if (runId !== state.runId || language !== state.language || !state.questions.length) return;

    const byNumber = new Map(data.map(q => [q.Q_NUMBER, q]));
    if (state.mode === "practice") {
        const twin = byNumber.get(state.questions[0].qNumber);
        if (twin) state.selectedCategory = twin.CATEGORY;
    }
    state.questions = state.questions.map(q => {
        const twin = byNumber.get(q.qNumber);
        return twin ? toQuestion(twin) : q;
    });
    renderQuestion();
}
