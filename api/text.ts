import { getProvider, MAX_TEXT_CHARS } from './_lib/config.js';
import { json, problem, rateLimit, upstreamProblem } from './_lib/http.js';
import { MyMemoryError, translateWithMyMemory } from './_lib/mymemory.js';

type Action = 'translate' | 'refine';

export const FREE_TRANSLATION_LABEL = 'MyMemory (free public service)';

const STYLE_GUIDE: Record<string, string> = {
  email: 'a clear, friendly professional email body',
  message: 'a short, natural chat message',
  notes: 'tidy bullet-point notes',
  formal: 'polished formal prose',
  casual: 'relaxed, natural prose',
  summary: 'a concise summary in 2–4 sentences',
  code: 'a precise technical description suitable for a code comment, commit message or issue',
};

function systemPrompt(action: Action, target: string, style: string) {
  if (action === 'translate') {
    return [
      `You are a translation engine. Translate the user's text into ${target}.`,
      'The text is dictated speech and may mix languages (for example Tamil and English, or Hindi and English); translate all of it.',
      'Keep names, numbers, URLs, code and technical terms accurate. Preserve paragraph breaks.',
      'Reply with the translation only: no notes, no quotes, no explanations.',
    ].join(' ');
  }
  return [
    `You are an editor. Rewrite the user's dictated text as ${STYLE_GUIDE[style] ?? STYLE_GUIDE.casual}.`,
    'Fix grammar, punctuation and obvious speech-recognition mistakes. Remove filler words and false starts.',
    'Do not add facts, greetings or sign-offs that were not said. Keep the original language unless it is mixed, in which case keep the mix natural.',
    'Reply with the rewritten text only.',
  ].join(' ');
}

/** POST /api/text  { action: 'translate' | 'refine', text, target?, targetCode?, source?, style? } */
export async function POST(request: Request) {
  const provider = getProvider();
  const limited = rateLimit(request, 40);
  if (limited) return limited;

  let body: { action?: string; text?: string; target?: string; targetCode?: string; source?: string; style?: string };
  try {
    body = await request.json();
  } catch {
    return problem('bad-request', 'Expected a JSON body.', 400);
  }
  const action: Action = body.action === 'refine' ? 'refine' : 'translate';
  const text = (body.text || '').trim();
  if (!text) return problem('bad-request', 'There is no text to process.', 400);
  if (text.length > MAX_TEXT_CHARS) return problem('too-long', `Text must be under ${MAX_TEXT_CHARS} characters.`, 413);
  const target = (body.target || 'English').slice(0, 60);
  const style = (body.style || 'casual').slice(0, 20);

  if (!provider) {
    if (action !== 'translate') return problem('text-unavailable', 'No AI text provider is configured on this server.', 503);
    // Keyless fallback: MyMemory needs explicit ISO 639-1 codes.
    const source = (body.source || '').toLowerCase();
    const targetCode = (body.targetCode || '').toLowerCase();
    if (!/^[a-z]{2,3}$/.test(source) || !/^[a-z]{2,3}$/.test(targetCode)) {
      return problem('bad-request', 'Source and target language codes are required.', 400);
    }
    if (text.length > 4000) return problem('too-long', 'The free translation service handles up to 4,000 characters at a time.', 413);
    try {
      const output = await translateWithMyMemory(text, source, targetCode);
      return json({ text: output, action, provider: FREE_TRANSLATION_LABEL, model: 'mymemory' });
    } catch (err) {
      if (err instanceof MyMemoryError && err.kind === 'quota') return problem('rate-limited', err.message, 429);
      return problem('provider-error', err instanceof Error ? err.message : 'Translation failed.', 502);
    }
  }

  let upstream: Response;
  try {
    upstream = await fetch(`${provider.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${provider.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: provider.textModel,
        temperature: action === 'translate' ? 0 : 0.3,
        messages: [
          { role: 'system', content: systemPrompt(action, target, style) },
          { role: 'user', content: text },
        ],
      }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    return problem('provider-unreachable', 'The AI text provider could not be reached.', 504);
  }
  if (!upstream.ok) return upstreamProblem(upstream);
  const data = (await upstream.json()) as { choices?: { message?: { content?: string } }[] };
  const output = data.choices?.[0]?.message?.content?.trim() ?? '';
  if (!output) return problem('provider-error', 'The provider returned an empty result.', 502);
  return json({ text: output, action, provider: provider.label, model: provider.textModel });
}
