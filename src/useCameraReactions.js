import { useEffect, useState } from 'react';
import { isReaction } from './reactions.js';

const frameInterval = 150;
const maxFrameSide = 480;

function cameraIsLive(video) {
  return Boolean(video?.srcObject?.getVideoTracks().some((track) => track.enabled && track.readyState === 'live'));
}

export function useCameraReactions({ videoRef, cameraOn, hands, expressions, sendReaction }) {
  const [status, setStatus] = useState(null);
  const enabled = cameraOn && (hands || expressions);

  useEffect(() => {
    if (!enabled) return;
    let worker;
    let stopped = false;
    let timer;
    let startup;
    let lastFrame = -1;
    const visible = () => document.visibilityState === 'visible' && cameraIsLive(videoRef.current);
    function stop() {
      stopped = true;
      clearTimeout(timer);
      clearTimeout(startup);
      worker?.terminate();
    }
    function unavailable() {
      stop();
      setStatus('unavailable');
    }
    function schedule() {
      if (!stopped) timer = setTimeout(() => void sample(), document.hidden ? 1000 : frameInterval);
    }
    async function sample() {
      const video = videoRef.current;
      if (!visible() || video.readyState < 2 || !video.videoWidth || video.currentTime === lastFrame) {
        schedule();
        return;
      }
      lastFrame = video.currentTime;
      const stream = video.srcObject;
      const timestamp = performance.now();
      const scale = Math.min(1, maxFrameSide / Math.max(video.videoWidth, video.videoHeight));
      let frame;
      try {
        frame = await createImageBitmap(video, {
          resizeWidth: Math.round(video.videoWidth * scale),
          resizeHeight: Math.round(video.videoHeight * scale),
        });
        if (stopped || !visible() || video.srcObject !== stream) {
          frame.close();
          schedule();
          return;
        }
        worker.postMessage({ type: 'frame', frame, timestamp }, [frame]);
        timer = setTimeout(unavailable, 8000);
      } catch {
        frame?.close();
        if (!stopped) unavailable();
      }
    }

    setStatus('loading');
    try {
      worker = new Worker(new URL('./reaction-detector.js', import.meta.url), { type: 'module' });
      worker.onerror = (event) => {
        event.preventDefault();
        if (!stopped) unavailable();
      };
      worker.onmessage = ({ data }) => {
        if (stopped) return;
        clearTimeout(timer);
        if (data.type === 'ready') {
          clearTimeout(startup);
          if (!data.hands && !data.expressions) {
            unavailable();
            return;
          }
          const partial = (hands && !data.hands) || (expressions && !data.expressions);
          setStatus(partial ? (data.hands ? 'hands-only' : 'face-only') : 'ready');
        } else if (data.type === 'error') {
          unavailable();
          return;
        } else if (visible() && isReaction(data.reaction)) {
          sendReaction(data.reaction);
        }
        schedule();
      };
      startup = setTimeout(unavailable, 45000);
      worker.postMessage({ type: 'start', hands, expressions });
    } catch {
      unavailable();
    }
    return stop;
  }, [enabled, expressions, hands, sendReaction, videoRef]);

  return enabled ? status : null;
}
