export function isHandHeart(hands, aspectRatio) {
  if (hands.length !== 2) return false;
  const ordered = [...hands].sort((a, b) => a[9].x - b[9].x);
  const [left, right] = ordered;
  const distance = (a, b) => Math.hypot((a.x - b.x) * aspectRatio, a.y - b.y);
  const size = ordered.reduce((sum, hand) => sum + distance(hand[0], hand[9]) + distance(hand[5], hand[17]), 0) / 4;
  if (size <= 0) return false;

  const indexX = (left[8].x + right[8].x) / 2;
  const thumbX = (left[4].x + right[4].x) / 2;
  const indexY = (left[8].y + right[8].y) / 2;
  const thumbY = (left[4].y + right[4].y) / 2;
  const height = (thumbY - indexY) / size;
  return distance(left[8], right[8]) < size * 0.48 &&
    distance(left[4], right[4]) < size * 0.5 &&
    height > 0.35 && height < 2.15 &&
    Math.abs(indexX - thumbX) * aspectRatio < size * 0.62 &&
    (indexX - left[6].x) * aspectRatio > size * 0.12 &&
    (right[6].x - indexX) * aspectRatio > size * 0.12;
}

export function faceReaction(categories = [], landmarks, aspectRatio = 1) {
  const scores = Object.fromEntries(categories.map(({ categoryName, score }) => [categoryName, score]));
  const both = (name) => Math.min(scores[name + 'Left'] || 0, scores[name + 'Right'] || 0);
  if (scores.jawOpen >= 0.4 && both('eyeWide') >= 0.08 && scores.browInnerUp >= 0.32) return 'surprise';
  const smile = both('mouthSmile');
  if (smile >= 0.55) return 'smile';
  if (smile > 0.25) return null;
  const frown = both('mouthFrown');
  if (frown >= 0.23) return 'frown';
  if (frown >= 0.1 && scores.jawOpen < 0.25 && landmarks) {
    const upperLip = landmarks[13];
    const lowerLip = landmarks[14];
    const leftCorner = landmarks[61];
    const rightCorner = landmarks[291];
    const mouthWidth = Math.abs(rightCorner.x - leftCorner.x) * aspectRatio;
    const cornerDrop = Math.min(leftCorner.y, rightCorner.y) - (upperLip.y + lowerLip.y) / 2;
    if (mouthWidth && cornerDrop / mouthWidth >= 0.055) return 'frown';
  }
  return null;
}

export function holdPose(holdMs) {
  let candidate = null;
  let emitted = null;
  let started = 0;
  let last = -Infinity;
  return (pose, timestamp) => {
    if (pose !== candidate || timestamp - last > 550) {
      candidate = pose;
      started = timestamp;
    }
    last = timestamp;
    if (timestamp - started >= (pose ? holdMs : 300) && pose !== emitted) {
      emitted = pose;
      return pose;
    }
    return null;
  };
}
