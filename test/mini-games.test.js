import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { advanceGame, triviaQuestions } from '../src/mini-games.js';

test('Tic-Tac-Toe requires consent and applies only legal moves for the current round', () => {
  const id = randomUUID();
  const invite = { kind: 'invite', id, game: 'tic-tac-toe' };
  let game = advanceGame(null, invite, 1);
  const play = (player, kind, fields) => advanceGame(game, { id, kind, ...fields }, player);
  assert.equal(play(1, 'accept'), game);
  assert.equal(advanceGame(game, { ...invite, id: randomUUID() }, 0), game);
  game = play(0, 'accept');
  assert.equal(play(0, 'move', { cell: 0 }), game);
  assert.equal(play(1, 'move', { cell: 0, id: randomUUID() }), game);
  game = play(1, 'move', { cell: 0 });
  assert.equal(play(0, 'move', { cell: 0 }), game);
  for (const [player, cell] of [[0, 3], [1, 1], [0, 4], [1, 2]]) {
    game = play(player, 'move', { cell });
  }
  assert.equal(game.phase, 'finished');
  assert.equal(game.winner, 1);
  assert.deepEqual(game.line, [0, 1, 2]);
  assert.equal(play(0, 'move', { cell: 5 }), game);
});

test('declining or leaving a game allows a new invitation and ignores stale actions', () => {
  const initial = { kind: 'invite', id: randomUUID(), game: 'tic-tac-toe' };
  const pending = advanceGame(null, initial, 0);
  const declined = advanceGame(pending, { id: initial.id, kind: 'stop' }, 1);
  assert.equal(declined.phase, 'declined');
  const id = randomUUID();
  const next = advanceGame(declined, { ...initial, id }, 1);
  assert.equal(advanceGame(next, { id: initial.id, kind: 'accept' }, 0), next);
  const playing = advanceGame(next, { id, kind: 'accept' }, 0);
  assert.equal(playing.phase, 'playing');
  assert.equal(advanceGame(playing, { id, kind: 'stop' }, 1).phase, 'ended');
});

test('trivia scores three distinct questions once and rejects stale advances', () => {
  const id = randomUUID();
  const invite = { id, kind: 'invite', game: 'trivia', questions: [0, 1, 2] };
  assert.equal(advanceGame(null, { ...invite, questions: [0, 0, 1] }, 0), null);
  let game = advanceGame(advanceGame(null, invite, 0), { id, kind: 'accept' }, 1);
  for (const [question, item] of triviaQuestions.slice(0, 3).entries()) {
    const correct = { id, question, kind: 'answer', option: item.answer };
    const next = { id, question, kind: 'next' };
    assert.equal(advanceGame(game, next, 0), game);
    game = advanceGame(game, correct, 0);
    assert.deepEqual(game.scores, [question, 0]);
    assert.equal(advanceGame(game, correct, 0), game);
    game = advanceGame(game, { ...correct, option: (item.answer + 1) % item.options.length }, 1);
    assert.deepEqual(game.scores, [question + 1, 0]);
    if (question < 2) game = advanceGame(game, next, 1);
    assert.equal(advanceGame(game, next, 0), game);
    assert.equal(advanceGame(game, correct, 1), game);
  }
  assert.equal(game.phase, 'finished');
});
