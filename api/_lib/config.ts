// Server-side provider configuration. Keys are read from the environment and
// never sent to the browser; /api/status only reports what is configured.

export type ProviderId = 'groq' | 'openai';

export interface Provider {
  id: ProviderId;
  label: string;
  baseUrl: string;
  apiKey: string;
  transcribeModel: string;
  /** Model for the audio → English translation endpoint, if the provider has one. */
  translateAudioModel: string | null;
  textModel: string;
}

const env = (name: string) => (typeof process !== 'undefined' ? process.env[name]?.trim() : undefined) || '';

export function getProvider(): Provider | null {
  const preferred = env('MURMUR_PROVIDER').toLowerCase();
  const groqKey = env('GROQ_API_KEY');
  const openaiKey = env('OPENAI_API_KEY');
  const useGroq = groqKey && (preferred === 'groq' || preferred === '' || !openaiKey);
  if (useGroq) {
    return {
      id: 'groq',
      label: 'Groq',
      baseUrl: env('GROQ_BASE_URL') || 'https://api.groq.com/openai/v1',
      apiKey: groqKey,
      transcribeModel: env('TRANSCRIBE_MODEL') || 'whisper-large-v3-turbo',
      translateAudioModel: env('TRANSLATE_AUDIO_MODEL') || 'whisper-large-v3',
      textModel: env('TEXT_MODEL') || 'llama-3.3-70b-versatile',
    };
  }
  if (openaiKey) {
    return {
      id: 'openai',
      label: 'OpenAI',
      baseUrl: env('OPENAI_BASE_URL') || 'https://api.openai.com/v1',
      apiKey: openaiKey,
      transcribeModel: env('TRANSCRIBE_MODEL') || 'whisper-1',
      translateAudioModel: env('TRANSLATE_AUDIO_MODEL') || 'whisper-1',
      textModel: env('TEXT_MODEL') || 'gpt-4.1-mini',
    };
  }
  return null;
}

/** Vercel functions accept request bodies up to 4.5 MB; stay under it. */
export const MAX_AUDIO_BYTES = 4 * 1024 * 1024;
export const MAX_TEXT_CHARS = 12000;
