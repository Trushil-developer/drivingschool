export const state = {
    questions: [],
    currentQuestionIndex: 0,
    userAnswers: [],
    markedForReview: [],
    confirmed: [], // mock: answers locked in with Confirm (drives the live score)
    timerId: null,
    timeLeft: 48,
    mode: "mock",
    isVerified: false,
    selectedCategory: null,
    language: "en",
    examStartTime: null,
    examEndTime: null,
    sessionUser: null,
    activeView: 'login',
    practiceProgress: {},
    runId: 0 // changes whenever a test starts or is left; lets slow loads be ignored
};

export function resetState() {
    state.questions = [];
    state.currentQuestionIndex = 0;
    state.userAnswers = [];
    state.markedForReview = [];
    state.confirmed = [];
    state.runId++;
    state.timeLeft = 48;
    state.examStartTime = null;
    state.examEndTime = null;
    state.practiceProgress = {};
}

export const PASS_MARK = 9;

const isCorrect = i => state.userAnswers[i] === state.questions[i].answer;

// Scores always come from the answers themselves, never a running total, so
// going back, skipping or changing an answer can't make them wrong.
export function finalScore() {
    return state.questions.filter((_, i) => isCorrect(i)).length;
}

export function liveScore() {
    return state.questions.filter((_, i) => state.confirmed[i] && isCorrect(i)).length;
}

export const isUnanswered = a => a === null || a === undefined;

export function toggleMarkForReview(index) {
    const idx = state.markedForReview.indexOf(index);
    if (idx > -1) {
        state.markedForReview.splice(idx, 1);
    } else {
        state.markedForReview.push(index);
    }
}

export function isMarkedForReview(index) {
    return state.markedForReview.includes(index);
}
