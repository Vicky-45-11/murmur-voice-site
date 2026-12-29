import { useCallback, useEffect, useRef, useState } from 'react';
import { issue, issueFromRecognitionError, type SpeechIssue } from './errors';
import { claimRecognition, releaseRecognition } from './lease';
import {
  getRecognitionCtor,
  inAppBrowser,
  inFrame,
  isAndroid,
  type Recognition,
  type SpeechAlternative,
  type SpeechResult,
} from './support';

/**
 * The recording state machine.
 *
 *   idle ─start→ connecting ─(prompt)→ requesting-permission
 *                connecting / requesting-permission ─audio→ listening
 *   listening ─pause→ paused ─resume→ connecting
 *   listening ─stop→ processing ─end→ completed
 *   any ─fatal error→ error        any ─cancel→ idle
 */
export type SpeechPhase =
  | 'unsupported'
  | 'idle'
  | 'requesting-permission'
  | 'connecting'
  | 'listening'
  | 'paused'
  | 'processing'
  | 'completed'
  | 'error';

/** The four-state status the rest of the site was written against. */
export type SpeechStatus = 'idle' | 'listening' | 'unsupported' | 'error';

export interface FinalPhrase {
  text: string;
  confidence: number;
}

export interface SpeechOptions {
  lang: string;
  onFinal: (phrase: FinalPhrase) => void;
  /** Stop on its own after this long without any recognised words (0 = never). */
  autoStopAfterMs?: number;
}

const ACTIVE: SpeechPhase[] = ['requesting-permission', 'connecting', 'listening', 'processing'];
const MAX_QUIET_RESTARTS = 8; // sessions in a row that ended without audio
const AUDIO_WATCHDOG_MS = 6000;
const START_TIMEOUT_MS = 15000;

function bestAlternative(result: SpeechResult): SpeechAlternative {
  let best = result[0];
  for (let i = 1; i < result.length; i += 1) {
    if (result[i] && result[i].confidence > best.confidence) best = result[i];
  }
  return best;
}

function initialPhase(): SpeechPhase {
  return getRecognitionCtor() ? 'idle' : 'unsupported';
}

