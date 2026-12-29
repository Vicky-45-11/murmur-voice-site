import { useCallback, useEffect, useRef, useState } from 'react';
import { issue, type SpeechIssue } from './errors';
import { audioConstraints } from './useMicrophone';

export type RecorderPhase = 'idle' | 'requesting-permission' | 'listening' | 'paused' | 'stopped' | 'error';

export interface RecordedSegment {
  blob: Blob;
  index: number;
  /** Seconds of recording before this segment, for timestamps. */
  offset: number;
  final: boolean;
}

interface Options {
  deviceId: string;
  onSegment: (segment: RecordedSegment) => void;
  /** Close each file after this long and start the next, so every request stays small. */
  segmentMs?: number;
  /** Stop after this long below the silence threshold (0 = never). */
  autoStopAfterMs?: number;
  onAutoStop?: () => void;
}

const MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4', 'audio/webm'];
const SILENCE_LEVEL = 0.03;

export function pickMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  return MIME_CANDIDATES.find((t) => MediaRecorder.isTypeSupported?.(t)) ?? '';
}

export function recorderSupported() {
  return typeof window !== 'undefined' && typeof MediaRecorder !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
}

function issueFromMediaError(err: unknown): SpeechIssue {
  const name = (err as DOMException)?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') return issue('permission-denied');
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return issue('no-microphone');
  if (name === 'NotReadableError' || name === 'AbortError') return issue('audio-capture');
  return issue('audio-capture');
}

/**
 * Records the chosen microphone with MediaRecorder, in self-contained segments
 * that can each be transcribed as soon as they close. This is segmented batch
 * transcription, not streaming: text for a segment arrives after it ends.
 */
