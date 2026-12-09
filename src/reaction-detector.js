import { FaceLandmarker, HandLandmarker } from '@mediapipe/tasks-vision';
import wasmLoader from '@mediapipe/tasks-vision/vision_wasm_module_internal.js?url&no-inline';
import wasmBinary from '@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url&no-inline';
import { faceReaction, holdPose, isHandHeart } from './reaction-poses.js';

const heartHeld = holdPose(450);
const expressionHeld = holdPose(750);
let handModel;
let faceModel;

async function loadModel(name, create) {
  const root = new URL(import.meta.env.BASE_URL, self.location.origin);
  const loader = new URL(wasmLoader, root);
  // Each task initializes its own MediaPipe runtime.
  loader.searchParams.set('task', name);
  const files = { wasmLoaderPath: loader.href, wasmBinaryPath: new URL(wasmBinary, root).href };
  const baseOptions = { modelAssetPath: new URL(`reaction-models/${name}_landmarker.task`, root).href };
  return create(files, { baseOptions, runningMode: 'VIDEO' });
}

self.onmessage = async ({ data }) => {
  if (data.type === 'start') {
    if (data.hands) {
      handModel = await loadModel('hand', (files, options) => HandLandmarker.createFromOptions(files, {
        ...options, numHands: 2, minHandDetectionConfidence: 0.55, minHandPresenceConfidence: 0.55,
      })).catch(() => null);
    }
    if (data.expressions) {
      faceModel = await loadModel('face', (files, options) => FaceLandmarker.createFromOptions(files, {
        ...options, numFaces: 1, outputFaceBlendshapes: true,
      })).catch(() => null);
    }
    self.postMessage({ type: 'ready', hands: Boolean(handModel), expressions: Boolean(faceModel) });
    return;
  }

  const { frame, timestamp } = data;
  try {
    const heart = handModel && heartHeld(
      isHandHeart(handModel.detectForVideo(frame, timestamp).landmarks, frame.width / frame.height) ? 'heart' : null,
      timestamp,
    );
    const face = faceModel?.detectForVideo(frame, timestamp);
    const expression = face && expressionHeld(faceReaction(
      face.faceBlendshapes[0]?.categories, face.faceLandmarks[0], frame.width / frame.height,
    ), timestamp);
    self.postMessage({ type: 'result', reaction: heart || expression || null });
  } catch {
    self.postMessage({ type: 'error' });
  } finally {
    frame.close();
  }
};
