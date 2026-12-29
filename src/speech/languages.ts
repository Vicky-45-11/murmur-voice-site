// Languages offered for recognition. Codes are BCP 47 tags understood by the
// Web Speech API (Chrome, Edge, Safari) and mapped to ISO 639-1 for Whisper.
export interface Language {
  code: string;
  label: string;
}

export const LANGUAGES: Language[] = [
  { code: 'en-US', label: 'English (US)' },
  { code: 'en-GB', label: 'English (UK)' },
  { code: 'en-IN', label: 'English (India)' },
  { code: 'en-AU', label: 'English (Australia)' },
  { code: 'hi-IN', label: 'हिन्दी (Hindi)' },
  { code: 'ta-IN', label: 'தமிழ் (Tamil)' },
  { code: 'te-IN', label: 'తెలుగు (Telugu)' },
  { code: 'kn-IN', label: 'ಕನ್ನಡ (Kannada)' },
  { code: 'ml-IN', label: 'മലയാളം (Malayalam)' },
  { code: 'mr-IN', label: 'मराठी (Marathi)' },
  { code: 'bn-IN', label: 'বাংলা (Bengali)' },
  { code: 'gu-IN', label: 'ગુજરાતી (Gujarati)' },
  { code: 'pa-IN', label: 'ਪੰਜਾਬੀ (Punjabi)' },
  { code: 'ur-IN', label: 'اردو (Urdu)' },
  { code: 'es-ES', label: 'Español' },
  { code: 'fr-FR', label: 'Français' },
  { code: 'de-DE', label: 'Deutsch' },
  { code: 'it-IT', label: 'Italiano' },
  { code: 'pt-BR', label: 'Português (Brasil)' },
  { code: 'ru-RU', label: 'Русский' },
  { code: 'ar-SA', label: 'العربية' },
  { code: 'ja-JP', label: '日本語' },
  { code: 'ko-KR', label: '한국어' },
  { code: 'zh-CN', label: '中文 (普通话)' },
];

export function defaultLanguage() {
  const preferred = typeof navigator === 'undefined' ? 'en-US' : navigator.language;
  return (
    LANGUAGES.find((lang) => lang.code.toLowerCase() === preferred.toLowerCase())?.code ??
    LANGUAGES.find((lang) => lang.code.slice(0, 2) === preferred.slice(0, 2))?.code ??
    'en-US'
  );
}

export const baseLanguage = (code: string) => code.split('-')[0].toLowerCase();

export function languageLabel(code: string) {
  return LANGUAGES.find((lang) => lang.code === code)?.label ?? code;
}
