// Translation: Chrome's built-in on-device Translator first (free, private),
// then Murmur's server route when a provider is configured.
import { baseLanguage } from './languages';
import { getServerStatus, processText } from './server';

type Availability = 'unavailable' | 'downloadable' | 'downloading' | 'available';
interface TranslatorInstance {
  translate(text: string): Promise<string>;
  destroy?: () => void;
}
interface TranslatorStatic {
  availability(options: { sourceLanguage: string; targetLanguage: string }): Promise<Availability>;
  create(options: {
    sourceLanguage: string;
    targetLanguage: string;
    monitor?: (m: EventTarget) => void;
  }): Promise<TranslatorInstance>;
}

function translatorApi(): TranslatorStatic | null {
  const g = globalThis as unknown as { Translator?: TranslatorStatic };
  return g.Translator ?? null;
}

export const TARGETS = [
  { code: 'en', label: 'English' },
  { code: 'hi', label: 'Hindi' },
  { code: 'ta', label: 'Tamil' },
  { code: 'te', label: 'Telugu' },
  { code: 'kn', label: 'Kannada' },
  { code: 'ml', label: 'Malayalam' },
  { code: 'mr', label: 'Marathi' },
  { code: 'bn', label: 'Bengali' },
  { code: 'es', label: 'Spanish' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'ja', label: 'Japanese' },
  { code: 'ko', label: 'Korean' },
  { code: 'zh', label: 'Chinese (Simplified)' },
  { code: 'ar', label: 'Arabic' },
];

export type TranslationRoute = 'on-device' | 'server' | 'none';

export async function onDeviceAvailability(source: string, target: string): Promise<Availability> {
  const api = translatorApi();
  if (!api) return 'unavailable';
  try {
    // Some Chromium builds expose the API but never answer (no model component);
    // don't let that hang translation.
    const timeout = new Promise<Availability>((resolve) => setTimeout(() => resolve('unavailable'), 2500));
    return await Promise.race([api.availability({ sourceLanguage: baseLanguage(source), targetLanguage: target }), timeout]);
  } catch {
    return 'unavailable';
  }
}

/** Which route a translation would take, without starting it. */
export async function translationRoute(source: string, target: string): Promise<TranslationRoute> {
  if ((await onDeviceAvailability(source, target)) !== 'unavailable') return 'on-device';
  return (await getServerStatus()).translation.available ? 'server' : 'none';
}

const translators = new Map<string, Promise<TranslatorInstance>>();

/**
 * Translate `text`. Call the first time from a click: Chrome needs a user
 * gesture to download a language pack.
 */
export async function translate(
  text: string,
  source: string,
  target: string,
  onProgress?: (fraction: number) => void,
): Promise<{ text: string; route: Exclude<TranslationRoute, 'none'> }> {
  const from = baseLanguage(source);
  if (from === target) return { text, route: 'on-device' };
  const api = translatorApi();
  if (api && (await onDeviceAvailability(source, target)) !== 'unavailable') {
    const key = `${from}>${target}`;
    let instance = translators.get(key);
    if (!instance) {
      instance = api.create({
        sourceLanguage: from,
        targetLanguage: target,
        monitor: (m) =>
          m.addEventListener('downloadprogress', (e) => onProgress?.((e as ProgressEvent).loaded)),
      });
      translators.set(key, instance);
      instance.catch(() => translators.delete(key));
    }
    try {
      return { text: await (await instance).translate(text), route: 'on-device' };
    } catch (err) {
      if (!(await getServerStatus()).translation.available) throw err;
    }
  }
  const label = TARGET_LABEL[target] ?? target;
  const result = await processText({ action: 'translate', text, target: label, targetCode: target, source: from });
  return { text: result.text, route: 'server' };
}

const TARGET_LABEL: Record<string, string> = Object.fromEntries(TARGETS.map((t) => [t.code, t.label]));
