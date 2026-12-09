import { useCallback, useEffect, useRef, useState } from 'react';
import { advanceGame } from './mini-games.js';
import { isReaction, reactionCooldown } from './reactions.js';

const endpoint = '/api/chat';
const messagesPerWindow = 20;
const messageWindowMs = 5000;
const connectedPollGraceMs = 25000;
const peerEventPacketLimit = 512;

async function request(action, fields = {}) {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...fields }),
    signal: AbortSignal.timeout(11000),
  });
  const data = await response.json().catch(() => null);
  if (!data || typeof data !== 'object') throw Object.assign(new Error('The chat service is unavailable.'), { status: response.status });
  if (!response.ok) throw Object.assign(new Error(data.error || 'The chat service is unavailable.'), { status: response.status });
  return data;
}

function isTemporaryFailure(error) {
  return !error.status || error.status === 408 || error.status >= 500;
}

async function requestWithRetry(action, fields) {
  try {
    return await request(action, fields);
  } catch (error) {
    if (!isTemporaryFailure(error)) throw error;
    await new Promise((resolve) => setTimeout(resolve, 500));
    return request(action, fields);
  }
}

function removePresence(presenceId) {
  const body = JSON.stringify({ action: 'presence-offline', presenceId });
  if (!navigator.sendBeacon?.(endpoint, body)) {
    void fetch(endpoint, { method: 'POST', body, keepalive: true }).catch(() => {});
  }
}

function acceptMessage(bucket, now) {
  if (now >= bucket.resetAt) {
    bucket.count = 0;
    bucket.resetAt = now + messageWindowMs;
  }
  if (bucket.count >= messagesPerWindow) return false;
  bucket.count += 1;
  return true;
}

function mediaError(error) {
  if (error.name === 'NotAllowedError') return 'Camera or microphone access was blocked. Allow access in your browser and try again.';
  if (error.name === 'NotFoundError') return 'Connect a camera or microphone, or try Text chat.';
  if (error.name === 'NotReadableError') return 'Your camera or microphone is busy. Close other apps using it and try again.';
  return error.message || 'Could not access your camera or microphone.';
}

function mediaConstraints(kinds, deviceIds) {
  return Object.fromEntries(kinds.map((kind) => {
    const deviceId = deviceIds[kind];
    return [kind, {
      ...(deviceId && { deviceId: { exact: deviceId } }),
      ...(kind === 'video' ? {
        width: { ideal: 960 }, height: { ideal: 540 }, ...(!deviceId && { facingMode: 'user' }),
      } : { echoCancellation: true, noiseSuppression: true, autoGainControl: true }),
    }];
  }));
}

function closePeer(call) {
  if (!call) return;
  clearTimeout(call.timer);
  clearTimeout(call.connectTimer);
  clearTimeout(call.disconnectTimer);
  if (call.channel) {
    call.channel.onopen = call.channel.onclose = call.channel.onmessage = null;
    call.channel.close();
  }
  if (call.pc) {
    call.pc.onconnectionstatechange = call.pc.onicecandidate = call.pc.ontrack = call.pc.ondatachannel = null;
    call.pc.close();
  }
}

function sendPeerEvent(call, packet) {
  const channel = call.channel;
  if (channel?.readyState !== 'open' || channel.bufferedAmount > 64000) return false;
  const message = JSON.stringify(packet);
  if (message.length > peerEventPacketLimit) return false;
  try {
    channel.send(message);
    return true;
  } catch {
    return false;
  }
}

