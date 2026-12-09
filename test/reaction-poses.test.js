import assert from 'node:assert/strict';
import { test } from 'node:test';
import { faceReaction, holdPose, isHandHeart } from '../src/reaction-poses.js';

test('a two-hand heart requires both pairs of tips and the upper finger arcs', () => {
  const points = Array.from({ length: 21 }, () => ({ x: 0.3, y: 0.4 }));
  points[0] = { x: 0.25, y: 0.55 };
  points[4] = { x: 0.49, y: 0.5 };
  points[5] = { x: 0.31, y: 0.34 };
  points[6] = { x: 0.38, y: 0.28 };
  points[8] = { x: 0.49, y: 0.34 };
  points[9] = { x: 0.3, y: 0.4 };
  points[17] = { x: 0.19, y: 0.45 };
  const mirrored = points.map(({ x, y }) => ({ x: 1 - x, y }));
  assert.equal(isHandHeart([points, mirrored], 1.5), true);
  assert.equal(isHandHeart([mirrored, points], 1.5), true);
  assert.equal(isHandHeart([points], 1.5), false);
  assert.equal(isHandHeart([points, mirrored.with(4, { x: 0.7, y: 0.5 })], 1.5), false);
  assert.equal(isHandHeart([points, mirrored.with(6, { x: 0.49, y: 0.34 })], 1.5), false);
});

test('expression reactions require matching visible features on both sides', () => {
  const classify = (scores, landmarks) => faceReaction(
    Object.entries(scores).map(([categoryName, score]) => ({ categoryName, score })), landmarks,
  );
  assert.equal(classify({ mouthSmileLeft: 0.8, mouthSmileRight: 0.71 }), 'smile');
  assert.equal(classify({ mouthFrownLeft: 0.35, mouthFrownRight: 0.29 }), 'frown');
  assert.equal(classify({ jawOpen: 0.65, eyeWideLeft: 0.4, eyeWideRight: 0.34, browInnerUp: 0.51 }), 'surprise');
  assert.equal(classify({
    jawOpen: 0.44, eyeWideLeft: 0.12, eyeWideRight: 0.13, browInnerUp: 0.37, mouthSmileLeft: 0.71, mouthSmileRight: 0.72,
  }), 'surprise');
  const lips = { 13: { y: 0.4 }, 14: { y: 0.405 }, 61: { x: 0.4, y: 0.42 }, 291: { x: 0.6, y: 0.42 } };
  const slightFrown = { mouthFrownLeft: 0.15, mouthFrownRight: 0.14, jawOpen: 0.08 };
  assert.equal(classify(slightFrown, lips), 'frown');
  assert.equal(classify(slightFrown, { ...lips, 61: { x: 0.4, y: 0.403 } }), null);
  assert.equal(classify({ mouthSmileLeft: 0.9, mouthSmileRight: 0.1 }), null);
  assert.equal(classify({ jawOpen: 0.69 }), null);
  assert.equal(faceReaction(), null);
});

test('a pose fires once after a continuous hold and rearms after release', () => {
  const detect = holdPose(450);
  assert.equal(detect('heart', 0), null);
  assert.equal(detect('heart', 160), null);
  assert.equal(detect('heart', 320), null);
  assert.equal(detect('heart', 480), 'heart');
  assert.equal(detect('heart', 650), null);
  assert.equal(detect(null, 800), null);
  assert.equal(detect('heart', 1000), null);
  assert.equal(detect('heart', 1470), null);
  assert.equal(detect(null, 1500), null);
  assert.equal(detect(null, 1800), null);
  assert.equal(detect('heart', 1900), null);
  assert.equal(detect('heart', 2550), null);
  assert.equal(detect('heart', 2700), null);
  assert.equal(detect('heart', 3010), 'heart');
});
