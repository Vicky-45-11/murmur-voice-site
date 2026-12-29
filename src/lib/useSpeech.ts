// Kept so existing imports keep working; the implementation lives in src/speech.
import { useSpeechRecognition, type FinalPhrase } from '../speech/useSpeechRecognition';

export { LANGUAGES, defaultLanguage } from '../speech/languages';
export type { FinalPhrase, SpeechStatus } from '../speech/useSpeechRecognition';

export function useSpeech(onFinal: (phrase: FinalPhrase) => void, lang: string) {
  return useSpeechRecognition({ onFinal, lang, autoStopAfterMs: 30000 });
}
