export const reactionTypes = {
  heart: { icon: '💜', label: 'Heart', particles: ['💗', '💜', '💕', '💖'] },
  smile: { icon: '😊', label: 'Happy', particles: ['✨', '☀️', '😊', '✨'] },
  frown: { icon: '😢', label: 'Sad', particles: ['💧', '💙', '💧', '💙'] },
  surprise: { icon: '😮', label: 'Surprised', particles: ['⭐', '💫', '❗', '✨'] },
  celebrate: { icon: '🎉', label: 'Celebrate', particles: ['🎊', '✨', '🎉', '⭐'] },
};

export const reactionCooldown = 2400;

export function isReaction(value) {
  return typeof value === 'string' && Object.hasOwn(reactionTypes, value);
}
