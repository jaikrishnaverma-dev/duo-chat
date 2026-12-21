import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Socket } from 'socket.io-client';
import {
  FlipCameraIcon,
  MicIcon,
  MicOffIcon,
  PhoneEndIcon,
  VideoIcon,
  VideoOffIcon,
} from './Icons';

export interface CallParticipantInfo {
  memberId: number;
  name: string;
}

export interface ActiveCallSnapshot {
  callId: string;
  mode: 'audio' | 'video';
  startedByMemberId: number;
  startedByName: string;
  startedAt: number;
  participants: CallParticipantInfo[];
}

interface CallOverlayProps {
  socket: Socket;
  roomName: string;
  myId: number;
  myName: string;
  initialMode: 'audio' | 'video';
  action: 'start' | 'join';
  onClose: () => void;
}

interface RemotePeerState {
  memberId: number;
  name: string;
  stream: MediaStream | null;
  hasVideo: boolean;
  connectionState: RTCPeerConnectionState;
}

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export const CallOverlay: React.FC<CallOverlayProps> = ({
  socket,
  roomName,
  myId,
  myName,
  initialMode,
  action,
  onClose,
}) => {
  const [micMuted, setMicMuted] = useState(false);
  const [camEnabled, setCamEnabled] = useState(initialMode === 'video');
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [statusText, setStatusText] = useState(
    action === 'start' ? 'Calling…' : 'Connecting…'
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [permissionBlocked, setPermissionBlocked] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [remotePeers, setRemotePeers] = useState<RemotePeerState[]>([]);

  const localStreamRef = useRef<MediaStream | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const peersRef = useRef<Map<number, RTCPeerConnection>>(new Map());
  const peerNamesRef = useRef<Map<number, string>>(new Map());
  const pendingIceRef = useRef<Map<number, RTCIceCandidateInit[]>>(new Map());
  const cleanedUpRef = useRef(false);
  const startMediaRef = useRef<(() => Promise<void>) | null>(null);

  const updateRemotePeer = useCallback(
    (memberId: number, patch: Partial<RemotePeerState> & { name?: string }) => {
      setRemotePeers((prev) => {
        const idx = prev.findIndex((p) => p.memberId === memberId);
        if (idx === -1) {
          return [
            ...prev,
            {
              memberId,
              name: patch.name || peerNamesRef.current.get(memberId) || 'Member',
              stream: patch.stream ?? null,
              hasVideo: patch.hasVideo ?? false,
              connectionState: patch.connectionState ?? 'connecting',
            },
          ];
        }
        const next = [...prev];
        next[idx] = { ...next[idx], ...patch };
        return next;
      });
    },
    []
  );

  const removeRemotePeer = useCallback((memberId: number) => {
    const pc = peersRef.current.get(memberId);
    if (pc) {
      try {
        pc.close();
      } catch {
        // ignore
      }
      peersRef.current.delete(memberId);
    }
    pendingIceRef.current.delete(memberId);
    setRemotePeers((prev) => prev.filter((p) => p.memberId !== memberId));
  }, []);

  const ensurePeerConnection = useCallback(
    (peerId: number, peerName: string): RTCPeerConnection => {
      peerNamesRef.current.set(peerId, peerName);
      const existing = peersRef.current.get(peerId);
      if (existing) return existing;

      const pc = new RTCPeerConnection(RTC_CONFIG);
      peersRef.current.set(peerId, pc);
      updateRemotePeer(peerId, { name: peerName, connectionState: pc.connectionState });

      const stream = localStreamRef.current;
      if (stream) {
        for (const track of stream.getTracks()) {
          pc.addTrack(track, stream);
        }
      }

      pc.onicecandidate = (ev) => {
        if (ev.candidate) {
          socket.emit('call:signal', {
            toMemberId: peerId,
            signal: { type: 'ice', candidate: ev.candidate.toJSON() },
          });
        }
      };

      pc.ontrack = (ev) => {
        const remoteStream = ev.streams[0] || new MediaStream([ev.track]);
        const hasVideo = remoteStream.getVideoTracks().some((t) => t.enabled);
        updateRemotePeer(peerId, {
          name: peerNamesRef.current.get(peerId) || peerName,
          stream: remoteStream,
          hasVideo: hasVideo || ev.track.kind === 'video',
          connectionState: pc.connectionState,
        });
      };

      pc.onconnectionstatechange = () => {
        updateRemotePeer(peerId, { connectionState: pc.connectionState });
        if (pc.connectionState === 'connected') {
          setStatusText('Connected');
        }
      };

      return pc;
    },
    [socket, updateRemotePeer]
  );

  const createAndSendOffer = useCallback(
    async (peerId: number, peerName: string) => {
      const pc = ensurePeerConnection(peerId, peerName);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      socket.emit('call:signal', {
        toMemberId: peerId,
        signal: { type: 'offer', sdp: offer.sdp },
      });
    },
    [ensurePeerConnection, socket]
  );

  const cleanupCall = useCallback(
    (notifyServer = true) => {
      if (cleanedUpRef.current) return;
      cleanedUpRef.current = true;
      if (notifyServer) {
        socket.emit('call:leave');
      }
      for (const pc of peersRef.current.values()) {
        try {
          pc.close();
        } catch {
          // ignore
        }
      }
      peersRef.current.clear();
      pendingIceRef.current.clear();
      if (localStreamRef.current) {
        for (const track of localStreamRef.current.getTracks()) {
          track.stop();
        }
        localStreamRef.current = null;
      }
    },
    [socket]
  );

  const handleHangUp = useCallback(() => {
    cleanupCall(true);
    onClose();
  }, [cleanupCall, onClose]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (remotePeers.some((p) => p.connectionState === 'connected')) {
        setElapsedSec((s) => s + 1);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [remotePeers]);

  useEffect(() => {
    let cancelled = false;

    const init = async () => {
      setErrorMsg(null);
      setPermissionBlocked(false);
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error('Camera/microphone is not supported in this browser.');
        }

        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: true,
            video: initialMode === 'video' ? { facingMode } : false,
          });
        } catch (mediaErr) {
          if (initialMode === 'video') {
            // Fallback to audio-only if camera permission/hardware fails
            stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
            setCamEnabled(false);
          } else {
            throw mediaErr;
          }
        }

        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        localStreamRef.current = stream;
        if (localVideoRef.current) {
          localVideoRef.current.srcObject = stream;
        }

        const eventName = action === 'start' ? 'call:start' : 'call:join';
        const payload = action === 'start' ? { mode: initialMode } : undefined;

        const handleAck = (res: { ok?: boolean; error?: string; call?: ActiveCallSnapshot }) => {
          if (cancelled) return;
          if (!res?.ok || !res.call) {
            setErrorMsg(res?.error || 'Could not join call.');
            return;
          }
          const others = res.call.participants.filter((p) => p.memberId !== myId);
          if (others.length === 0) {
            setStatusText('Ringing… waiting for others to join');
          } else {
            setStatusText('Connecting…');
            // Newly joined peer sends offers to everyone already in the call
            for (const other of others) {
              createAndSendOffer(other.memberId, other.name).catch(() => undefined);
            }
          }
        };

        if (payload) {
          socket.emit(eventName, payload, handleAck);
        } else {
          socket.emit(eventName, handleAck);
        }
      } catch (err) {
        if (!cancelled) {
          const name = err instanceof DOMException ? err.name : '';
          const msg = err instanceof Error ? err.message : 'Microphone/camera access denied.';
          const isDenied =
            name === 'NotAllowedError' ||
            name === 'PermissionDeniedError' ||
            /permission|denied|not allowed/i.test(msg);
          if (isDenied) {
            setPermissionBlocked(true);
            setErrorMsg(
              'Microphone/Camera permission is blocked. Allow Microphone & Camera in your browser Site Settings (lock icon in address bar) or Phone Settings → Apps → Browser/Duo → Permissions, then tap Retry.'
            );
          } else {
            setErrorMsg(msg);
          }
        }
      }
    };
    startMediaRef.current = init;

    const onPeerJoined = (data: { memberId: number; name: string }) => {
      if (data.memberId === myId) return;
      peerNamesRef.current.set(data.memberId, data.name);
      setStatusText(`${data.name} joined…`);
      updateRemotePeer(data.memberId, { name: data.name, connectionState: 'connecting' });
    };

    const onPeerLeft = (data: { memberId: number }) => {
      removeRemotePeer(data.memberId);
    };

    const onCallEnded = () => {
      cleanupCall(false);
      onClose();
    };

    const onDeclined = (data: { byName: string }) => {
      setStatusText(`${data.byName} declined`);
    };

    const onSignal = async (data: {
      fromMemberId: number;
      fromName: string;
      signal: { type: 'offer' | 'answer' | 'ice'; sdp?: string; candidate?: RTCIceCandidateInit };
    }) => {
      if (data.fromMemberId === myId) return;
      const pc = ensurePeerConnection(data.fromMemberId, data.fromName);

      try {
        if (data.signal.type === 'offer' && data.signal.sdp) {
          await pc.setRemoteDescription({ type: 'offer', sdp: data.signal.sdp });
          const queued = pendingIceRef.current.get(data.fromMemberId) || [];
          pendingIceRef.current.delete(data.fromMemberId);
          for (const c of queued) {
            await pc.addIceCandidate(c).catch(() => undefined);
          }
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          socket.emit('call:signal', {
            toMemberId: data.fromMemberId,
            signal: { type: 'answer', sdp: answer.sdp },
          });
        } else if (data.signal.type === 'answer' && data.signal.sdp) {
          await pc.setRemoteDescription({ type: 'answer', sdp: data.signal.sdp });
          const queued = pendingIceRef.current.get(data.fromMemberId) || [];
          pendingIceRef.current.delete(data.fromMemberId);
          for (const c of queued) {
            await pc.addIceCandidate(c).catch(() => undefined);
          }
        } else if (data.signal.type === 'ice' && data.signal.candidate) {
          if (pc.remoteDescription) {
            await pc.addIceCandidate(data.signal.candidate).catch(() => undefined);
          } else {
            const list = pendingIceRef.current.get(data.fromMemberId) || [];
            list.push(data.signal.candidate);
            pendingIceRef.current.set(data.fromMemberId, list);
          }
        }
      } catch {
        // ignore transient signaling race
      }
    };

    socket.on('call:peer_joined', onPeerJoined);
    socket.on('call:peer_left', onPeerLeft);
    socket.on('call:ended', onCallEnded);
    socket.on('call:declined', onDeclined);
    socket.on('call:signal', onSignal);

    init();

    return () => {
      cancelled = true;
      socket.off('call:peer_joined', onPeerJoined);
      socket.off('call:peer_left', onPeerLeft);
      socket.off('call:ended', onCallEnded);
      socket.off('call:declined', onDeclined);
      socket.off('call:signal', onSignal);
      cleanupCall(true);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleMic = () => {
    const stream = localStreamRef.current;
    if (!stream) return;
    const nextMuted = !micMuted;
    for (const track of stream.getAudioTracks()) {
      track.enabled = !nextMuted;
    }
    setMicMuted(nextMuted);
  };

  const toggleCamera = async () => {
    const stream = localStreamRef.current;
    if (!stream) return;
    const existingVideo = stream.getVideoTracks()[0];
    if (existingVideo) {
      const next = !camEnabled;
      existingVideo.enabled = next;
      setCamEnabled(next);
      return;
    }

    // Upgrade voice call to video call on the fly
    try {
      const camStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode },
      });
      const vTrack = camStream.getVideoTracks()[0];
      if (!vTrack) return;
      stream.addTrack(vTrack);
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = stream;
      }
      for (const [peerId, pc] of peersRef.current.entries()) {
        pc.addTrack(vTrack, stream);
        await createAndSendOffer(peerId, peerNamesRef.current.get(peerId) || 'Member').catch(
          () => undefined
        );
      }
      setCamEnabled(true);
    } catch {
      setErrorMsg('Could not access camera.');
    }
  };

  const flipCamera = async () => {
    const stream = localStreamRef.current;
    if (!stream || !camEnabled) return;
    const nextFacing = facingMode === 'user' ? 'environment' : 'user';
    try {
      const camStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: nextFacing },
      });
      const newTrack = camStream.getVideoTracks()[0];
      if (!newTrack) return;
      const oldTrack = stream.getVideoTracks()[0];
      if (oldTrack) {
        stream.removeTrack(oldTrack);
        oldTrack.stop();
      }
      stream.addTrack(newTrack);
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = stream;
      }
      for (const pc of peersRef.current.values()) {
        const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
        if (sender) {
          await sender.replaceTrack(newTrack);
        }
      }
      setFacingMode(nextFacing);
    } catch {
      // ignore if single camera device
    }
  };

  const hasConnectedPeer = remotePeers.some((p) => p.connectionState === 'connected');

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Duo Call"
      className="fixed inset-0 z-50 bg-[#0F0B19] text-white flex flex-col safe-top safe-bottom"
    >
      {/* Top call bar */}
      <div className="px-5 pt-4 pb-3 flex items-center justify-between">
        <div className="min-w-0">
          <div className="text-base font-semibold truncate">{roomName}</div>
          <div className="text-xs text-stone-300">
            {hasConnectedPeer ? formatDuration(elapsedSec) : statusText}
          </div>
        </div>
        <span className="px-2.5 py-1 rounded-full bg-white/10 text-[11px] font-medium">
          {remotePeers.length + 1} in call
        </span>
      </div>

      {errorMsg && (
        <div className="mx-5 px-4 py-3 rounded-2xl bg-red-500/20 border border-red-500/40 text-xs text-red-100 text-center space-y-2.5">
          <p>{errorMsg}</p>
          {permissionBlocked && (
            <button
              type="button"
              onClick={() => {
                startMediaRef.current?.();
              }}
              className="px-4 py-2 rounded-xl bg-white text-stone-900 font-semibold text-xs hover:bg-stone-100"
            >
              Allow Mic / Camera &amp; Retry
            </button>
          )}
        </div>
      )}

      {/* Participant Grid */}
      <div className="flex-1 min-h-0 p-4 relative flex items-center justify-center">
        {remotePeers.length === 0 ? (
          <div className="flex flex-col items-center gap-4 text-center">
            <div className="w-24 h-24 rounded-full bg-accent/30 border-2 border-accent flex items-center justify-center text-3xl font-bold animate-pulse">
              {roomName.slice(0, 1).toUpperCase()}
            </div>
            <div>
              <p className="text-lg font-semibold">{roomName}</p>
              <p className="text-sm text-stone-300 mt-1">{statusText}</p>
            </div>
          </div>
        ) : (
          <div
            className={`w-full h-full grid gap-3 ${
              remotePeers.length === 1
                ? 'grid-cols-1'
                : remotePeers.length <= 4
                  ? 'grid-cols-2'
                  : 'grid-cols-2 sm:grid-cols-3'
            }`}
          >
            {remotePeers.map((peer) => (
              <RemotePeerTile key={peer.memberId} peer={peer} />
            ))}
          </div>
        )}

        {/* Self Preview (PiP) */}
        <div className="absolute right-5 bottom-5 w-28 h-40 rounded-2xl overflow-hidden bg-surface-card border border-white/20 shadow-2xl flex items-center justify-center">
          <video
            ref={localVideoRef}
            autoPlay
            muted
            playsInline
            className={`w-full h-full object-cover ${camEnabled ? 'block' : 'hidden'} ${
              facingMode === 'user' ? 'scale-x-[-1]' : ''
            }`}
          />
          {!camEnabled && (
            <div className="flex flex-col items-center gap-1">
              <span className="w-10 h-10 rounded-full bg-accent/30 flex items-center justify-center font-bold text-sm">
                {myName.slice(0, 1).toUpperCase()}
              </span>
              <span className="text-[10px] text-stone-300">You</span>
            </div>
          )}
        </div>
      </div>

      {/* Bottom Controls */}
      <div className="px-6 pb-8 pt-4 flex items-center justify-center gap-4">
        <button
          type="button"
          onClick={toggleMic}
          aria-label={micMuted ? 'Unmute microphone' : 'Mute microphone'}
          className={`w-14 h-14 rounded-full flex items-center justify-center transition-colors ${
            micMuted ? 'bg-white text-stone-900' : 'bg-white/15 hover:bg-white/25 text-white'
          }`}
        >
          {micMuted ? <MicOffIcon className="w-6 h-6" /> : <MicIcon className="w-6 h-6" />}
        </button>

        <button
          type="button"
          onClick={toggleCamera}
          aria-label={camEnabled ? 'Turn camera off' : 'Turn camera on'}
          className={`w-14 h-14 rounded-full flex items-center justify-center transition-colors ${
            !camEnabled ? 'bg-white/15 hover:bg-white/25 text-white' : 'bg-accent text-white'
          }`}
        >
          {camEnabled ? <VideoIcon className="w-6 h-6" /> : <VideoOffIcon className="w-6 h-6" />}
        </button>

        {camEnabled && (
          <button
            type="button"
            onClick={flipCamera}
            aria-label="Flip camera"
            className="w-14 h-14 rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center justify-center transition-colors"
          >
            <FlipCameraIcon className="w-6 h-6" />
          </button>
        )}

        <button
          type="button"
          onClick={handleHangUp}
          aria-label="End call"
          className="w-16 h-14 rounded-full bg-red-600 hover:bg-red-700 text-white flex items-center justify-center transition-colors shadow-lg"
        >
          <PhoneEndIcon className="w-6 h-6" />
        </button>
      </div>
    </div>
  );
};