export function useAudioRecorder({ deviceId, onSegment, segmentMs = 45000, autoStopAfterMs = 0, onAutoStop }: Options) {
  const [phase, setPhase] = useState<RecorderPhase>('idle');
  const [problem, setProblem] = useState<SpeechIssue | null>(null);
  const [level, setLevel] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(0);

  const streamRef = useRef<MediaStream | null>(null);
  const contextRef = useRef<AudioContext | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const frameRef = useRef(0);
  const segmentTimer = useRef<number>();
  const indexRef = useRef(0);
  const offsetRef = useRef(0);
  const segmentStartedRef = useRef(0);
  const segmentElapsedRef = useRef(0);
  const discardRef = useRef(false);
  const stoppingRef = useRef(false);
  const callbacks = useRef({ onSegment, onAutoStop, segmentMs, autoStopAfterMs });
  callbacks.current = { onSegment, onAutoStop, segmentMs, autoStopAfterMs };

  const release = useCallback(() => {
    cancelAnimationFrame(frameRef.current);
    window.clearTimeout(segmentTimer.current);
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    contextRef.current?.close().catch(() => undefined);
    contextRef.current = null;
    recorderRef.current = null;
    setLevel(0);
  }, []);

  const startSegment = useCallback(() => {
    const stream = streamRef.current;
    if (!stream) return;
    const mimeType = pickMimeType();
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType, audioBitsPerSecond: 48000 } : undefined);
    const parts: Blob[] = [];
    const index = indexRef.current;
    const offset = offsetRef.current;
    recorder.ondataavailable = (e) => {
      if (e.data.size) parts.push(e.data);
    };
    recorder.onstop = () => {
      const final = stoppingRef.current;
      const duration = (segmentElapsedRef.current + (performance.now() - segmentStartedRef.current)) / 1000;
      offsetRef.current = offset + duration;
      if (!discardRef.current && parts.length) {
        callbacks.current.onSegment({ blob: new Blob(parts, { type: recorder.mimeType || mimeType || 'audio/webm' }), index, offset, final });
      }
      if (final || discardRef.current) {
        release();
        return;
      }
      indexRef.current += 1;
      startSegment();
    };
    recorderRef.current = recorder;
    segmentStartedRef.current = performance.now();
    segmentElapsedRef.current = 0;
    recorder.start();
    window.clearTimeout(segmentTimer.current);
    segmentTimer.current = window.setTimeout(() => {
      if (recorder.state === 'recording') recorder.stop();
    }, callbacks.current.segmentMs);
  }, [release]);

  const start = useCallback(async () => {
    if (!recorderSupported()) {
      setProblem(issue('unsupported', { message: 'This browser can’t record audio. Upload a file instead.' }));
      setPhase('error');
      return;
    }
    release();
    discardRef.current = false;
    stoppingRef.current = false;
    indexRef.current = 0;
    offsetRef.current = 0;
    setProblem(null);
    setElapsedMs(0);
    setPhase('requesting-permission');
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints(deviceId) });
    } catch (err) {
      setProblem(issueFromMediaError(err));
      setPhase('error');
      return;
    }
    streamRef.current = stream;
    stream.getAudioTracks()[0]?.addEventListener('ended', () => {
      // The device was unplugged or the OS revoked it.
      if (recorderRef.current?.state === 'recording') {
        stoppingRef.current = true;
        recorderRef.current.stop();
      }
      setProblem(issue('audio-capture', { title: 'The microphone disconnected', message: 'Recording stopped because the microphone went away. What was recorded is being transcribed.' }));
      setPhase('error');
    });

    // Level meter and silence detection share the recording stream.
    const context = new AudioContext();
    contextRef.current = context;
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    context.createMediaStreamSource(stream).connect(analyser);
    const data = new Uint8Array(analyser.fftSize);
    let last = 0;
    let quietSince = performance.now();
    const startedAt = performance.now();
    let pausedTotal = 0;
    let pausedAt = 0;
    const tick = (time: number) => {
      frameRef.current = requestAnimationFrame(tick);
      if (time - last < 60) return;
      last = time;
      const rec = recorderRef.current;
      if (rec?.state === 'paused') {
        if (!pausedAt) pausedAt = time;
        quietSince = time;
        return;
      }
      if (pausedAt) {
        pausedTotal += time - pausedAt;
        pausedAt = 0;
      }
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (const v of data) sum += ((v - 128) / 128) ** 2;
      const lvl = Math.min(1, Math.sqrt(sum / data.length) * 4);
      setLevel(lvl);
      setElapsedMs(time - startedAt - pausedTotal);
      if (lvl > SILENCE_LEVEL) quietSince = time;
      const limit = callbacks.current.autoStopAfterMs;
      if (limit && time - quietSince > limit && rec?.state === 'recording') {
        stoppingRef.current = true;
        rec.stop();
        setPhase('stopped');
        callbacks.current.onAutoStop?.();
      }
    };
    frameRef.current = requestAnimationFrame(tick);
    startSegment();
    setPhase('listening');
  }, [deviceId, release, startSegment]);

  const stop = useCallback(() => {
    const rec = recorderRef.current;
    stoppingRef.current = true;
    if (rec && rec.state !== 'inactive') rec.stop();
    else release();
    setPhase('stopped');
  }, [release]);

  const pause = useCallback(() => {
    const rec = recorderRef.current;
    if (rec?.state !== 'recording') return;
    rec.pause();
    window.clearTimeout(segmentTimer.current);
    segmentElapsedRef.current += performance.now() - segmentStartedRef.current;
    setPhase('paused');
  }, []);

  const resume = useCallback(() => {
    const rec = recorderRef.current;
    if (rec?.state !== 'paused') return;
    rec.resume();
    segmentStartedRef.current = performance.now();
    const remaining = Math.max(1000, callbacks.current.segmentMs - segmentElapsedRef.current);
    segmentTimer.current = window.setTimeout(() => {
      if (rec.state === 'recording') rec.stop();
    }, remaining);
    setPhase('listening');
  }, []);

  const cancel = useCallback(() => {
    discardRef.current = true;
    stoppingRef.current = true;
    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') rec.stop();
    else release();
    setPhase('idle');
  }, [release]);

  useEffect(
    () => () => {
      discardRef.current = true;
      const rec = recorderRef.current;
      if (rec && rec.state !== 'inactive') rec.stop();
      release();
    },
    [release],
  );

  return { phase, issue: problem, level, elapsedMs, start, stop, pause, resume, cancel, supported: recorderSupported() };
}
