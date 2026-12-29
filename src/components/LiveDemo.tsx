import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_DICTIONARY, DEFAULT_SNIPPETS, SAMPLES, STYLES } from '../content';
import { autoEdit, punctuatePhrase, type Entry, type Style } from '../lib/autoEdit';
import { readStored, usePrefersReducedMotion, writeStored } from '../lib/hooks';
import { useMicLevel } from '../lib/useMicLevel';
import { MAX_FILE_BYTES, prepareAudio } from '../speech/audioFile';
import { issue as makeIssue, type RecoveryAction, type SpeechIssue } from '../speech/errors';
import { LANGUAGES, baseLanguage, defaultLanguage } from '../speech/languages';
import { ServerError, getServerStatus, transcribeAudio, type ServerStatus, type TranscriptSegment } from '../speech/server';
import { TARGETS, translate, translationRoute, type TranslationRoute } from '../speech/translate';
import { recorderSupported, useAudioRecorder, type RecordedSegment } from '../speech/useAudioRecorder';
import { useMicrophone } from '../speech/useMicrophone';
import { useSpeechRecognition, type FinalPhrase } from '../speech/useSpeechRecognition';
import EntryEditor from './EntryEditor';
import { MicIcon } from './Hero';
import IssuePanel from './IssuePanel';
import MicCheck from './MicCheck';
import SectionHeading from './SectionHeading';
import Waveform from './Waveform';

type Engine = 'browser' | 'cloud';

interface Recent {
  id: string;
  text: string;
  at: number;
}

interface TimedSegment extends TranscriptSegment {
  source: string;
}

const LOW_CONFIDENCE = 0.5;
const AUTO = 'auto';

function countWords(text: string) {
  return text.trim() ? text.trim().split(/\s+/).length : 0;
}