function RemotePeerTile({ peer }: { peer: RemotePeerState }) {
  const mediaRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    if (mediaRef.current && peer.stream) {
      mediaRef.current.srcObject = peer.stream;
    }
  }, [peer.stream]);

  return (
    <div className="relative rounded-3xl overflow-hidden bg-[#1B1528] border border-white/10 flex items-center justify-center min-h-[160px]">
      {peer.stream && (
        <video
          ref={mediaRef}
          autoPlay
          playsInline
          className={`w-full h-full object-cover ${peer.hasVideo ? 'block' : 'hidden'}`}
        />
      )}
      {!peer.hasVideo && (
        <div className="flex flex-col items-center gap-2">
          <div className="w-16 h-16 rounded-full bg-emerald-500/25 border border-emerald-400/40 flex items-center justify-center text-2xl font-bold text-emerald-200">
            {peer.name.slice(0, 1).toUpperCase()}
          </div>
          <span className="text-xs text-stone-300">
            {peer.connectionState === 'connected' ? 'Voice connected' : 'Connecting…'}
          </span>
        </div>
      )}
      <div className="absolute left-3 bottom-3 px-2.5 py-1 rounded-full bg-black/55 backdrop-blur-xs text-xs font-medium">
        {peer.name}
      </div>
    </div>
  );
}
