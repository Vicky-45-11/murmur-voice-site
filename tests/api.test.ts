// @vitest-environment node
import { afterEach, describe, expect, test, vi } from 'vitest';
import { GET as status } from '../api/status';
import { POST as transcribe } from '../api/transcribe';
import { POST as text } from '../api/text';

const audio = (bytes = 1000, type = 'audio/webm') =>
  new Request('http://x/api/transcribe?language=ta&prompt=Murmur', {
    method: 'POST',
    headers: { 'content-type': type, 'x-forwarded-for': `10.0.0.${Math.floor(Math.random() * 250)}` },
    body: new Uint8Array(bytes),
  });

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('without provider keys', () => {
  test('status reports nothing configured and leaks no secrets', async () => {
    vi.stubEnv('GROQ_API_KEY', '');
    vi.stubEnv('OPENAI_API_KEY', '');
    const body = await status().json();
    expect(body).toEqual({
      transcription: { available: false },
      text: { available: false },
      translation: { available: true, provider: 'MyMemory (free public service)', keyless: true },
    });
  });
  test('transcribe answers 503 with an honest code', async () => {
    vi.stubEnv('GROQ_API_KEY', '');
    vi.stubEnv('OPENAI_API_KEY', '');
    const res = await transcribe(audio());
    expect(res.status).toBe(503);
    expect((await res.json()).error.code).toBe('transcription-unavailable');
  });
});

describe('keyless translation', () => {
  const req = (body: object) => new Request('http://x/api/text', { method: 'POST', headers: { 'x-forwarded-for': `11.0.0.${Math.floor(Math.random() * 250)}` }, body: JSON.stringify(body) });

  test('translates text through MyMemory when no key is set, sending text only', async () => {
    vi.stubEnv('GROQ_API_KEY', '');
    vi.stubEnv('OPENAI_API_KEY', '');
    const fetchMock = vi.fn(async (url: string) => {
      const u = new URL(url);
      expect(u.origin + u.pathname).toBe('https://api.mymemory.translated.net/get');
      expect(u.searchParams.get('langpair')).toBe('en|ta');
      return new Response(JSON.stringify({ responseStatus: 200, responseData: { translatedText: `TA(${u.searchParams.get('q')})` } }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const res = await text(req({ action: 'translate', text: 'Hello there. How are you?', source: 'en', targetCode: 'ta', target: 'Tamil' }));
    const body = await res.json();
    expect(body.text).toBe('TA(Hello there. How are you?)');
    expect(body.provider).toMatch(/MyMemory/);
  });

  test('splits long text into pieces under the 500-byte limit', async () => {
    vi.stubEnv('GROQ_API_KEY', '');
    vi.stubEnv('OPENAI_API_KEY', '');
    const sizes: number[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const q = new URL(url).searchParams.get('q')!;
      sizes.push(new TextEncoder().encode(q).length);
      return new Response(JSON.stringify({ responseStatus: 200, responseData: { translatedText: 'x' } }));
    }));
    const long = Array.from({ length: 40 }, (_, i) => `நான் இன்று காலை வேலைக்கு சென்றேன் ${i}.`).join(' ');
    await text(req({ action: 'translate', text: long, source: 'ta', targetCode: 'en' }));
    expect(sizes.length).toBeGreaterThan(1);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(500);
  });

  test('reports the daily quota honestly', async () => {
    vi.stubEnv('GROQ_API_KEY', '');
    vi.stubEnv('OPENAI_API_KEY', '');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ responseStatus: 429, quotaFinished: true, responseData: { translatedText: 'MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY' } }))));
    const res = await text(req({ action: 'translate', text: 'hi', source: 'en', targetCode: 'ta' }));
    expect(res.status).toBe(429);
    expect((await res.json()).error.code).toBe('rate-limited');
  });

  test('refine still needs a key', async () => {
    vi.stubEnv('GROQ_API_KEY', '');
    vi.stubEnv('OPENAI_API_KEY', '');
    const res = await text(req({ action: 'refine', text: 'hi' }));
    expect(res.status).toBe(503);
  });
});

describe('with a provider key', () => {
  test('status never includes the key', async () => {
    vi.stubEnv('GROQ_API_KEY', 'gsk_secret');
    const raw = await status().text();
    expect(raw).not.toContain('gsk_secret');
    expect(JSON.parse(raw).transcription.available).toBe(true);
  });

  test('forwards audio to the provider and normalises the reply', async () => {
    vi.stubEnv('GROQ_API_KEY', 'gsk_secret');
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const form = init.body as FormData;
      expect(form.get('model')).toBe('whisper-large-v3-turbo');
      expect(form.get('language')).toBe('ta');
      expect(form.get('prompt')).toBe('Murmur');
      expect((init.headers as Record<string, string>).authorization).toBe('Bearer gsk_secret');
      return new Response(JSON.stringify({ text: ' வணக்கம் ', language: 'tamil', segments: [{ start: 0, end: 1.2, text: ' வணக்கம்' }] }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const res = await transcribe(audio());
    const body = await res.json();
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.groq.com/openai/v1/audio/transcriptions');
    expect(body.text).toBe('வணக்கம்');
    expect(body.segments).toEqual([{ start: 0, end: 1.2, text: 'வணக்கம்' }]);
  });

  test('translate task uses the translations endpoint and model', async () => {
    vi.stubEnv('GROQ_API_KEY', 'k');
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ text: 'hello' })));
    vi.stubGlobal('fetch', fetchMock);
    const req = new Request('http://x/api/transcribe?task=translate', { method: 'POST', headers: { 'content-type': 'audio/ogg' }, body: new Uint8Array(500) });
    await transcribe(req);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/audio\/translations$/);
    expect((init.body as FormData).get('model')).toBe('whisper-large-v3');
  });

  test('rejects oversized and unsupported audio before calling the provider', async () => {
    vi.stubEnv('GROQ_API_KEY', 'k');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect((await transcribe(audio(5 * 1024 * 1024))).status).toBe(413);
    expect((await transcribe(audio(1000, 'text/plain'))).status).toBe(415);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('maps provider rate limits and auth failures', async () => {
    vi.stubEnv('GROQ_API_KEY', 'k');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('slow down', { status: 429 })));
    expect((await (await transcribe(audio())).json()).error.code).toBe('rate-limited');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('bad key', { status: 401 })));
    expect((await (await transcribe(audio())).json()).error.code).toBe('provider-auth');
  });

  test('text translation sends a translation prompt and returns the text', async () => {
    vi.stubEnv('GROQ_API_KEY', 'k');
    const fetchMock = vi.fn(async (_u: string, init: RequestInit) => {
      const payload = JSON.parse(String(init.body));
      expect(payload.messages[0].content).toMatch(/Translate the user's text into English/);
      expect(payload.messages[1].content).toBe('naan nalla irukken');
      return new Response(JSON.stringify({ choices: [{ message: { content: 'I am fine' } }] }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const res = await text(new Request('http://x/api/text', { method: 'POST', body: JSON.stringify({ action: 'translate', text: 'naan nalla irukken', target: 'English' }) }));
    expect((await res.json()).text).toBe('I am fine');
  });

  test('rate limits a single client', async () => {
    vi.stubEnv('GROQ_API_KEY', 'k');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ text: 'x' }))));
    const make = () => new Request('http://x/api/transcribe', { method: 'POST', headers: { 'content-type': 'audio/webm', 'x-forwarded-for': '9.9.9.9' }, body: new Uint8Array(500) });
    let last = 200;
    for (let i = 0; i < 31; i += 1) last = (await transcribe(make())).status;
    expect(last).toBe(429);
  });
});
