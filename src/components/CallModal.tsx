import React, { useEffect, useRef, useState } from 'react';
import { User } from '../types';
import { Phone, PhoneOff, Video, VideoOff, Mic, MicOff } from 'lucide-react';
import { useRealtime } from '../contexts/RealtimeContext';

type CallSignal = {
  type: 'call:offer' | 'call:answer' | 'call:candidate' | 'call:hangup';
  chatId: string;
  callId: string;
  callType: 'audio' | 'video';
  senderId: string;
  targetUserId: string;
  offer?: RTCSessionDescriptionInit;
  answer?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
};

interface CallModalProps {
  isOpen: boolean;
  onClose: () => void;
  targetUser: User;
  currentUser: User;
  callType: 'audio' | 'video';
  chatId: string;
  initialSignal?: CallSignal;
}

const servers = {
  iceServers: [
    {
      urls: ['stun:stun1.l.google.com:19302', 'stun:stun2.l.google.com:19302'],
    },
  ],
  iceCandidatePoolSize: 10,
};

export default function CallModal({ isOpen, onClose, targetUser, currentUser, callType, chatId, initialSignal }: CallModalProps) {
  const { send: sendRealtime, subscribe } = useRealtime();
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [isMuted, setIsMuted] = useState(false);
  const [isVideoOff, setIsVideoOff] = useState(callType === 'audio');
  const [callStatus, setCallStatus] = useState<'calling' | 'ringing' | 'connected' | 'ended'>(initialSignal ? 'ringing' : 'calling');
  const [isReceiving, setIsReceiving] = useState(Boolean(initialSignal));

  const localVideoRef = useRef<HTMLVideoElement>(null);
  const remoteVideoRef = useRef<HTMLVideoElement>(null);
  const pc = useRef<RTCPeerConnection | null>(null);
  const callIdRef = useRef(initialSignal?.callId || crypto.randomUUID());
  const initialSignalRef = useRef(initialSignal);
  const localStreamRef = useRef<MediaStream | null>(null);
  const startedRef = useRef(false);

  useEffect(() => {
    if (localVideoRef.current && localStream) localVideoRef.current.srcObject = localStream;
  }, [localStream]);

  useEffect(() => {
    if (remoteVideoRef.current && remoteStream) remoteVideoRef.current.srcObject = remoteStream;
  }, [remoteStream]);

  useEffect(() => {
    if (!isOpen) return;
    sendRealtime({ type: 'subscribe', chatId });

    const unsubscribe = subscribe((event) => {
      if (event.chatId !== chatId || event.callId !== callIdRef.current || event.senderId === currentUser.uid) return;
      if (event.type === 'call:answer' && event.answer && pc.current && !pc.current.currentRemoteDescription) {
        pc.current.setRemoteDescription(new RTCSessionDescription(event.answer));
      }
      if (event.type === 'call:candidate' && event.candidate && pc.current) {
        pc.current.addIceCandidate(new RTCIceCandidate(event.candidate)).catch((error) => {
          console.error('Error adding ICE candidate:', error);
        });
      }
      if (event.type === 'call:hangup') {
        closeCall(false);
      }
    });

    if (!initialSignalRef.current && !startedRef.current) {
      startedRef.current = true;
      startCaller().catch((error) => {
        console.error('Error starting call:', error);
        closeCall(true);
      });
    }

    return () => {
      unsubscribe();
      cleanup();
    };
  }, [isOpen]);

  const createPeerConnection = (stream: MediaStream) => {
    const connection = new RTCPeerConnection(servers);
    stream.getTracks().forEach((track) => connection.addTrack(track, stream));
    connection.ontrack = (event) => {
      setRemoteStream(event.streams[0]);
      setCallStatus('connected');
    };
    connection.onicecandidate = (event) => {
      if (!event.candidate) return;
      sendRealtime({
        type: 'call:candidate',
        chatId,
        callId: callIdRef.current,
        callType,
        targetUserId: targetUser.uid,
        candidate: event.candidate.toJSON(),
      });
    };
    pc.current = connection;
    return connection;
  };

  const startLocalMedia = async () => {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: callType === 'video',
      audio: true,
    });
    setLocalStream(stream);
    localStreamRef.current = stream;
    return stream;
  };

  const startCaller = async () => {
    const stream = await startLocalMedia();
    const connection = createPeerConnection(stream);
    const offer = await connection.createOffer();
    await connection.setLocalDescription(offer);
    sendRealtime({
      type: 'call:offer',
      chatId,
      callId: callIdRef.current,
      callType,
      targetUserId: targetUser.uid,
      offer,
    });
  };

  const handleAnswer = async () => {
    const signal = initialSignalRef.current;
    if (!signal?.offer || startedRef.current) return;
    startedRef.current = true;
    setIsReceiving(false);
    const stream = await startLocalMedia();
    const connection = createPeerConnection(stream);
    await connection.setRemoteDescription(new RTCSessionDescription(signal.offer));
    const answer = await connection.createAnswer();
    await connection.setLocalDescription(answer);
    setCallStatus('connected');
    sendRealtime({
      type: 'call:answer',
      chatId,
      callId: callIdRef.current,
      callType,
      targetUserId: targetUser.uid,
      answer,
    });
  };

  const closeCall = (notifyPeer: boolean) => {
    if (notifyPeer) {
      sendRealtime({
        type: 'call:hangup',
        chatId,
        callId: callIdRef.current,
        callType,
        targetUserId: targetUser.uid,
      });
    }
    cleanup();
    setCallStatus('ended');
    onClose();
  };

  const cleanup = () => {
    localStreamRef.current?.getTracks().forEach((track) => track.stop());
    localStreamRef.current = null;
    pc.current?.close();
    pc.current = null;
  };

  const toggleMute = () => {
    const audioTrack = localStreamRef.current?.getAudioTracks()[0];
    if (audioTrack) {
      audioTrack.enabled = isMuted;
      setIsMuted(!isMuted);
    }
  };

  const toggleVideo = () => {
    const videoTrack = localStreamRef.current?.getVideoTracks()[0];
    if (videoTrack && callType === 'video') {
      videoTrack.enabled = isVideoOff;
      setIsVideoOff(!isVideoOff);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-black/90 z-50 flex flex-col items-center justify-center">
      <div className="absolute top-8 text-center text-white">
        <h2 className="text-2xl font-semibold mb-2">{targetUser.displayName}</h2>
        <p className="text-gray-400 capitalize">{callStatus}...</p>
      </div>

      <div className="relative w-full max-w-4xl aspect-video bg-gray-900 rounded-2xl overflow-hidden shadow-2xl">
        {callType === 'video' ? (
          <video
            ref={remoteVideoRef}
            autoPlay
            playsInline
            className="w-full h-full object-cover"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center">
            <div className="w-32 h-32 bg-gray-800 rounded-full flex items-center justify-center">
              <span className="text-5xl text-white">{targetUser.displayName?.charAt(0) || '?'}</span>
            </div>
          </div>
        )}

        {callType === 'video' && (
          <div className="absolute bottom-4 right-4 w-48 aspect-video bg-gray-800 rounded-xl overflow-hidden border-2 border-gray-700 shadow-lg">
            <video
              ref={localVideoRef}
              autoPlay
              playsInline
              muted
              className="w-full h-full object-cover"
            />
          </div>
        )}
      </div>

      <div className="absolute bottom-12 flex items-center gap-6">
        {isReceiving ? (
          <>
            <button
              onClick={handleAnswer}
              className="p-4 rounded-full bg-green-500 text-white hover:bg-green-600 transition-colors"
            >
              <Phone className="w-8 h-8" />
            </button>
            <button
              onClick={() => closeCall(true)}
              className="p-4 rounded-full bg-red-500 text-white hover:bg-red-600 transition-colors"
            >
              <PhoneOff className="w-8 h-8" />
            </button>
          </>
        ) : (
          <>
            <button
              onClick={toggleMute}
              className={`p-4 rounded-full transition-colors ${isMuted ? 'bg-red-500 text-white' : 'bg-gray-700 text-white hover:bg-gray-600'}`}
            >
              {isMuted ? <MicOff className="w-6 h-6" /> : <Mic className="w-6 h-6" />}
            </button>

            {callType === 'video' && (
              <button
                onClick={toggleVideo}
                className={`p-4 rounded-full transition-colors ${isVideoOff ? 'bg-red-500 text-white' : 'bg-gray-700 text-white hover:bg-gray-600'}`}
              >
                {isVideoOff ? <VideoOff className="w-6 h-6" /> : <Video className="w-6 h-6" />}
              </button>
            )}

            <button
              onClick={() => closeCall(true)}
              className="p-4 rounded-full bg-red-500 text-white hover:bg-red-600 transition-colors"
            >
              <PhoneOff className="w-8 h-8" />
            </button>
          </>
        )}
      </div>
    </div>
  );
}