function formatClock(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function formatStamp(seconds: number) {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export default function LiveDemo() {
  const reduced = usePrefersReducedMotion();
  const [raw, setRaw] = useState('');
  const [undoStack, setUndoStack] = useState<string[]>([]);
  const [style, setStyle] = useState<Style>(() => readStored('murmur.style', 'casual'));
  const [lang, setLang] = useState(() => readStored('murmur.lang', defaultLanguage()));
  const [engine, setEngine] = useState<Engine>(() => readStored('murmur.engine', 'browser'));
  const [autoPunctuate, setAutoPunctuate] = useState(() => readStored('murmur.autoPunctuate', true));
  const [dictionary, setDictionary] = useState<Entry[]>(() => readStored('murmur.dictionary', DEFAULT_DICTIONARY));
  const [snippets, setSnippets] = useState<Entry[]>(() => readStored('murmur.snippets', DEFAULT_SNIPPETS));
  const [recent, setRecent] = useState<Recent[]>(() => readStored('murmur.recent', []));
  const [target, setTarget] = useState<string>(() => readStored('murmur.translateTo', ''));
  const [copied, setCopied] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [spokenWords, setSpokenWords] = useState(0);
  const [lastConfidence, setLastConfidence] = useState(1);
  const [showMicCheck, setShowMicCheck] = useState(false);
  const [server, setServer] = useState<ServerStatus | null>(null);
  const [cloudIssue, setCloudIssue] = useState<SpeechIssue | null>(null);
  const [pendingSegments, setPendingSegments] = useState(0);
  const [uploadLabel, setUploadLabel] = useState('');
  const [segments, setSegments] = useState<TimedSegment[]>([]);
  const [notice, setNotice] = useState('');
  const sampleIndex = useRef(0);
  const playTimer = useRef<number>();
  const fileInput = useRef<HTMLInputElement>(null);
  const failedBlobs = useRef<RecordedSegment[]>([]);
  const takeSnapshot = useRef('');
  const mic = useMicrophone();

  const recognitionLang = lang === AUTO ? defaultLanguage() : lang;
  const english = recognitionLang.startsWith('en');
  // Latest text, readable synchronously when several phrases arrive at once.
  const rawRef = useRef(raw);
  rawRef.current = raw;

  useEffect(() => writeStored('murmur.style', style), [style]);
  useEffect(() => writeStored('murmur.lang', lang), [lang]);
  useEffect(() => writeStored('murmur.engine', engine), [engine]);
  useEffect(() => writeStored('murmur.autoPunctuate', autoPunctuate), [autoPunctuate]);
  useEffect(() => writeStored('murmur.dictionary', dictionary), [dictionary]);
  useEffect(() => writeStored('murmur.snippets', snippets), [snippets]);
  useEffect(() => writeStored('murmur.recent', recent), [recent]);
  useEffect(() => writeStored('murmur.translateTo', target), [target]);
  useEffect(() => () => window.clearInterval(playTimer.current), []);
  useEffect(() => {
    getServerStatus().then(setServer);
  }, []);

  const cloudAvailable = !!server?.transcription.available && recorderSupported();
  // Fall back to the browser engine if the server engine isn't available here.
  useEffect(() => {
    if (server && !cloudAvailable && engine === 'cloud') setEngine('browser');
  }, [server, cloudAvailable, engine]);
  // "Auto-detect" only exists for the server engine.
  useEffect(() => {
    if (engine === 'browser' && lang === AUTO) setLang(defaultLanguage());
  }, [engine, lang]);

  const appendText = useCallback((text: string, confidence: number, punctuate: boolean) => {
    const phrase = punctuate ? punctuatePhrase(text, english) : text.trim();
    if (!phrase) return;
    const current = rawRef.current;
    const next = `${current} ${phrase}`.trim();
    rawRef.current = next;
    setUndoStack((stack) => [...stack.slice(-49), current]);
    setRaw(next);
    setSpokenWords((words) => words + countWords(text));
    // Chrome reports 0 when it has no estimate; only flag real low scores.
    setLastConfidence(confidence > 0 ? confidence : 1);
  }, [english]);

  const appendPhrase = useCallback(
    ({ text, confidence }: FinalPhrase) => appendText(text, confidence, autoPunctuate),
    [appendText, autoPunctuate],
  );
  const speech = useSpeechRecognition({ lang: recognitionLang, onFinal: appendPhrase, autoStopAfterMs: 60000 });

  // Personal vocabulary: the spellings you taught Murmur steer Whisper too.
  const vocabulary = useMemo(
    () => [...new Set(dictionary.map((d) => d.to.trim()).filter(Boolean))].join(', '),
    [dictionary],
  );

  // ---- Server engine: each recorded segment is transcribed in order.
  const queue = useRef<Promise<void>>(Promise.resolve());
  const transcribeSegment = useCallback(
    (segment: RecordedSegment, label = 'recording') => {
      setPendingSegments((n) => n + 1);
      queue.current = queue.current.then(async () => {
        try {
          const result = await transcribeAudio(segment.blob, {
            language: lang === AUTO ? undefined : baseLanguage(lang),
            prompt: vocabulary,
          });
          if (result.text) appendText(result.text, 1, false);
          setSegments((list) => [
            ...list,
            ...result.segments.map((s) => ({ ...s, start: s.start + segment.offset, end: s.end + segment.offset, source: label })),
          ]);
        } catch (err) {
          failedBlobs.current.push(segment);
          setCloudIssue(err instanceof ServerError ? err.issue : makeIssue('transcription-failed'));
        } finally {
          setPendingSegments((n) => n - 1);
        }
      });
    },
    [appendText, lang, vocabulary],
  );
  const recorder = useAudioRecorder({
    deviceId: mic.deviceId,
    onSegment: (segment) => transcribeSegment(segment),
    autoStopAfterMs: 60000,
    onAutoStop: () => setNotice('Stopped after a minute of silence, so the mic isn’t left on.'),
  });

  const browserActive = speech.status === 'listening';
  const cloudActive = recorder.phase === 'listening' || recorder.phase === 'requesting-permission';
  const active = engine === 'browser' ? browserActive : cloudActive;
  const paused = engine === 'browser' ? speech.phase === 'paused' : recorder.phase === 'paused';
  const capturing = active || paused;

  // Level meter for the browser engine. It opens a second, read-only stream on
  // the default mic once recognition has the mic, and keeps it across restarts.
  const [meterOn, setMeterOn] = useState(false);
  useEffect(() => {
    if (speech.audioActive) setMeterOn(true);
    if (!browserActive) setMeterOn(false);
  }, [speech.audioActive, browserActive]);
  const meter = useMicLevel(engine === 'browser' && meterOn);
  const level = engine === 'browser' ? meter.level : recorder.level;

  // Session timer (browser engine) for the words-per-minute readout.
  const listeningNow = engine === 'browser' && speech.phase === 'listening';
  useEffect(() => {
    if (!listeningNow) return;
    const startedAt = Date.now() - elapsed;
    const timer = window.setInterval(() => setElapsed(Date.now() - startedAt), 250);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- restart only when listening toggles
  }, [listeningNow]);
  const clockMs = engine === 'browser' ? elapsed : recorder.elapsedMs;

  // Diagnose a silent session from real signals: the meter and the time since the last words.
  const [hint, setHint] = useState('');
  const peakSince = useRef({ peak: 0, since: Date.now() });
  useEffect(() => {
    if (!listeningNow) {
      setHint('');
      peakSince.current = { peak: 0, since: Date.now() };
      return;
    }
    peakSince.current.peak = Math.max(peakSince.current.peak, meter.level);
  }, [listeningNow, meter.level]);
  useEffect(() => {
    if (!listeningNow) return;
    const timer = window.setInterval(() => {
      const quietFor = Date.now() - Math.max(speech.lastResultAt, peakSince.current.since);
      if (quietFor < 8000) return setHint('');
      if (meterOn && peakSince.current.peak < 0.02) {
        setHint('Your microphone is sending silence. It may be muted, or your system default input is a different mic.');
      } else if (meterOn && peakSince.current.peak > 0.12) {
        setHint('Sound is reaching the mic but no words are coming back. Check the language matches what you speak, or try the high-accuracy engine.');
      }
      peakSince.current = { peak: 0, since: Date.now() - 4000 };
    }, 2000);
    return () => window.clearInterval(timer);
  }, [listeningNow, meterOn, speech.lastResultAt]);

  const liveRaw = browserActive && speech.interim ? `${raw} ${speech.interim}`.trim() : raw;
  const result = useMemo(
    () => autoEdit(liveRaw, { style, dictionary, snippets }),
    [liveRaw, style, dictionary, snippets],
  );

  // Keep each finished dictation so it isn't lost when you start the next one.
  const busy = capturing || pendingSegments > 0;
  const wasBusy = useRef(false);
  const latestText = useRef(result.text);
  latestText.current = result.text;
  useEffect(() => {
    if (wasBusy.current && !busy && latestText.current) {
      const text = latestText.current;
      setRecent((items) =>
        items[0]?.text === text ? items : [{ id: `r-${Date.now()}`, text, at: Date.now() }, ...items].slice(0, 5),
      );
    }
    wasBusy.current = busy;
  }, [busy]);

  // ---- Translation of the cleaned text.
  const [translation, setTranslation] = useState<{ text: string; route: TranslationRoute; for: string } | null>(null);
  const [translating, setTranslating] = useState(false);
  const [translateIssue, setTranslateIssue] = useState<SpeechIssue | null>(null);
  const [routeInfo, setRouteInfo] = useState<TranslationRoute | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null);
  const translateSource = lang === AUTO ? 'en' : recognitionLang;
  useEffect(() => {
    setTranslation(null);
    setTranslateIssue(null);
    if (!target) return setRouteInfo(null);
    translationRoute(translateSource, target).then(setRouteInfo);
  }, [target, translateSource]);

  const runTranslate = useCallback(async () => {
    const text = latestText.current;
    if (!target || !text) return;
    setTranslating(true);
    setTranslateIssue(null);
    try {
      const out = await translate(text, translateSource, target, (f) => setDownloadProgress(f < 1 ? f : null));
      setTranslation({ text: out.text, route: out.route, for: text });
    } catch (err) {
      setTranslateIssue(err instanceof ServerError ? err.issue : makeIssue('translation-failed'));
    } finally {
      setTranslating(false);
      setDownloadProgress(null);
    }
  }, [target, translateSource]);

  // After the first translation (a click), keep it in step once dictation pauses.
  useEffect(() => {
    if (!translation || busy || translating || translation.for === result.text || !result.text) return;
    const timer = window.setTimeout(runTranslate, 700);
    return () => window.clearTimeout(timer);
  }, [busy, result.text, runTranslate, translating, translation]);

  const stopSample = () => {
    window.clearInterval(playTimer.current);
    setPlaying(false);
  };

  const resetSession = () => {
    setElapsed(0);
    setSpokenWords(0);
    setLastConfidence(1);
  };

  const playSample = () => {
    if (capturing) stopCapture();
    stopSample();
    resetSession();
    setUndoStack([]);
    setSegments([]);
    const words = SAMPLES[sampleIndex.current % SAMPLES.length].split(' ');
    sampleIndex.current += 1;
    if (reduced) {
      setRaw(words.join(' '));
      return;
    }
    setRaw('');
    setPlaying(true);
    let i = 0;
    playTimer.current = window.setInterval(() => {
      i += 1;
      setRaw(words.slice(0, i).join(' '));
      if (i >= words.length) stopSample();
    }, 110);
  };

  const startCapture = () => {
    stopSample();
    setNotice('');
    setCloudIssue(null);
    if (!raw) {
      resetSession();
      setSegments([]);
    }
    takeSnapshot.current = rawRef.current;
    if (engine === 'browser') speech.start();
    else void recorder.start();
  };

  function stopCapture() {
    if (engine === 'browser') speech.stop();
    else recorder.stop();
  }

  const toggleMic = () => {
    if (capturing) stopCapture();
    else startCapture();
  };

  const togglePause = () => {
    if (engine === 'browser') {
      if (paused) speech.resume();
      else speech.pause();
    } else if (paused) recorder.resume();
    else recorder.pause();
  };

  /** Stop and throw away everything said since the mic was turned on. */
  const cancelCapture = () => {
    if (engine === 'browser') speech.cancel();
    else recorder.cancel();
    setRaw(takeSnapshot.current);
    rawRef.current = takeSnapshot.current;
    setNotice('Discarded that take.');
  };

  const keyActions = useRef({ toggleMic, cancelCapture, togglePause, capturing });
  keyActions.current = { toggleMic, cancelCapture, togglePause, capturing };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.repeat) return;
      if (event.code === 'Space' && event.ctrlKey && event.shiftKey) {
        event.preventDefault();
        keyActions.current.toggleMic();
      } else if (event.code === 'KeyP' && event.altKey && event.shiftKey && keyActions.current.capturing) {
        event.preventDefault();
        keyActions.current.togglePause();
      } else if (event.key === 'Escape' && keyActions.current.capturing) {
        keyActions.current.cancelCapture();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const undo = () => {
    if (!undoStack.length) return;
    setRaw(undoStack[undoStack.length - 1]);
    setUndoStack(undoStack.slice(0, -1));
    setLastConfidence(1);
  };

  const clear = () => {
    stopSample();
    setRaw('');
    setUndoStack([]);
    setSegments([]);
    setTranslation(null);
    resetSession();
  };

  const copy = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      window.setTimeout(() => setCopied((current) => (current === key ? null : current)), 1600);
    } catch {
      setCopied(null);
    }
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setCloudIssue(null);
    if (file.size > MAX_FILE_BYTES) {
      setCloudIssue(makeIssue('file-too-large', { message: 'Files up to 200 MB are supported. Trim the audio and try again.' }));
      return;
    }
    setUploadLabel(`Preparing ${file.name}…`);
    try {
      const { chunks } = await prepareAudio(file, server?.transcription.maxBytes ?? 4 * 1024 * 1024);
      setUploadLabel(`Transcribing ${file.name} (${chunks.length} part${chunks.length > 1 ? 's' : ''})…`);
      chunks.forEach((chunk, index) =>
        transcribeSegment({ blob: chunk.blob, offset: chunk.offset, index, final: index === chunks.length - 1 }, file.name),
      );
      await queue.current;
    } catch {
      setCloudIssue(makeIssue('transcription-failed', { title: 'That file couldn’t be read', message: 'The browser couldn’t decode this audio. Try MP3, WAV, M4A, OGG or WebM.' }));
    } finally {
      setUploadLabel('');
      if (fileInput.current) fileInput.current.value = '';
    }
  };

  const retryFailed = () => {
    const failed = failedBlobs.current;
    failedBlobs.current = [];
    setCloudIssue(null);
    failed.forEach((segment) => transcribeSegment(segment));
  };

  const currentIssue: SpeechIssue | null = engine === 'browser' ? speech.issue : recorder.issue ?? cloudIssue;
  const onIssueAction = (action: RecoveryAction) => {
    if (action === 'retry') {
      if (engine === 'cloud' && failedBlobs.current.length) retryFailed();
      else {
        speech.reset();
        setCloudIssue(null);
        startCapture();
      }
    } else if (action === 'mic-check') setShowMicCheck(true);
    else if (action === 'switch-engine') {
      speech.reset();
      setCloudIssue(null);
      setEngine(engine === 'browser' ? 'cloud' : 'browser');
    } else if (action === 'upload') fileInput.current?.click();
    else if (action === 'change-language') document.getElementById('speech-lang')?.focus();
  };
  const unavailableActions: RecoveryAction[] = cloudAvailable ? [] : ['upload', ...(engine === 'browser' ? (['switch-engine'] as RecoveryAction[]) : [])];

  const { fillers, corrections, snippets: snippetHits, dictionary: dictionaryHits } = result.stats;
  const chips = [
    fillers && `${fillers} filler${fillers > 1 ? 's' : ''} removed`,
    corrections && `${corrections} correction${corrections > 1 ? 's' : ''} applied`,
    snippetHits && `${snippetHits} snippet${snippetHits > 1 ? 's' : ''} expanded`,
    dictionaryHits && `${dictionaryHits} dictionary fix${dictionaryHits > 1 ? 'es' : ''}`,
  ].filter(Boolean) as string[];

  const minutes = clockMs / 60000;
  const wpm = clockMs > 5000 && spokenWords ? Math.round(spokenWords / minutes) : null;
  const sessionLine = `${formatClock(clockMs)} · ${spokenWords} word${spokenWords === 1 ? '' : 's'}${wpm ? ` · ${wpm} wpm` : ''}`;

  let status: string;
  if (engine === 'browser') {
    if (speech.phase === 'unsupported') status = 'Live dictation isn’t available in this browser.';
    else if (speech.phase === 'requesting-permission') status = 'Allow microphone access in your browser’s prompt.';
    else if (speech.phase === 'connecting') status = speech.notice || 'Starting the microphone…';
    else if (speech.phase === 'listening') status = speech.notice || (speech.hearing ? 'Hearing you…' : 'Listening. Start talking whenever you’re ready.');
    else if (speech.phase === 'paused') status = speech.notice || 'Paused. Press Resume to keep going.';
    else if (speech.phase === 'processing') status = 'Finishing the last phrase…';
    else if (speech.notice || notice) status = speech.notice || notice;
    else if (spokenWords) status = `Last session ${sessionLine}`;
    else status = 'Press the mic (or Ctrl + Shift + Space) and talk. Pauses become sentence breaks.';
  } else if (recorder.phase === 'requesting-permission') status = 'Allow microphone access in your browser’s prompt.';
  else if (recorder.phase === 'listening') status = 'Recording. Text arrives about every 45 seconds and when you stop.';
  else if (recorder.phase === 'paused') status = 'Paused. Press Resume to keep recording.';
  else if (uploadLabel) status = uploadLabel;
  else if (pendingSegments > 0) status = `Transcribing ${pendingSegments} part${pendingSegments > 1 ? 's' : ''}…`;
  else if (notice) status = notice;
  else if (spokenWords) status = `Last session ${sessionLine}`;
  else status = `Press the mic to record, or upload an audio file. Transcribed by ${server?.transcription.provider ?? 'the server'}.`;

  const engineLabel = engine === 'browser' ? 'Live: browser speech service' : `High accuracy: ${server?.transcription.provider ?? 'server'}`;
  const recordingStatus = engine === 'browser' ? speech.phase : recorder.phase;
  const routeLabel = (route: TranslationRoute | null) =>
    route === 'on-device' ? 'on your device (Chrome built-in AI)' : route === 'server' ? `by ${server?.translation.provider ?? 'the server'}` : '';

  return (
    <section className="section demo-section" id="demo" aria-labelledby="demo-title">
      <div className="container">
        <SectionHeading
          id="demo-title"
          eyebrow="Live demo"
          title={
            <>
              Talk like a person. <em>Read like an editor.</em>
            </>
          }
          body="Press the mic and say something the way you’d actually say it, ums and all. Or play a sample, upload a recording, or type messy text into the left side."
        />

        <div className="demo-card">
          <div className="engine-row" role="radiogroup" aria-label="Transcription engine">
            <button
              type="button"
              role="radio"
              aria-checked={engine === 'browser'}
              className={`engine-option ${engine === 'browser' ? 'is-active' : ''}`}
              disabled={capturing}
              onClick={() => setEngine('browser')}
            >
              <strong>Live</strong>
              <span>Words as you speak, via your browser’s speech service</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={engine === 'cloud'}
              className={`engine-option ${engine === 'cloud' ? 'is-active' : ''}`}
              disabled={capturing || !cloudAvailable}
              onClick={() => setEngine('cloud')}
            >
              <strong>High accuracy</strong>
              <span>
                {cloudAvailable
                  ? `Whisper via ${server?.transcription.provider}. Better with accents and mixed languages; text after each segment`
                  : !server
                    ? 'Checking the server…'
                    : !recorderSupported()
                      ? 'This browser can’t record audio'
                      : 'Not set up on this deployment (needs a provider key on the server)'}
              </span>
            </button>
          </div>

          <div className="demo-toolbar">
            <div className="demo-controls">
              <button
                type="button"
                className={`mic-btn ${active ? 'is-listening' : ''}`}
                onClick={toggleMic}
                disabled={engine === 'browser' && speech.phase === 'unsupported'}
                aria-pressed={capturing}
                aria-keyshortcuts="Control+Shift+Space"
              >
                {active ? <Waveform active bars={6} /> : <MicIcon />}
                <span>{capturing ? 'Stop' : engine === 'browser' ? 'Start dictating' : 'Start recording'}</span>
                {capturing && <span className="mic-clock">{formatClock(clockMs)}</span>}
              </button>
              {capturing && (
                <>
                  <button type="button" className="btn btn-outline" onClick={togglePause} aria-keyshortcuts="Alt+Shift+P">
                    {paused ? 'Resume' : 'Pause'}
                  </button>
                  <button type="button" className="btn btn-ghost" onClick={cancelCapture} aria-keyshortcuts="Escape">
                    Cancel
                  </button>
                </>
              )}
              {!capturing && (
                <button type="button" className="btn btn-outline" onClick={playing ? stopSample : playSample}>
                  {playing ? 'Stop sample' : 'Play a sample'}
                </button>
              )}
              {!capturing && cloudAvailable && (
                <button type="button" className="btn btn-outline" onClick={() => fileInput.current?.click()} disabled={!!uploadLabel}>
                  Upload audio
                </button>
              )}
              <input
                ref={fileInput}
                type="file"
                accept="audio/*,video/webm,video/mp4"
                hidden
                onChange={(e) => onFile(e.target.files?.[0])}
              />
              <button type="button" className="btn btn-ghost" onClick={undo} disabled={!undoStack.length || playing}>
                Undo last phrase
              </button>
              <button type="button" className="btn btn-ghost" onClick={clear} disabled={!raw}>
                Clear
              </button>
            </div>
            <div className="segmented" role="radiogroup" aria-label="Writing style">
              {STYLES.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={style === option.id}
                  className={style === option.id ? 'is-active' : ''}
                  title={option.hint}
                  onClick={() => setStyle(option.id)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>

          <div className="demo-settings">
            <label className="field-inline" htmlFor="speech-lang">
              <span>I’m speaking</span>
              <select id="speech-lang" value={lang} onChange={(e) => setLang(e.target.value)} disabled={capturing}>
                {engine === 'cloud' && <option value={AUTO}>Detect automatically</option>}
                {LANGUAGES.map((option) => (
                  <option key={option.code} value={option.code}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field-inline" htmlFor="translate-to">
              <span>Translate to</span>
              <select id="translate-to" value={target} onChange={(e) => setTarget(e.target.value)}>
                <option value="">Off</option>
                {TARGETS.filter((t) => t.code !== baseLanguage(translateSource) || lang === AUTO).map((t) => (
                  <option key={t.code} value={t.code}>
                    {t.label}
                  </option>
                ))}
              </select>
            </label>
            {engine === 'browser' && (
              <label className="toggle" htmlFor="auto-punctuate">
                <input
                  id="auto-punctuate"
                  type="checkbox"
                  checked={autoPunctuate}
                  onChange={(e) => setAutoPunctuate(e.target.checked)}
                />
                <span>Pauses end sentences</span>
              </label>
            )}
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowMicCheck((v) => !v)} aria-expanded={showMicCheck}>
              Mic check
            </button>
            <span className="shortcut-hint">
              <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Space</kbd> start/stop · <kbd>Alt</kbd> + <kbd>Shift</kbd> + <kbd>P</kbd> pause ·{' '}
              <kbd>Esc</kbd> cancel
            </span>
          </div>

          {showMicCheck && (
            <MicCheck
              mic={mic}
              lang={recognitionLang}
              engineLabel={engineLabel}
              recordingStatus={recordingStatus}
              onClose={() => setShowMicCheck(false)}
            />
          )}

          {currentIssue ? (
            <IssuePanel issue={currentIssue} onAction={onIssueAction} unavailable={unavailableActions} />
          ) : (
            <div className="demo-status">
              {capturing && (
                <span className="level" aria-hidden="true">
                  <i style={{ transform: `scaleX(${Math.max(0.04, level)})` }} />
                </span>
              )}
              <p role="status">{status}</p>
              {capturing && <span className="session-line">{sessionLine}</span>}
            </div>
          )}
          {hint && !currentIssue && (
            <p className="confidence-hint">
              {hint}{' '}
              <button type="button" className="link-btn" onClick={() => setShowMicCheck(true)}>
                Open mic check
              </button>
            </p>
          )}
          {lastConfidence < LOW_CONFIDENCE && (
            <p className="confidence-hint">
              That last phrase came through unclear. Use <strong>Undo last phrase</strong> and say it again, or add the
              word to your Dictionary below.
            </p>
          )}

          <div className="demo-panes">
            <div className="pane">
              <label htmlFor="raw-input" className="pane-label">
                What you said {browserActive && <span className="live-dot">Live</span>}
              </label>
              {browserActive ? (
                <div id="raw-input" className="live-transcript" aria-live="off">
                  {raw}
                  {speech.interim && <span className="interim-inline"> {speech.interim}</span>}
                  <span className="caret" aria-hidden="true" />
                </div>
              ) : (
                <textarea
                  id="raw-input"
                  value={raw}
                  onChange={(event) => {
                    stopSample();
                    setRaw(event.target.value);
                  }}
                  placeholder="um so hey can we move the sync to 3 no wait 4 period"
                  rows={7}
                />
              )}
            </div>
            <div className="pane pane-output">
              <div className="pane-head">
                <span className="pane-label" id="output-label">
                  What Murmur writes
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => copy(result.text, 'output')}
                  disabled={!result.text}
                >
                  {copied === 'output' ? 'Copied' : 'Copy'}
                </button>
              </div>
              <div className="output" aria-labelledby="output-label" aria-live={browserActive ? 'off' : 'polite'}>
                {result.text ? result.text : <span className="placeholder">Your clean text shows up here.</span>}
              </div>
              <ul className="chips" aria-label="Edits applied">
                {chips.map((chip) => (
                  <li key={chip}>{chip}</li>
                ))}
              </ul>
            </div>
          </div>

          {target && (
            <div className="translation">
              <div className="pane-head">
                <span className="pane-label" id="translation-label">
                  {TARGETS.find((t) => t.code === target)?.label} translation
                  {translation && <span className="route-tag">translated {routeLabel(translation.route)}</span>}
                </span>
                <div className="translation-actions">
                  {translation && (
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => copy(translation.text, 'translation')}>
                      {copied === 'translation' ? 'Copied' : 'Copy'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    onClick={runTranslate}
                    disabled={!result.text || translating || routeInfo === 'none'}
                  >
                    {translating ? (downloadProgress !== null ? `Downloading language pack ${Math.round(downloadProgress * 100)}%` : 'Translating…') : translation ? 'Translate again' : 'Translate'}
                  </button>
                </div>
              </div>
              {translateIssue ? (
                <IssuePanel issue={translateIssue} onAction={() => runTranslate()} />
              ) : routeInfo === 'none' ? (
                <p className="translation-note">
                  Translation can’t reach a service right now. Check your connection and reload the page.
                </p>
              ) : (
                <div className="output translation-output" aria-labelledby="translation-label" aria-live="polite">
                  {translation ? (
                    translation.text
                  ) : (
                    <span className="placeholder">
                      Press Translate. {routeInfo ? `It will be translated ${routeLabel(routeInfo)}.` : ''} After that it keeps up as you dictate.
                      {routeInfo === 'server' && server?.translation.keyless &&
                        ' Only the written text is sent to MyMemory for translation, never your audio, and only after you press Translate.'}
                    </span>
                  )}
                </div>
              )}
            </div>
          )}

          {segments.length > 0 && (
            <details className="tips timestamps">
              <summary>Timestamps ({segments.length} segments)</summary>
              <ol>
                {segments.map((s, i) => (
                  <li key={`${s.start}-${i}`}>
                    <time>{formatStamp(s.start)}</time> {s.text}
                  </li>
                ))}
              </ol>
            </details>
          )}

          {recent.length > 0 && (
            <div className="recent">
              <div className="recent-head">
                <h3>Recent dictations</h3>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRecent([])}>
                  Clear all
                </button>
              </div>
              <ul>
                {recent.map((item) => (
                  <li key={item.id}>
                    <p>{item.text}</p>
                    <div className="recent-actions">
                      <time dateTime={new Date(item.at).toISOString()}>
                        {new Date(item.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                      </time>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => copy(item.text, item.id)}>
                        {copied === item.id ? 'Copied' : 'Copy'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        aria-label="Remove this dictation"
                        onClick={() => setRecent((items) => items.filter((entry) => entry.id !== item.id))}
                      >
                        Remove
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="demo-lists">
            <EntryEditor
              title="Dictionary"
              description="When it mishears a word, teach it the right spelling. The high-accuracy engine also uses these as vocabulary hints."
              fromLabel="Heard as"
              toLabel="Write as"
              entries={dictionary}
              onChange={setDictionary}
            />
            <EntryEditor
              title="Snippets"
              description="Say a cue, get the full text"
              fromLabel="Cue"
              toLabel="Expands to"
              entries={snippets}
              onChange={setSnippets}
            />
          </div>

          <details className="tips">
            <summary>Tips for better accuracy</summary>
            <ul>
              <li>Pick the language and accent closest to how you speak. English (India) is noticeably better for Indian English than English (US).</li>
              <li>
                Mixing languages (Tanglish, Hinglish)? The live engine writes everything in one script: with Tamil selected, English words
                come out in Tamil script. Pick English (India) for mostly-English speech, or use the high-accuracy engine.
              </li>
              <li>Speak at a normal pace in full phrases, and pause briefly where a sentence should end.</li>
              <li>Use a headset or sit close to the mic; the level bar should move when you talk. Mic check shows what the browser actually hears.</li>
              <li>If a name or term keeps coming out wrong, add what it hears to the Dictionary.</li>
              <li>Say “comma”, “question mark” or “new paragraph” for exact punctuation; say “no wait” or “scratch that” to correct yourself.</li>
            </ul>
          </details>

          <p className="demo-fineprint">
            The mic only turns on when you press the button, and your browser asks first. Live dictation uses your browser’s
            built-in speech service; Chrome and Edge process audio on Google’s or Microsoft’s servers. The high-accuracy engine
            sends your recording to Murmur’s server, which passes it to {server?.transcription.provider ?? 'a transcription provider'} and
            keeps nothing. Cleanup runs locally with simple rules, not an AI model{english ? '' : ', and its rules are written for English'}.
          </p>
        </div>
      </div>
    </section>
  );
}
