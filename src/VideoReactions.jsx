import React, { useEffect, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { reactionTypes } from './reactions.js';
import { useCameraReactions } from './useCameraReactions.js';

const particles = [
  [-110, -84], [-64, -120], [15, -135], [91, -108],
  [115, -44], [79, 12], [-68, 17], [-118, -30],
];

function ReactionBurst({ reaction, side }) {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setVisible(false), 2050);
    return () => clearTimeout(timer);
  }, []);
  if (!visible) return null;
  const effect = reactionTypes[reaction.name];
  return <div className="reaction-burst" data-side={side} data-reaction={reaction.name} aria-hidden="true">
    <div className="reaction-emblem">{effect.icon}</div>
    {particles.map(([x, y], index) => <span
      key={index}
      className="reaction-particle"
      style={{ '--x': `${x}px`, '--y': `${y}px`, '--delay': `${index * 39}ms` }}
    >{effect.particles[index % effect.particles.length]}</span>)}
  </div>;
}

const statusText = {
  loading: 'Loading camera detection…',
  ready: 'Camera detection is active.',
  'hands-only': 'Hand hearts are active. Facial expressions are unavailable.',
  'face-only': 'Facial expressions are active. Hand hearts are unavailable.',
  unavailable: 'Camera detection is unavailable. You can still send a reaction below.',
};

export function VideoReactions({ chat, videoRef, Dialog, menuOpen, openMenu, closeMenu }) {
  const [hands, setHands] = useState(false);
  const [expressions, setExpressions] = useState(false);
  const [sendError, setSendError] = useState(false);
  const status = useCameraReactions({
    videoRef, hands, expressions, cameraOn: chat.camera && !chat.mediaBusy, sendReaction: chat.sendReaction,
  });
  const local = chat.reactions.local;
  const remote = chat.reactions.remote;
  const active = status === 'ready' || status === 'hands-only' || status === 'face-only';
  let statusMessage = '';
  if (hands || expressions) {
    if (!chat.camera) statusMessage = 'Turn on your camera to use automatic reactions.';
    else statusMessage = statusText[status] || statusText.loading;
  }

  return <>
    <button type="button" className="button reaction-trigger" aria-label="Reactions" aria-haspopup="dialog" onClick={() => {
      setSendError(false);
      openMenu();
    }}>
      <Sparkles size={16} /><span>Reactions</span>{active && <i className="small-online" aria-hidden="true" />}
    </button>
    {remote && <ReactionBurst key={`remote-${remote.id}`} side="remote" reaction={remote} />}
    {local && <ReactionBurst key={`local-${local.id}`} side="local" reaction={local} />}
    {menuOpen && <Dialog title="Reactions" close={closeMenu}>
      <div className="dialog-form">
        <div className="reaction-options" aria-label="Send a reaction" role="group">
          {Object.entries(reactionTypes).map(([name, { icon, label }]) => <button type="button" className="reaction-option" key={name} onClick={() => {
            if (chat.sendReaction(name)) closeMenu();
            else setSendError(true);
          }}><span aria-hidden="true">{icon}</span>{label}</button>)}
        </div>
        {sendError && <p className="error" role="status">Give it a moment before sending another reaction.</p>}
        <div className="reaction-settings">
          <h3>Camera reactions</h3>
          <p>Detection runs on your device. Your partner sees the reaction.</p>
          <label className="reaction-toggle">
            <span><strong>Hand hearts</strong><small>Hold a heart shape with both hands.</small></span>
            <input type="checkbox" className="switch" checked={hands} onChange={(event) => setHands(event.target.checked)} />
          </label>
          <label className="reaction-toggle">
            <span><strong>Facial expressions</strong><small>Smile, frown, or look surprised.</small></span>
            <input type="checkbox" className="switch" checked={expressions} onChange={(event) => setExpressions(event.target.checked)} />
          </label>
          {statusMessage && <p className="reaction-detector-status" role="status">{statusMessage}</p>}
        </div>
      </div>
    </Dialog>}
  </>;
}
