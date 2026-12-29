// Client for Murmur's own server routes (/api). Provider keys stay on the server.
import { issue, type SpeechIssue } from './errors';

export interface ServerStatus {
  reachable: boolean;
  transcription: { available: boolean; provider?: string; model?: string; maxBytes?: number; translateToEnglish?: boolean };
  text: { available: boolean; provider?: string; model?: string };
  /** Text translation; works without a key through a free public service. */
  translation: { available: boolean; provider?: string; keyless?: boolean };
}

export interface TranscriptSegment {
  start: number;
  end: number;
  text: string;
}

export interface Transcript {
  text: string;
  language: string | null;
  segments: TranscriptSegment[];
  provider: string;
  model: string;
  elapsedMs: number;
}

const OFFLINE: ServerStatus = { reachable: false, transcription: { available: false }, text: { available: false }, translation: { available: false } };
let statusPromise: Promise<ServerStatus> | null = null;

export function getServerStatus(force = false): Promise<ServerStatus> {
  if (!statusPromise || force) {
    statusPromise = fetch('/api/status', { headers: { accept: 'application/json' } })
      .then(async (res) => {
        if (!res.ok || !res.headers.get('content-type')?.includes('json')) return OFFLINE;
        const body = (await res.json()) as Omit<ServerStatus, 'reachable'>;
        return { reachable: true, ...body, translation: body.translation ?? { available: false } };
      })
      .catch(() => OFFLINE);
  }
  return statusPromise;
}

export class ServerError extends Error {
  constructor(public readonly issue: SpeechIssue, public readonly code: string) {
    super(issue.message);
  }
}

async function toServerError(res: Response): Promise<ServerError> {
  let code = 'provider-error';
  let message = '';
  try {
    const body = (await res.json()) as { error?: { code?: string; message?: string } };
    code = body.error?.code ?? code;
    message = body.error?.message ?? '';
  } catch {
    // not JSON (e.g. static hosting returned HTML)
  }
  if (res.status === 404) return new ServerError(issue('transcription-unavailable', { message: 'This deployment has no server routes, so the high-accuracy engine is off.' }), 'no-server');
  if (code === 'rate-limited') return new ServerError(issue('rate-limited'), code);
  if (code === 'rate-limited' && message) return new ServerError(issue('rate-limited', { message: `${message} Try again later.` }), code);
  if (code === 'transcription-unavailable' || code === 'text-unavailable') return new ServerError(issue('transcription-unavailable'), code);
  if (code === 'file-too-large') return new ServerError(issue('file-too-large'), code);
  return new ServerError(issue('transcription-failed', message ? { message: `${message} Your audio is kept, so you can try again.` } : undefined), code);
}

export async function transcribeAudio(
  audio: Blob,
  options: { language?: string; task?: 'transcribe' | 'translate'; prompt?: string; signal?: AbortSignal } = {},
): Promise<Transcript> {
  const params = new URLSearchParams();
  if (options.language) params.set('language', options.language);
  if (options.task) params.set('task', options.task);
  if (options.prompt) params.set('prompt', options.prompt.slice(0, 800));
  let res: Response;
  try {
    res = await fetch(`/api/transcribe?${params}`, {
      method: 'POST',
      headers: { 'content-type': (audio.type || 'audio/webm').split(';')[0] },
      body: audio,
      signal: options.signal,
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new ServerError(issue('network', { title: 'Couldn’t reach Murmur’s server', message: 'Check your connection and try again. Your recording is kept.' }), 'offline');
  }
  if (!res.ok) throw await toServerError(res);
  return (await res.json()) as Transcript;
}

export async function processText(body: {
  action: 'translate' | 'refine';
  text: string;
  target?: string;
  targetCode?: string;
  source?: string;
  style?: string;
}) {
  let res: Response;
  try {
    res = await fetch('/api/text', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  } catch {
    throw new ServerError(issue('network', { title: 'Couldn’t reach Murmur’s server', message: 'Check your connection and try again.' }), 'offline');
  }
  if (!res.ok) {
    const err = await toServerError(res);
    if (body.action === 'translate' && err.code !== 'rate-limited') throw new ServerError(issue('translation-failed', { message: err.issue.message }), err.code);
    throw err;
  }
  return (await res.json()) as { text: string; provider: string; model: string };
}
