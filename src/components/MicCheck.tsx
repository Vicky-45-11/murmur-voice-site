import { useEffect, useRef, useState } from 'react';
import { useMicLevel } from '../lib/useMicLevel';
import { languageLabel } from '../speech/languages';
import { getServerStatus, type ServerStatus } from '../speech/server';
import { describeBrowserEngine, getRecognitionCtor, inAppBrowser, inFrame, type BrowserEngineInfo } from '../speech/support';
import { onDeviceAvailability } from '../speech/translate';
import { recorderSupported } from '../speech/useAudioRecorder';
import type { useMicrophone } from '../speech/useMicrophone';
import { useSpeechRecognition } from '../speech/useSpeechRecognition';

interface Props {
  mic: ReturnType<typeof useMicrophone>;
  lang: string;
  engineLabel: string;
  recordingStatus: string;
  onClose: () => void;
}

type Verdict = 'waiting' | 'good' | 'quiet' | 'silent';

function Row({ label, value, tone }: { label: string; value: React.ReactNode; tone?: 'ok' | 'warn' | 'bad' }) {
  return (
    <div className="diag-row">
      <dt>{label}</dt>
      <dd className={tone ? `is-${tone}` : undefined}>{value}</dd>
    </div>
  );
}

/** A real microphone check: every value here is read from the browser. */
export default function MicCheck({ mic, lang, engineLabel, recordingStatus, onClose }: Props) {
  const [testing, setTesting] = useState(false);
  const [engine, setEngine] = useState<BrowserEngineInfo | null>(null);
  const [server, setServer] = useState<ServerStatus | null>(null);
  const [translator, setTranslator] = useState<string>('checking');
  const [verdict, setVerdict] = useState<Verdict>('waiting');
  const [heard, setHeard] = useState('');
  const peakRef = useRef(0);
  const meter = useMicLevel(testing, mic.deviceId, { allowOnMobile: true });
  const recognition = useSpeechRecognition({
    lang,
    onFinal: ({ text }) => setHeard((current) => `${current} ${text}`.trim()),
    autoStopAfterMs: 8000,
  });
  const recognising = recognition.status === 'listening';

  useEffect(() => {
    describeBrowserEngine().then(setEngine);
    getServerStatus(true).then(setServer);
    onDeviceAvailability('en', 'es').then(setTranslator);
  }, []);

  useEffect(() => {
    if (!testing) return;
    peakRef.current = 0;
    setVerdict('waiting');
    const timer = window.setTimeout(() => {
      const peak = peakRef.current;
      setVerdict(peak > 0.15 ? 'good' : peak > 0.02 ? 'quiet' : 'silent');
    }, 3500);
    return () => window.clearTimeout(timer);
  }, [testing, mic.deviceId]);
  useEffect(() => {
    peakRef.current = Math.max(peakRef.current, meter.level);
    if (verdict !== 'waiting' && meter.level > 0.15 && verdict !== 'good') setVerdict('good');
  }, [meter.level, verdict]);

  const supported = !!getRecognitionCtor();
  const app = inAppBrowser();
  const permissionTone = mic.permission === 'granted' ? 'ok' : mic.permission === 'denied' ? 'bad' : 'warn';
  const verdictText: Record<Verdict, string> = {
    waiting: 'Say a few words…',
    good: 'Your microphone is picking you up well.',
    quiet: 'Very quiet. Move closer or raise the input volume in system settings.',
    silent: 'No signal. The mic may be muted, or a different input is selected in your system.',
  };

  return (
    <section className="mic-check" aria-labelledby="mic-check-title">
      <div className="mic-check-head">
        <h3 id="mic-check-title">Microphone check</h3>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
          Close
        </button>
      </div>

      <dl className="diag">
        <Row label="Secure page" value={window.isSecureContext ? 'Yes' : 'No: the mic needs https'} tone={window.isSecureContext ? 'ok' : 'bad'} />
        <Row label="Permission" value={mic.permission === 'unknown' ? 'Not reported by this browser' : mic.permission} tone={permissionTone} />
        <Row
          label="Live recognition"
          value={supported ? (app ? `Present, but ${app} usually blocks it` : 'Supported') : 'Not supported in this browser'}
          tone={supported && !app ? 'ok' : 'bad'}
        />
        <Row label="Browser speech service" value={engine ? `${engine.browser}: ${engine.processing}` : 'Checking…'} tone={engine ? (engine.reliable ? undefined : 'warn') : undefined} />
        <Row label="Recording (high-accuracy)" value={recorderSupported() ? 'Supported' : 'Not supported'} tone={recorderSupported() ? 'ok' : 'bad'} />
        <Row
          label="Server transcription"
          value={!server ? 'Checking…' : server.transcription.available ? `${server.transcription.provider}` : server.reachable ? 'Not configured on this deployment' : 'No server on this deployment'}
          tone={server?.transcription.available ? 'ok' : 'warn'}
        />
        <Row
          label="Translation service"
          value={!server ? 'Checking…' : server.translation.available ? server.translation.provider : 'Unavailable'}
          tone={server?.translation.available ? 'ok' : 'warn'}
        />
        <Row
          label="On-device translation"
          value={translator === 'checking' ? 'Checking…' : translator === 'unavailable' ? 'Not available (needs desktop Chrome 138+)' : `Available (${translator})`}
          tone={translator === 'unavailable' ? 'warn' : translator === 'checking' ? undefined : 'ok'}
        />
        <Row label="Selected engine" value={engineLabel} />
        <Row label="Recording status" value={recordingStatus} />
        {inFrame && <Row label="Embedded" value="This page is inside another site, which may block the mic" tone="warn" />}
      </dl>

      <div className="mic-check-devices">
        <label className="field-inline" htmlFor="mic-device">
          <span>Microphone</span>
          <select id="mic-device" value={mic.deviceId} onChange={(e) => mic.setDeviceId(e.target.value)}>
            <option value="">System default</option>
            {mic.devices
              .filter((d) => d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications')
              .map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label}
                </option>
              ))}
          </select>
        </label>
        {mic.devices.length === 0 && <span className="diag-note">No inputs listed yet.</span>}
        {mic.permission !== 'granted' && (
          <button type="button" className="btn btn-outline btn-sm" onClick={mic.requestAccess}>
            Allow microphone
          </button>
        )}
      </div>
      <p className="diag-note">
        Live browser dictation always listens to your system default input; the browser doesn’t let sites choose. Your choice here
        applies to the microphone test and the high-accuracy recorder.
      </p>

      <div className="mic-check-tests">
        <div className="mic-test">
          <button type="button" className="btn btn-outline btn-sm" onClick={() => setTesting((t) => !t)} aria-pressed={testing}>
            {testing ? 'Stop mic test' : 'Test microphone'}
          </button>
          {testing && (
            <>
              <span className="level level-wide" aria-hidden="true">
                <i style={{ transform: `scaleX(${Math.max(0.03, meter.level)})` }} />
              </span>
              <span role="status" className="diag-note">
                {meter.error || verdictText[verdict]}
              </span>
            </>
          )}
        </div>
        <div className="mic-test">
          <button
            type="button"
            className="btn btn-outline btn-sm"
            disabled={!supported}
            onClick={() => {
              if (recognising) recognition.stop();
              else {
                setHeard('');
                recognition.start();
              }
            }}
          >
            {recognising ? 'Stop' : `Test recognition (${languageLabel(lang)})`}
          </button>
          <span role="status" className="diag-note">
            {recognition.issue
              ? recognition.issue.title
              : recognising
                ? heard || recognition.interim || 'Listening…'
                : heard
                  ? `Heard: “${heard}”`
                  : recognition.phase === 'completed'
                    ? 'Nothing was recognised.'
                    : ''}
          </span>
        </div>
      </div>
    </section>
  );
}
