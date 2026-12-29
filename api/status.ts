import { getProvider, MAX_AUDIO_BYTES } from './_lib/config.js';
import { json } from './_lib/http.js';
import { FREE_TRANSLATION_LABEL } from './text.js';

// Which server features this deployment has. Never includes secrets.
export function GET() {
  const provider = getProvider();
  return json({
    transcription: provider
      ? { available: true, provider: provider.label, model: provider.transcribeModel, maxBytes: MAX_AUDIO_BYTES, translateToEnglish: !!provider.translateAudioModel }
      : { available: false },
    text: provider ? { available: true, provider: provider.label, model: provider.textModel } : { available: false },
    // Text translation works without a key through a free public service.
    translation: { available: true, provider: provider ? provider.label : FREE_TRANSLATION_LABEL, keyless: !provider },
  });
}