export function useChat() {
  const [phase, setPhase] = useState('idle');
  const [online, setOnline] = useState(null);
  const [presenceError, setPresenceError] = useState(false);
  const [country, setCountry] = useState('');
  const [match, setMatch] = useState(null);
  const [invitation, setInvitation] = useState(null);
  const [notice, setNotice] = useState('');
  const [messages, setMessages] = useState([]);
  const [canMessage, setCanMessage] = useState(false);
  const [game, setGame] = useState(null);
  const [gamePlayer, setGamePlayer] = useState(null);
  const [reactions, setReactions] = useState({});
  const [local, setLocal] = useState(null);
  const [remote, setRemote] = useState(null);
  const [remoteCamera, setRemoteCamera] = useState(true);
  const [camera, setCamera] = useState(false);
  const [mic, setMic] = useState(false);
  const [devices, setDevices] = useState([]);
  const [selection, setSelection] = useState({});
  const [mediaBusy, setMediaBusy] = useState(false);
  const [lastMatch, setLastMatch] = useState(null);
  const current = useRef(null);
  const stream = useRef(null);
  const selected = useRef({});
  const mediaVersion = useRef(0);
  const acquiring = useRef(false);
  const bootstrap = useRef(null);
  const hasGuest = useRef(false);
  const presence = useRef(null);
  const pageHidden = useRef(false);
  const lifecycle = useRef(0);
  const stopping = useRef(Promise.resolve());

  const clearPeerFeatures = useCallback(() => {
    setGame(null);
    setGamePlayer(null);
    setReactions({});
  }, []);

  const sendReaction = useCallback((name) => {
    const call = current.current;
    const id = performance.now();
    if (call?.mode !== 'video' || !isReaction(name) || id - call.lastReactionSent < reactionCooldown ||
        !sendPeerEvent(call, { type: 'reaction', name })) return false;
    call.lastReactionSent = id;
    setReactions((previous) => ({ ...previous, local: { name, id } }));
    return true;
  }, []);

  const refreshDevices = useCallback(async () => {
    try {
      const list = await navigator.mediaDevices?.enumerateDevices();
      if (list) setDevices(list.filter(({ kind }) => kind === 'videoinput' || kind === 'audioinput'));
    } catch {
      setDevices([]);
    }
  }, []);

  const stopMedia = useCallback(() => {
    mediaVersion.current += 1;
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
    setLocal(null);
    setCamera(false);
    setMic(false);
  }, []);

  const syncCamera = useCallback(() => {
    const channel = current.current?.channel;
    if (channel?.readyState === 'open') {
      try {
        channel.send(JSON.stringify({ type: 'camera', enabled: stream.current?.getVideoTracks().some((track) => track.enabled && track.readyState === 'live') || false }));
      } catch {
        // Losing a camera notification should not interrupt local camera controls.
      }
    }
  }, []);

  const installMedia = useCallback(async (fresh, version) => {
    if (version !== mediaVersion.current) {
      fresh.getTracks().forEach((track) => track.stop());
      return;
    }
    const tracks = stream.current?.getTracks() ?? [];
    for (const track of fresh.getTracks()) {
      const old = tracks.find((previous) => previous.kind === track.kind);
      const sender = current.current?.pc?.getSenders().find((item) => item.track?.kind === track.kind);
      track.enabled = old?.enabled ?? true;
      try {
        if (sender) await sender.replaceTrack(track);
      } catch (error) {
        fresh.getTracks().forEach((item) => item.stop());
        throw error;
      }
      if (version !== mediaVersion.current) {
        fresh.getTracks().forEach((item) => item.stop());
        return;
      }
      if (old) {
        old.stop();
        tracks.splice(tracks.indexOf(old), 1);
      }
      tracks.push(track);
      track.addEventListener('ended', () => {
        if (!stream.current?.getTracks().includes(track)) return;
        if (track.kind === 'video') setCamera(false);
        else setMic(false);
        syncCamera();
      });
    }
    stream.current = new MediaStream(tracks);
    setLocal(stream.current);
    setCamera(tracks.some((track) => track.kind === 'video' && track.enabled && track.readyState === 'live'));
    setMic(tracks.some((track) => track.kind === 'audio' && track.enabled && track.readyState === 'live'));
    syncCamera();
    void refreshDevices();
  }, [refreshDevices, syncCamera]);

  const acquire = useCallback(async (kinds, overrides = {}) => {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera and microphone access requires HTTPS or localhost.');
    if (acquiring.current) throw new Error('Your browser is already checking camera or microphone access.');
    const version = mediaVersion.current;
    const need = kinds.filter((kind) => !stream.current?.getTracks().some((track) => track.kind === kind && track.readyState === 'live') || kind in overrides);
    if (!need.length) return;
    const previousCamera = Object.hasOwn(overrides, 'video') && stream.current?.getVideoTracks().find((track) => track.readyState === 'live');
    const previousCameraId = previousCamera && (previousCamera.getSettings().deviceId || selected.current.video);
    if (overrides.video && previousCameraId === overrides.video) return;
    acquiring.current = true;
    setMediaBusy(true);
    try {
      // Some phones can capture from only one camera at a time. Keep the existing sender and microphone.
      if (previousCamera) previousCamera.stop();
      const fresh = await navigator.mediaDevices.getUserMedia(mediaConstraints(need, { ...selected.current, ...overrides }));
      await installMedia(fresh, version);
    } catch (error) {
      if (previousCamera && version === mediaVersion.current) {
        try {
          const restored = await navigator.mediaDevices.getUserMedia(mediaConstraints(['video'], { video: previousCameraId }));
          await installMedia(restored, version);
        } catch {
          if (version === mediaVersion.current) {
            setCamera(false);
            syncCamera();
          }
        }
      }
      throw error;
    } finally {
      acquiring.current = false;
      setMediaBusy(false);
    }
  }, [installMedia, syncCamera]);

  const refreshPresence = useCallback(() => {
    if (bootstrap.current) return bootstrap.current;
    if (!pageHidden.current && (document.visibilityState === 'visible' || current.current)) presence.current ??= crypto.randomUUID();
    const presenceId = presence.current;
    const status = () => requestWithRetry('status', presenceId && presence.current === presenceId ? { presenceId } : {});
    // First visits in multiple tabs must receive the same guest cookie.
    const pending = (!hasGuest.current && navigator.locks ? navigator.locks.request('umeworld-guest', status) : status()).then((data) => {
      hasGuest.current = true;
      if (presenceId && presence.current !== presenceId) removePresence(presenceId);
      setOnline(data.online);
      setPresenceError(false);
      setCountry(data.country);
      return data;
    }).catch((error) => {
      setOnline(null);
      setPresenceError(true);
      throw error;
    }).finally(() => {
      if (bootstrap.current === pending) bootstrap.current = null;
    });
    bootstrap.current = pending;
    return pending;
  }, []);

  const clearPresence = useCallback(() => {
    const presenceId = presence.current;
    presence.current = null;
    if (presenceId) removePresence(presenceId);
  }, []);

  useEffect(() => {
    void refreshPresence().catch(() => {});
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' || current.current) void refreshPresence().catch(() => {});
    }, 20000);
    navigator.mediaDevices?.addEventListener('devicechange', refreshDevices);
    const refresh = () => void refreshPresence().catch(() => {});
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        if (bootstrap.current) void bootstrap.current.then(refresh, refresh);
        else refresh();
      } else if (!current.current) clearPresence();
    };
    const onShow = (event) => {
      pageHidden.current = false;
      if (event.persisted) onVisibility();
    };
    const onHide = () => {
      pageHidden.current = true;
      clearPresence();
      const call = current.current;
      lifecycle.current += 1;
      current.current = null;
      closePeer(call);
      stopMedia();
      setPhase('idle');
      setRemote(null);
      setMatch(null);
      setInvitation(null);
      setCanMessage(false);
      clearPeerFeatures();
      if (call) navigator.sendBeacon?.(endpoint, JSON.stringify({ action: 'leave', session: call.id }));
    };
    window.addEventListener('online', refresh);
    window.addEventListener('pagehide', onHide);
    window.addEventListener('pageshow', onShow);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearInterval(timer);
      navigator.mediaDevices?.removeEventListener('devicechange', refreshDevices);
      window.removeEventListener('online', refresh);
      window.removeEventListener('pagehide', onHide);
      window.removeEventListener('pageshow', onShow);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [clearPeerFeatures, clearPresence, refreshDevices, refreshPresence, stopMedia]);

  function end(message = 'You ended the chat.', { keepMedia = false, avoid = false } = {}) {
    lifecycle.current += 1;
    const call = current.current;
    current.current = null;
    if (document.visibilityState !== 'visible') clearPresence();
    closePeer(call);
    setPhase('idle');
    setMatch(null);
    setInvitation(null);
    setRemote(null);
    setRemoteCamera(true);
    setCanMessage(false);
    clearPeerFeatures();
    setNotice(message);
    if (!keepMedia) stopMedia();
    if (call) {
      stopping.current = request('leave', { session: call.id, avoid }).catch(() => {});
    }
    return stopping.current;
  }

  function commitGameAction(call, action, player) {
    const nextGame = advanceGame(call.game, action, player);
    if (nextGame === call.game || !sendPeerEvent(call, { type: 'game', action, player })) return false;
    call.game = nextGame;
    setGame(nextGame);
    return true;
  }

  function playGame(action) {
    const call = current.current;
    if (!call?.peerPlays) return false;
    return call.gamePlayer === 0 ? commitGameAction(call, action, 0) : sendPeerEvent(call, { type: 'game', action });
  }

  function attachChannel(call, channel) {
    call.channel = channel;
    const onOpen = () => {
      if (current.current !== call) return;
      channel.onopen = null;
      setCanMessage(true);
      connected(call);
      sendPeerEvent(call, { type: 'games-ready', version: 1 });
      if (call.mode !== 'text') syncCamera();
    };
    channel.onopen = onOpen;
    channel.onclose = () => {
      if (current.current !== call) return;
      setCanMessage(false);
      clearPeerFeatures();
    };
    channel.onmessage = ({ data }) => {
      if (current.current !== call || typeof data !== 'string' || data.length > 2500) return;
      try {
        const packet = JSON.parse(data);
        if (packet.type === 'camera' && typeof packet.enabled === 'boolean') setRemoteCamera(packet.enabled);
        if (packet.type === 'message' && typeof packet.text === 'string' && packet.text.length <= 500 && packet.text.trim()) {
          const now = Date.now();
          if (!acceptMessage(call.incoming, now)) return;
          setMessages((list) => [...list.slice(-499), { author: 'Stranger', text: packet.text, at: now }]);
        }
        if (packet.type === 'games-ready' && packet.version === 1 && !call.peerPlays) {
          call.peerPlays = true;
          setGamePlayer(call.gamePlayer);
        }
        if (packet.type === 'reaction' && call.mode === 'video' && data.length <= peerEventPacketLimit && isReaction(packet.name)) {
          const id = performance.now();
          if (id - call.lastReactionReceived >= reactionCooldown - 150) {
            call.lastReactionReceived = id;
            setReactions((previous) => ({ ...previous, remote: { name: packet.name, id } }));
          }
        }
        if (packet.type === 'game' && call.peerPlays && data.length <= peerEventPacketLimit) {
          if (call.gamePlayer === 0) {
            if (acceptMessage(call.gameRequests, Date.now())) commitGameAction(call, packet.action, 1);
          } else {
            call.game = advanceGame(call.game, packet.action, packet.player);
            setGame(call.game);
          }
        }
      } catch {
        // Ignore malformed messages from a peer.
      }
    };
    if (channel.readyState === 'open') onOpen();
  }

  function sendSignal(call, signal) {
    call.send = call.send.then(async () => {
      if (current.current !== call) return;
      const fields = { session: call.id, room: call.room, signal };
      try {
        await request('signal', fields);
      } catch (error) {
        if (current.current !== call) return;
        if (error.status === 409) {
          void end('The other person left the chat.');
        } else if (!error.status || error.status >= 500) {
          await request('signal', fields);
        } else {
          throw error;
        }
      }
    }).catch(() => {
      if (current.current === call) void end('The connection was interrupted. Start a new chat to try again.');
    });
    return call.send;
  }

  function connected(call) {
    if (current.current !== call || call.connected) return;
    call.connected = true;
    clearTimeout(call.connectTimer);
    setPhase('connected');
  }

  async function openPeer(call, data) {
    call.room = data.room;
    call.gamePlayer = data.offerer ? 0 : 1;
    call.connectTimer = setTimeout(() => {
      if (current.current === call) void end('The call could not connect. Try a new match.');
    }, 28000);
    const information = { session: call.id, room: data.room, country: data.country, shared: data.shared };
    setMatch(information);
    setLastMatch(information);
    setPhase('connecting');
    const { iceServers } = await requestWithRetry('ice', { session: call.id, room: call.room });
    if (current.current !== call) return;
    const pc = new RTCPeerConnection({ iceServers });
    call.pc = pc;
    pc.onicecandidate = ({ candidate }) => {
      if (candidate) void sendSignal(call, { type: 'candidate', ice: candidate.toJSON() });
    };
    pc.ontrack = ({ track, streams }) => {
      if (current.current !== call) return;
      if (streams[0]) setRemote(streams[0]);
      else {
        if (!call.remote) call.remote = new MediaStream();
        call.remote.addTrack(track);
        setRemote(call.remote);
      }
    };
    pc.onconnectionstatechange = () => {
      if (current.current !== call) return;
      clearTimeout(call.disconnectTimer);
      if (pc.connectionState === 'connected' && call.mode !== 'text') connected(call);
      if (pc.connectionState === 'failed') void end('The connection dropped. Start a new chat to try again.');
      if (pc.connectionState === 'disconnected') {
        call.disconnectTimer = setTimeout(() => {
          if (current.current === call) void end('The connection dropped. Start a new chat to try again.');
        }, 8000);
      }
    };
    pc.ondatachannel = ({ channel }) => {
      if (channel.label === 'umeworld-chat' && !call.channel) attachChannel(call, channel);
      else channel.close();
    };
    for (const track of stream.current?.getTracks() ?? []) pc.addTrack(track, stream.current);
    if (data.offerer) {
      attachChannel(call, pc.createDataChannel('umeworld-chat'));
      await pc.setLocalDescription(await pc.createOffer());
      void sendSignal(call, { type: 'offer', sdp: pc.localDescription.sdp });
    }
  }

  async function applySignals(call, signals) {
    const pc = call.pc;
    if (!pc) return;
    for (const signal of signals) {
      if (current.current !== call) return;
      if (signal.type === 'candidate') {
        if (pc.remoteDescription) await pc.addIceCandidate(signal.ice);
        else call.candidates.push(signal.ice);
      } else if (!pc.remoteDescription) {
        await pc.setRemoteDescription({ type: signal.type, sdp: signal.sdp });
        for (const candidate of call.candidates) await pc.addIceCandidate(candidate);
        call.candidates = [];
        if (signal.type === 'offer') {
          await pc.setLocalDescription(await pc.createAnswer());
          void sendSignal(call, { type: 'answer', sdp: pc.localDescription.sdp });
        }
      }
    }
  }

  async function poll(call, preferences) {
    if (current.current !== call) return;
    let data;
    try {
      const joinAction = call.invite?.role === 'host' ? 'invite-create' : call.invite ? 'invite-join' : 'join';
      data = await (preferences ? request(joinAction, { session: call.id, ...preferences, inviteId: call.invite?.id }) :
        request('poll', { session: call.id, cursor: call.cursor }));
      call.failures = 0;
      call.lastPollSuccess = Date.now();
    } catch (error) {
      if (current.current !== call) return;
      const canRetry = call.connected ? Date.now() - call.lastPollSuccess < connectedPollGraceMs : ++call.failures <= 3;
      if (isTemporaryFailure(error) && canRetry) {
        call.timer = setTimeout(() => void poll(call, preferences), call.connected ? 2500 : 1250);
      } else {
        void end(error.status ? error.message : 'The service could not be reached. Check your connection and try again.');
      }
      return;
    }
    if (current.current !== call) return;
    if (data.state === 'ended') {
      void end(call.room ? 'The other person left the chat.' : call.invite ? 'This invite is unavailable.' :
        'The search ended. Start again to find a match.');
      return;
    }
    if (data.inviteId && !call.inviteReady) {
      call.inviteReady = true;
      setInvitation({ role: 'host', id: data.inviteId });
    }
    try {
      if (data.room && !call.room) await openPeer(call, data);
      if (current.current !== call) return;
      if (data.signals?.length) {
        await applySignals(call, data.signals);
        call.cursor += data.signals.length;
      }
    } catch (error) {
      if (current.current === call) void end(error.status === 409 ? 'The other person left the chat.' : 'The call could not connect. Try a new match.');
      return;
    }
    if (current.current === call) {
      const delay = call.connected ? 3800 : call.invite && !call.room ? 2000 : 950;
      call.timer = setTimeout(() => void poll(call), delay);
    }
  }

  async function start(preferences, invite = null) {
    if (current.current || acquiring.current) return;
    const version = ++lifecycle.current;
    setPhase('preparing');
    setInvitation(invite ? { role: invite.role } : null);
    setNotice('');
    setMessages([]);
    const presence = refreshPresence();
    // Attach rejection handling while the browser asks for device permission.
    void presence.catch(() => {});
    try {
      if (online === null) {
        await presence;
        if (version !== lifecycle.current) return;
      }
      if (preferences.mode === 'video') await acquire(['video', 'audio']);
      else if (preferences.mode === 'voice') await acquire(['audio']);
      await Promise.all([presence, stopping.current]);
      if (version !== lifecycle.current) return;
      const call = {
        id: crypto.randomUUID(), mode: preferences.mode, cursor: 0, failures: 0, candidates: [], send: Promise.resolve(),
        incoming: { count: 0, resetAt: 0 }, outgoing: { count: 0, resetAt: 0 },
        game: null, gameRequests: { count: 0, resetAt: 0 },
        lastReactionSent: -Infinity, lastReactionReceived: -Infinity,
        invite,
      };
      current.current = call;
      setPhase('waiting');
      void poll(call, preferences);
    } catch (error) {
      if (version !== lifecycle.current) return;
      void end(mediaError(error));
    }
  }

  async function next(preferences) {
    void end('', { keepMedia: true, avoid: true });
    await start(preferences);
  }

  async function toggle(kind) {
    const track = stream.current?.getTracks().find((item) => item.kind === kind && item.readyState === 'live');
    try {
      if (!track) await acquire([kind]);
      else {
        track.enabled = !track.enabled;
        if (kind === 'video') setCamera(track.enabled);
        else setMic(track.enabled);
        syncCamera();
      }
      if (!current.current) setNotice('');
    } catch (error) {
      setNotice(mediaError(error));
    }
  }

  async function chooseDevice(kind, deviceId) {
    try {
      if (stream.current?.getTracks().some((track) => track.kind === kind)) {
        await acquire([kind], { [kind]: deviceId });
      }
      selected.current = { ...selected.current, [kind]: deviceId };
      setSelection(selected.current);
      setNotice('');
    } catch (error) {
      setNotice(mediaError(error));
      throw error;
    }
  }

  function sendMessage(value) {
    const text = value.trim().slice(0, 500);
    const call = current.current;
    const channel = call?.channel;
    const now = Date.now();
    if (!text || channel?.readyState !== 'open' || channel.bufferedAmount > 64000 || !acceptMessage(call.outgoing, now)) return false;
    try {
      channel.send(JSON.stringify({ type: 'message', text }));
      setMessages((list) => [...list.slice(-499), { author: 'You', text, at: now }]);
      return true;
    } catch {
      return false;
    }
  }

  async function report(target, { reason, details, avoid }) {
    if (!target) throw new Error('There is no recent chat to report.');
    await request('report', { session: target.session, room: target.room, reason, details, avoid });
    if (avoid && current.current?.room === target.room) void end('Report submitted. You left the chat.');
    else setNotice('Report submitted.');
  }

  return {
    phase, online, presenceError, country, match, invitation, notice, messages, canMessage, local, remote, remoteCamera,
    camera, mic, mediaBusy, devices, selection, lastMatch, start, end, next, toggle, sendMessage,
    chooseDevice, refreshDevices, report, game, gamePlayer, playGame, reactions, sendReaction,
  };
}