export function useSpeechRecognition({ lang, onFinal, autoStopAfterMs = 0 }: SpeechOptions) {
  const [phase, setPhase] = useState<SpeechPhase>(initialPhase);
  const [interim, setInterim] = useState('');
  const [issueState, setIssue] = useState<SpeechIssue | null>(null);
  const [notice, setNotice] = useState('');
  const [hearing, setHearing] = useState(false);
  const [audioActive, setAudioActive] = useState(false);
  const [lastResultAt, setLastResultAt] = useState(0);

  const idRef = useRef(Symbol('speech'));
  const recognitionRef = useRef<Recognition | null>(null);
  const wantedRef = useRef(false);
  /** What the phase becomes when the current session ends without being reopened. */
  const endPhaseRef = useRef<SpeechPhase>('completed');
  const restartTimer = useRef<number>();
  const watchdogTimer = useRef<number>();
  const silenceTimer = useRef<number>();
  const quietRestarts = useRef(0);
  const onFinalRef = useRef(onFinal);
  const langRef = useRef(lang);
  const autoStopRef = useRef(autoStopAfterMs);

  useEffect(() => {
    onFinalRef.current = onFinal;
    langRef.current = lang;
    autoStopRef.current = autoStopAfterMs;
  }, [onFinal, lang, autoStopAfterMs]);

  const clearTimers = () => {
    window.clearTimeout(restartTimer.current);
    window.clearTimeout(watchdogTimer.current);
    window.clearTimeout(silenceTimer.current);
  };

  /** Drop the current session without letting its events reach us. */
  const detach = useCallback(() => {
    clearTimers();
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    if (recognition) {
      recognition.onend = null;
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onstart = null;
      recognition.onaudiostart = null;
      recognition.onspeechstart = null;
      try {
        recognition.abort();
      } catch {
        // already ended
      }
    }
    setInterim('');
    setHearing(false);
    setAudioActive(false);
  }, []);

  const armSilenceStop = useCallback(() => {
    window.clearTimeout(silenceTimer.current);
    const ms = autoStopRef.current;
    if (!ms || !wantedRef.current) return;
    silenceTimer.current = window.setTimeout(() => {
      if (!wantedRef.current) return;
      setNotice(`Stopped after ${Math.round(ms / 1000)} seconds without speech, so the mic isn’t left on.`);
      wantedRef.current = false;
      endPhaseRef.current = 'completed';
      setPhase('processing');
      recognitionRef.current?.stop();
    }, ms);
  }, []);

  const fail = useCallback(
    (problem: SpeechIssue) => {
      wantedRef.current = false;
      releaseRecognition(idRef.current);
      detach();
      setIssue(problem);
      setPhase('error');
    },
    [detach],
  );

  const open = useCallback(
    (isRestart: boolean) => {
      const Ctor = getRecognitionCtor();
      if (!Ctor) {
        setPhase('unsupported');
        return;
      }
      const recognition = new Ctor();
      recognition.lang = langRef.current;
      // Chrome on Android repeats and merges results in continuous mode, so
      // there we take one phrase per session and reopen after each pause.
      recognition.continuous = !isAndroid();
      recognition.interimResults = true;
      recognition.maxAlternatives = 3;
      // Results already handed over in this session, so a browser that re-sends
      // finished results (Chrome on Android does) can't duplicate words.
      const committed = new Set<number>();
      // Chrome on Android sends each final result as the whole session so far
      // ("send the", "send the file"); keep only the new words.
      let sessionText = '';
      let pendingText = '';
      let heardAudio = false;
      let gotWords = false;
      const commit = (raw: string, confidence: number) => {
        let text = raw.trim();
        const lower = text.toLowerCase();
        const seen = sessionText.toLowerCase();
        if (seen.split(' ').length >= 3 && lower === seen) return;
        if (seen && lower.length > seen.length && lower.startsWith(`${seen} `)) text = text.slice(seen.length).trim();
        if (!text) return;
        sessionText = `${sessionText} ${text}`.trim();
        onFinalRef.current({ text, confidence });
      };

      const isCurrent = () => recognitionRef.current === recognition;

      recognition.onstart = () => {
        if (!isCurrent()) return;
        setPhase((current) => (current === 'requesting-permission' || current === 'connecting' ? 'listening' : current));
      };
      recognition.onaudiostart = () => {
        if (!isCurrent()) return;
        heardAudio = true;
        window.clearTimeout(watchdogTimer.current);
        setAudioActive(true);
        setNotice((current) => (current.startsWith('The microphone hasn’t started') ? '' : current));
        setPhase((current) => (current === 'requesting-permission' || current === 'connecting' ? 'listening' : current));
      };
      recognition.onspeechstart = () => {
        if (isCurrent()) setHearing(true);
      };
      recognition.onresult = (event) => {
        if (!isCurrent()) return;
        let pending = '';
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const result = event.results[i];
          const alternative = bestAlternative(result);
          if (result.isFinal) {
            if (committed.has(i)) continue;
            committed.add(i);
            commit(alternative.transcript, alternative.confidence);
          } else {
            pending += alternative.transcript;
          }
        }
        gotWords = true;
        quietRestarts.current = 0;
        pendingText = pending.trim();
        setInterim(pendingText);
        setHearing(true);
        setLastResultAt(Date.now());
        armSilenceStop();
      };
      recognition.onerror = (event) => {
        if (!isCurrent()) return;
        if (isRestart && event.error === 'not-allowed') {
          // Safari and iOS refuse to reopen the mic without a fresh tap.
          wantedRef.current = false;
          endPhaseRef.current = 'paused';
          setNotice('Paused after a silence. Press the mic to keep going.');
          return;
        }
        const problem = issueFromRecognitionError(event.error, { inFrame });
        if (!problem) return; // no-speech, aborted: the onend restart handles it
        // Commit what was heard before the failure; it is real text.
        if (pendingText) commit(pendingText, 0);
        pendingText = '';
        fail(problem);
      };
      recognition.onend = () => {
        if (!isCurrent()) return;
        // Some engines end the session without finalising the last words.
        if (pendingText) commit(pendingText, 0);
        pendingText = '';
        recognitionRef.current = null;
        window.clearTimeout(watchdogTimer.current);
        setInterim('');
        setHearing(false);
        setAudioActive(false);
        // Browsers end a session after a pause or about a minute of audio.
        // Reopen it so long dictation keeps going until the user presses stop.
        if (wantedRef.current) {
          quietRestarts.current = heardAudio || gotWords ? 0 : quietRestarts.current + 1;
          if (quietRestarts.current >= MAX_QUIET_RESTARTS) {
            fail(issue('terminated'));
            return;
          }
          // Back off when sessions keep ending without audio, instead of hammering the service.
          const delay = Math.min(2000, 150 * 2 ** quietRestarts.current);
          restartTimer.current = window.setTimeout(() => open(true), delay);
          return;
        }
        releaseRecognition(idRef.current);
        clearTimers();
        setPhase((current) => (current === 'error' ? current : endPhaseRef.current));
      };

      recognitionRef.current = recognition;
      try {
        recognition.start();
      } catch {
        recognitionRef.current = null;
        fail(issue('start-failed'));
        return;
      }
      if (!isRestart) {
        window.clearTimeout(watchdogTimer.current);
        watchdogTimer.current = window.setTimeout(() => {
          if (!isCurrent() || heardAudio) return;
          setNotice(
            'The microphone hasn’t started yet. If your browser is asking for permission, allow it; otherwise another app may be holding the mic.',
          );
          // Still nothing: the speech service accepted start() but never began
          // listening. Say so instead of showing "listening" forever.
          watchdogTimer.current = window.setTimeout(() => {
            if (isCurrent() && !heardAudio) {
              setNotice('');
              fail(
                issue('terminated', {
                  title: 'Live dictation never started',
                  message:
                    'The browser accepted the request, but its speech service never began listening. This happens in browsers without a working speech service and when another app holds the mic.',
                }),
              );
            }
          }, START_TIMEOUT_MS - AUDIO_WATCHDOG_MS);
        }, AUDIO_WATCHDOG_MS);
      }
    },
    [armSilenceStop, fail],
  );

  const begin = useCallback(
    () => {
      detach();
      if (!getRecognitionCtor()) {
        setPhase('unsupported');
        setIssue(issue(inAppBrowser() ? 'in-app-browser' : 'unsupported'));
        return;
      }
      if (typeof window !== 'undefined' && window.isSecureContext === false) {
        setIssue(issue('insecure-context'));
        setPhase('error');
        return;
      }
      claimRecognition(idRef.current, () => {
        // Another dictation on this page took over the recognizer.
        wantedRef.current = false;
        detach();
        setNotice('Stopped because dictation started somewhere else on the page.');
        setPhase('idle');
      });
      wantedRef.current = true;
      quietRestarts.current = 0;
      endPhaseRef.current = 'completed';
      setIssue(null);
      setNotice('');
      setPhase('connecting');
      // Ask the Permissions API in parallel; start() must stay inside the user's click.
      navigator.permissions
        ?.query({ name: 'microphone' as PermissionName })
        .then((status) => {
          if (status.state === 'prompt' && wantedRef.current) {
            setPhase((current) => (current === 'connecting' ? 'requesting-permission' : current));
          }
        })
        .catch(() => undefined);
      open(false);
      armSilenceStop();
    },
    [armSilenceStop, detach, open],
  );

  /** Only ever call from a user action, so the mic never opens without one. */
  const start = useCallback(() => begin(), [begin]);

  const stop = useCallback(() => {
    wantedRef.current = false;
    endPhaseRef.current = 'completed';
    window.clearTimeout(restartTimer.current);
    window.clearTimeout(silenceTimer.current);
    const recognition = recognitionRef.current;
    if (recognition) {
      setPhase('processing');
      recognition.stop(); // stop() flushes the last phrase as final
    } else {
      releaseRecognition(idRef.current);
      setPhase((current) => (ACTIVE.includes(current) || current === 'paused' ? 'completed' : current));
    }
  }, []);

  const pause = useCallback(() => {
    if (!wantedRef.current) return;
    wantedRef.current = false;
    endPhaseRef.current = 'paused';
    window.clearTimeout(restartTimer.current);
    window.clearTimeout(silenceTimer.current);
    const recognition = recognitionRef.current;
    if (recognition) recognition.stop();
    else {
      releaseRecognition(idRef.current);
      setPhase('paused');
    }
  }, []);

  const resume = useCallback(() => begin(), [begin]);

  /** Stop at once and throw away what hasn't been finalised. */
  const cancel = useCallback(() => {
    wantedRef.current = false;
    releaseRecognition(idRef.current);
    detach();
    setNotice('');
    setPhase((current) => (current === 'unsupported' ? current : 'idle'));
  }, [detach]);

  const reset = useCallback(() => {
    setIssue(null);
    setNotice('');
    setPhase((current) => (current === 'error' || current === 'completed' ? initialPhase() : current));
  }, []);

  useEffect(
    () => () => {
      wantedRef.current = false;
      releaseRecognition(idRef.current);
      detach();
    },
    [detach],
  );

  const status: SpeechStatus =
    phase === 'unsupported' ? 'unsupported' : phase === 'error' ? 'error' : ACTIVE.includes(phase) ? 'listening' : 'idle';

  return {
    phase,
    status,
    interim,
    issue: issueState,
    /** Message of the current issue, for components that only show text. */
    error: issueState?.message ?? '',
    notice,
    hearing,
    audioActive,
    lastResultAt,
    start,
    stop,
    pause,
    resume,
    cancel,
    reset,
  };
}
