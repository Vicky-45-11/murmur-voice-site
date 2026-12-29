// Free, keyless text translation through MyMemory (mymemory.translated.net).
// Used only when no AI provider key is configured. Receives text the user has
// already dictated and chose to translate; never audio.

const ENDPOINT = 'https://api.mymemory.translated.net/get';
const MAX_BYTES = 480; // the API accepts at most 500 bytes per request

const byteLength = (s: string) => new TextEncoder().encode(s).length;

/** Split on sentence ends, then on spaces, so every piece fits one request. */
export function splitForMyMemory(text: string): string[] {
  const sentences = text.match(/[^.!?।\n]+[.!?।]*\s*|\n+/g) ?? [text];
  const pieces: string[] = [];
  let current = '';
  const push = () => {
    if (current.trim()) pieces.push(current.trim());
    current = '';
  };
  for (const sentence of sentences) {
    if (byteLength(current + sentence) <= MAX_BYTES) {
      current += sentence;
      continue;
    }
    push();
    if (byteLength(sentence) <= MAX_BYTES) {
      current = sentence;
      continue;
    }
    for (const word of sentence.split(/(\s+)/)) {
      if (byteLength(current + word) > MAX_BYTES) push();
      current += word;
    }
  }
  push();
  return pieces;
}

export class MyMemoryError extends Error {
  constructor(public readonly kind: 'quota' | 'failed', message: string) {
    super(message);
  }
}

export async function translateWithMyMemory(text: string, source: string, target: string): Promise<string> {
  const out: string[] = [];
  for (const piece of splitForMyMemory(text)) {
    const url = `${ENDPOINT}?${new URLSearchParams({ q: piece, langpair: `${source}|${target}` })}`;
    let res: Response;
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    } catch {
      throw new MyMemoryError('failed', 'The free translation service could not be reached.');
    }
    const data = (await res.json().catch(() => ({}))) as {
      responseStatus?: number | string;
      quotaFinished?: boolean;
      responseData?: { translatedText?: string };
    };
    const status = Number(data.responseStatus ?? res.status);
    const translated = data.responseData?.translatedText ?? '';
    if (data.quotaFinished || status === 429 || /MYMEMORY WARNING/i.test(translated)) {
      throw new MyMemoryError('quota', 'The free translation service’s daily limit has been reached.');
    }
    if (!res.ok || status !== 200 || !translated) {
      throw new MyMemoryError('failed', 'The free translation service returned an error.');
    }
    out.push(translated);
  }
  return out.join(' ');
}
