import { useEffect, useState } from 'react';
import { isSafari } from '../speech/support';
import { audioConstraints } from '../speech/useMicrophone';

export interface MicLevel {
  /** 0–1 RMS level, smoothed. */
  level: number;
  /** Peak in the last ~2 s, so the UI can tell "silent mic" from "quiet room". */
  recentPeak: number;
  /** Set when the meter itself could not open the mic. */
  error: string;
}

/**
 * A live input-level reading so people can see the mic is actually picking
 * them up. Runs only while `active` is true (after the user pressed a button)
 * and releases the microphone as soon as it stops.
 */
export function useMicLevel(active: boolean, deviceId = '', options: { allowOnMobile?: boolean } = {}): MicLevel {
  const [state, setState] = useState<MicLevel>({ level: 0, recentPeak: 0, error: '' });
  const { allowOnMobile = false } = options;

  useEffect(() => {
    if (!active || !navigator.mediaDevices?.getUserMedia) return;
    if (!allowOnMobile) {
      // Phones often can't share the mic between speech recognition and a second listener.
      if (window.matchMedia('(pointer: coarse)').matches) return;
      // Safari can drop speech recognition when a second stream opens the mic.
      if (isSafari()) return;
    }

    let cancelled = false;
    let frame = 0;
    let last = 0;
    let stream: MediaStream | null = null;
    let context: AudioContext | null = null;
    const peaks: { t: number; v: number }[] = [];

    navigator.mediaDevices
      .getUserMedia({ audio: audioConstraints(deviceId) })
      .then((media) => {
        if (cancelled) {
          media.getTracks().forEach((track) => track.stop());
          return;
        }
        stream = media;
        context = new AudioContext();
        const analyser = context.createAnalyser();
        analyser.fftSize = 512;
        context.createMediaStreamSource(media).connect(analyser);
        const data = new Uint8Array(analyser.fftSize);
        const tick = (time: number) => {
          frame = requestAnimationFrame(tick);
          if (time - last < 60) return;
          last = time;
          analyser.getByteTimeDomainData(data);
          let sum = 0;
          for (const value of data) sum += ((value - 128) / 128) ** 2;
          const level = Math.min(1, Math.sqrt(sum / data.length) * 4);
          peaks.push({ t: time, v: level });
          while (peaks.length && time - peaks[0].t > 2000) peaks.shift();
          const recentPeak = peaks.reduce((max, p) => Math.max(max, p.v), 0);
          setState({ level, recentPeak, error: '' });
        };
        frame = requestAnimationFrame(tick);
      })
      .catch((err: DOMException) => {
        if (cancelled) return;
        const message =
          err?.name === 'NotAllowedError'
            ? 'Microphone permission is blocked.'
            : err?.name === 'NotFoundError' || err?.name === 'OverconstrainedError'
              ? 'That microphone isn’t available.'
              : err?.name === 'NotReadableError'
                ? 'The microphone is in use by another app or can’t be read.'
                : 'The microphone couldn’t be opened.';
        setState({ level: 0, recentPeak: 0, error: message });
      });

    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((track) => track.stop());
      context?.close().catch(() => undefined);
      setState({ level: 0, recentPeak: 0, error: '' });
    };
  }, [active, deviceId, allowOnMobile]);

  return state;
}
