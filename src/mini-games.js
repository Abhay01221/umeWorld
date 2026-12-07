export const gameNames = {
  'tic-tac-toe': 'Tic-Tac-Toe',
  trivia: 'Quick Trivia',
};

export const triviaQuestions = [
  { question: 'Which planet is known as the Red Planet?', options: ['Venus', 'Mars', 'Jupiter', 'Mercury'], answer: 1 },
  { question: 'What is a shape with eight sides called?', options: ['Octagon', 'Hexagon', 'Pentagon', 'Heptagon'], answer: 0 },
  { question: 'Which is the largest ocean on Earth?', options: ['Atlantic', 'Arctic', 'Indian', 'Pacific'], answer: 3 },
  { question: 'How many legs does an adult insect have?', options: ['Four', 'Eight', 'Six', 'Ten'], answer: 2 },
  { question: 'Which instrument typically has black and white keys and pedals?', options: ['Violin', 'Flute', 'Piano', 'Trumpet'], answer: 2 },
  { question: 'What is three multiplied by seven?', options: ['21', '24', '18', '28'], answer: 0 },
  { question: 'Which animal makes honey?', options: ['Butterfly', 'Honeybee', 'Ladybug', 'Dragonfly'], answer: 1 },
  { question: 'Which direction is opposite to northeast?', options: ['Northwest', 'Southeast', 'South', 'Southwest'], answer: 3 },
  { question: 'What is the largest planet in our solar system?', options: ['Neptune', 'Saturn', 'Jupiter', 'Earth'], answer: 2 },
  { question: 'Which fruit grows on a vine?', options: ['Grape', 'Apple', 'Peach', 'Orange'], answer: 0 },
  { question: 'How many seconds are in two minutes?', options: ['100', '80', '90', '120'], answer: 3 },
  { question: 'What is the first letter of the Greek alphabet?', options: ['Beta', 'Alpha', 'Gamma', 'Delta'], answer: 1 },
];

const winningLines = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8],
  [0, 3, 6], [1, 4, 7], [2, 5, 8],
  [0, 4, 8], [2, 4, 6],
];
const roundId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const isIndex = (value, length) => Number.isInteger(value) && value >= 0 && value < length;

export function createGameInvite(game) {
  const action = { kind: 'invite', id: crypto.randomUUID(), game };
  if (game === 'trivia') {
    const choices = triviaQuestions.map((_, index) => index);
    action.questions = Array.from({ length: 3 }, () => choices.splice(Math.floor(Math.random() * choices.length), 1)[0]);
  }
  return action;
}

// Both peers apply only the actions committed by the WebRTC offerer.
export function advanceGame(state, action, player) {
  if (!action || (player !== 0 && player !== 1) || typeof action.id !== 'string' || !roundId.test(action.id)) return state;

  if (action.kind === 'invite') {
    if (state?.phase === 'pending' || state?.phase === 'playing' || state?.id === action.id) return state;
    if (typeof action.game !== 'string' || !Object.hasOwn(gameNames, action.game)) return state;
    const invitation = { id: action.id, game: action.game, inviter: player, phase: 'pending' };
    if (action.game === 'tic-tac-toe') return invitation;
    const { questions } = action;
    if (!Array.isArray(questions) || questions.length !== 3 || new Set(questions).size !== 3 ||
        !questions.every((id) => isIndex(id, triviaQuestions.length))) return state;
    return { ...invitation, questions: [...questions] };
  }

  if (!state || action.id !== state.id) return state;
  if (state.phase === 'pending') {
    if (action.kind === 'stop') return { ...state, phase: player === state.inviter ? 'canceled' : 'declined' };
    if (action.kind !== 'accept' || player === state.inviter) return state;
    return state.game === 'tic-tac-toe'
      ? { ...state, phase: 'playing', board: Array(9).fill(null), turn: state.inviter }
      : { ...state, phase: 'playing', question: 0, answers: [null, null], scores: [0, 0] };
  }
  if (state.phase !== 'playing') return state;
  if (action.kind === 'stop') return { ...state, phase: 'ended', endedBy: player };

  if (state.game === 'tic-tac-toe') {
    const { cell } = action;
    if (action.kind !== 'move' || player !== state.turn || !isIndex(cell, state.board.length) || state.board[cell] !== null) return state;
    const board = state.board.with(cell, player);
    const line = winningLines.find((positions) => positions.every((position) => board[position] === player));
    if (line) return { ...state, board, phase: 'finished', winner: player, line };
    if (board.every((mark) => mark !== null)) return { ...state, board, phase: 'finished', winner: null };
    return { ...state, board, turn: 1 - player };
  }

  if (action.question !== state.question) return state;
  if (action.kind === 'next' && state.answers.every((answer) => answer !== null)) {
    return { ...state, question: state.question + 1, answers: [null, null] };
  }
  const current = triviaQuestions[state.questions[state.question]];
  if (action.kind !== 'answer' || state.answers[player] !== null || !isIndex(action.option, current.options.length)) return state;
  const answers = state.answers.with(player, action.option);
  if (answers.includes(null)) return { ...state, answers };
  const scores = state.scores.map((score, index) => score + Number(answers[index] === current.answer));
  const phase = state.question + 1 === state.questions.length ? 'finished' : 'playing';
  return { ...state, answers, scores, phase };
}
