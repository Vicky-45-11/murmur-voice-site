import { getProvider, MAX_AUDIO_BYTES } from './_lib/config.js';
import { json } from './_lib/http.js';

// Which server features this deployment has. Never includes secrets.
export function GET() {
  const provider = getProvider();
  return json({
    transcription: provider
      ? { available: true, provider: provider.label, model: provider.transcribeModel, maxBytes: MAX_AUDIO_BYTES, translateToEnglish: !!provider.translateAudioModel }
      : { available: false },
    text: provider ? { available: true, provider: provider.label, model: provider.textModel } : { available: false },
  });
}
