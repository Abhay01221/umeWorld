import React, { useState } from 'react';
import { Check, ChevronRight, CircleHelp, Grid3X3, X } from 'lucide-react';
import { createGameInvite, gameNames, triviaQuestions } from './mini-games.js';

const choices = [
  { game: 'tic-tac-toe', icon: Grid3X3, detail: 'Take turns getting three in a row.' },
  { game: 'trivia', icon: CircleHelp, detail: 'Answer three questions and compare scores.' },
];

function Board({ game, player, play }) {
  const mark = (owner) => owner === game.inviter ? 'X' : 'O';
  const yourTurn = game.phase === 'playing' && game.turn === player;
  let status = yourTurn ? 'Your turn' : 'Your partner’s turn';
  if (game.phase === 'finished') {
    status = game.winner === null ? 'It’s a draw!' : game.winner === player ? 'You won!' : 'Your partner won!';
  }
  return <>
    <p className="game-status" role="status">{status} <span className="game-detail">· You’re {mark(player)}</span></p>
    <div className="game-board" aria-label="Tic-Tac-Toe board" role="group">
      {game.board.map((owner, cell) => <button
        type="button"
        key={cell}
        className="game-cell"
        data-mark={owner === null ? undefined : mark(owner)}
        data-win={game.line?.includes(cell)}
        aria-label={`Square ${cell + 1}, ${owner === null ? 'empty' : mark(owner)}`}
        disabled={!yourTurn || owner !== null}
        onClick={() => play({ kind: 'move', cell })}
      >{owner === null ? '' : mark(owner)}</button>)}
    </div>
  </>;
}

function Trivia({ game, player, play }) {
  const item = triviaQuestions[game.questions[game.question]];
  const picked = game.answers[player];
  const revealed = game.answers.every((answer) => answer !== null);
  const yours = game.scores[player];
  const theirs = game.scores[1 - player];
  const finished = game.phase === 'finished';
  let status = picked === null ? 'Choose an answer.' : 'Waiting for your partner’s answer…';
  if (revealed) status = picked === item.answer ? 'You got it right!' : `The answer was ${item.options[item.answer]}.`;
  const result = yours === theirs ? 'It’s a tie!' : yours > theirs ? 'You won!' : 'Your partner won!';
  return <>
    <div className="game-score" aria-label="Trivia score">
      <span>Question {game.question + 1} of {game.questions.length}</span>
      <span>You <strong>{yours}</strong></span>
      <span>Partner <strong>{theirs}</strong></span>
    </div>
    <h3 className="game-question">{item.question}</h3>
    <div className="game-options" aria-label="Answer choices" role="group">
      {item.options.map((option, index) => {
        const correct = revealed && index === item.answer;
        const incorrect = revealed && picked === index && !correct;
        return <button
          type="button"
          key={option}
          className="button secondary game-option"
          aria-pressed={picked === index}
          disabled={picked !== null}
          data-result={correct ? 'correct' : incorrect ? 'incorrect' : undefined}
          onClick={() => play({ kind: 'answer', question: game.question, option: index })}
        >{option}{correct && <Check size={16} aria-label="Correct answer" />}{incorrect && <X size={16} aria-label="Incorrect answer" />}</button>;
      })}
    </div>
    <p className="game-status" role="status">{finished ? `${status} ${result}` : status}</p>
    {revealed && !finished && <button type="button" className="button primary" onClick={() => play({ kind: 'next', question: game.question })}>Next question <ChevronRight size={15} /></button>}
  </>;
}

export function GamePanel({ game, player, onAction }) {
  const [sendError, setSendError] = useState(false);
  function play(action) {
    setSendError(!onAction({ id: game?.id, ...action }));
  }
  const name = gameNames[game?.game];
  const ownInvite = game?.inviter === player;
  const pending = game?.phase === 'pending';
  const playing = game?.phase === 'playing';
  const finished = game?.phase === 'finished';
  const inGame = playing || finished;
  const otherGame = game?.game === 'trivia' ? 'tic-tac-toe' : 'trivia';
  let ended = '';
  if (game?.phase === 'declined') ended = ownInvite ? 'Your partner passed on the invite.' : 'You declined the game invite.';
  if (game?.phase === 'canceled') ended = ownInvite ? 'Invite canceled.' : 'Your partner canceled the game invite.';
  if (game?.phase === 'ended') ended = game.endedBy === player ? 'You left the game.' : 'Your partner left the game.';

  return <section className="game-panel" aria-label="Mini-games">
    <h2>{pending || inGame ? name : 'Mini-games'}</h2>
    {pending && <>
      <p className="game-detail" role="status">{ownInvite ? 'Waiting for your partner to accept…' : `Your partner invited you to play ${name}.`}</p>
      <div className="game-actions">
        {!ownInvite && <button type="button" className="button primary" onClick={() => play({ kind: 'accept' })}>Accept invite</button>}
        <button type="button" className="button secondary" onClick={() => play({ kind: 'stop' })}>{ownInvite ? 'Cancel invite' : 'Decline'}</button>
      </div>
    </>}
    {inGame && (game.game === 'tic-tac-toe' ? <Board game={game} player={player} play={play} /> : <Trivia game={game} player={player} play={play} />)}
    {playing && <button type="button" className="button game-leave" onClick={() => play({ kind: 'stop' })}>Leave game</button>}
    {finished && <div className="game-actions">
      <button type="button" className="button primary" onClick={() => play(createGameInvite(game.game))}>Play again</button>
      <button type="button" className="button secondary" onClick={() => play(createGameInvite(otherGame))}>Try {gameNames[otherGame]}</button>
    </div>}
    {!pending && !inGame && <>
      {ended && <p className="game-status" role="status">{ended}</p>}
      <p className="game-detail">Pick a game to invite your chat partner.</p>
      <div className="game-choices">
        {choices.map(({ game: key, icon: Icon, detail }) => <button
          type="button"
          key={key}
          className="game-choice"
          onClick={() => play(createGameInvite(key))}
        >
          <span className="setting-icon"><Icon size={18} /></span>
          <span><strong>{gameNames[key]}</strong><small>{detail}</small></span>
          <ChevronRight size={16} className="game-choice-arrow" />
        </button>)}
      </div>
    </>}
    {sendError && <p className="error game-detail" role="status">Couldn’t send that game action. Try again.</p>}
  </section>;
}
