import { getProvider, MAX_AUDIO_BYTES } from './_lib/config.js';
import { json, problem, rateLimit, upstreamProblem } from './_lib/http.js';

const EXTENSIONS: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/flac': 'flac',
  'video/webm': 'webm',
  'video/mp4': 'mp4',
};

interface Segment {
  start: number;
  end: number;
  text: string;
}

/**
 * POST /api/transcribe?language=ta&task=transcribe|translate&prompt=...
 * Body: raw audio bytes with an audio/* content type.
 * Batch transcription: one request, one response. Not streaming.
 */
export async function POST(request: Request) {
  const provider = getProvider();
  if (!provider) {
    return problem('transcription-unavailable', 'No transcription provider is configured on this server.', 503);
  }
  const limited = rateLimit(request);
  if (limited) return limited;

  const url = new URL(request.url);
  const task = url.searchParams.get('task') === 'translate' ? 'translate' : 'transcribe';
  const language = (url.searchParams.get('language') || '').toLowerCase().slice(0, 3);
  const prompt = (url.searchParams.get('prompt') || '').slice(0, 800);
  const type = (request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const ext = EXTENSIONS[type];
  if (!ext) return problem('unsupported-format', `Audio type “${type || 'unknown'}” isn’t supported.`, 415);

  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > MAX_AUDIO_BYTES) return problem('file-too-large', 'Audio must be under 4 MB per request.', 413);
  const audio = await request.arrayBuffer();
  if (audio.byteLength > MAX_AUDIO_BYTES) return problem('file-too-large', 'Audio must be under 4 MB per request.', 413);
  if (audio.byteLength < 200) return problem('empty-audio', 'The recording was empty.', 400);

  if (task === 'translate' && !provider.translateAudioModel) {
    return problem('translation-unavailable', 'This provider can’t translate audio.', 501);
  }

  const form = new FormData();
  form.append('file', new Blob([audio], { type }), `audio.${ext}`);
  form.append('model', task === 'translate' ? provider.translateAudioModel! : provider.transcribeModel);
  form.append('response_format', 'verbose_json');
  form.append('temperature', '0');
  if (prompt) form.append('prompt', prompt);
  if (language && task === 'transcribe') form.append('language', language);

  const started = Date.now();
  let upstream: Response;
  try {
    upstream = await fetch(`${provider.baseUrl}/audio/${task === 'translate' ? 'translations' : 'transcriptions'}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${provider.apiKey}` },
      body: form,
      signal: AbortSignal.timeout(55_000),
    });
  } catch (err) {
    console.error('transcribe fetch failed', err);
    return problem('provider-unreachable', 'The transcription provider could not be reached.', 504);
  }
  if (!upstream.ok) return upstreamProblem(upstream);

  const data = (await upstream.json()) as { text?: string; language?: string; duration?: number; segments?: Segment[] };
  return json({
    text: (data.text || '').trim(),
    language: data.language || language || null,
    duration: data.duration ?? null,
    segments: (data.segments || []).map((s) => ({ start: s.start, end: s.end, text: s.text.trim() })),
    task,
    provider: provider.label,
    model: task === 'translate' ? provider.translateAudioModel : provider.transcribeModel,
    elapsedMs: Date.now() - started,
  });
}
