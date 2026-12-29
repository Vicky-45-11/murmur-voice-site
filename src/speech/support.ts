// What this browser can do for speech, detected rather than assumed.

// Minimal typings for the Web Speech API, which TypeScript's DOM lib omits.
export interface SpeechAlternative {
  transcript: string;
  confidence: number;
}
export interface SpeechResult {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechAlternative;
}
export interface SpeechResultEvent {
  resultIndex: number;
  results: ArrayLike<SpeechResult>;
}
export interface SpeechErrorEvent {
  error: string;
  message?: string;
}
export interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechResultEvent) => void) | null;
  onerror: ((event: SpeechErrorEvent) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
  onspeechstart: (() => void) | null;
  onaudiostart: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}
export type RecognitionConstructor = new () => Recognition;

export function getRecognitionCtor(): RecognitionConstructor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: RecognitionConstructor;
    webkitSpeechRecognition?: RecognitionConstructor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export const inFrame = (() => {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
})();

const ua = () => (typeof navigator === 'undefined' ? '' : navigator.userAgent);

export const isAndroid = () => /android/i.test(ua());
export const isIOS = () => /iphone|ipad|ipod/i.test(ua()) || (/macintosh/i.test(ua()) && navigator.maxTouchPoints > 1);
export const isSafari = () => /^((?!chrome|chromium|android|edg|crios|fxios).)*safari/i.test(ua());

/** In-app browsers (LinkedIn, Instagram, Facebook…) often expose the API but can't use it. */
export function inAppBrowser(): string | null {
  const agent = ua();
  if (/LinkedInApp/i.test(agent)) return 'LinkedIn';
  if (/Instagram/i.test(agent)) return 'Instagram';
  if (/FBAN|FBAV|FB_IAB/i.test(agent)) return 'Facebook';
  if (/Twitter/i.test(agent)) return 'X';
  if (/Line\//i.test(agent)) return 'LINE';
  if (/; wv\)/.test(agent)) return 'an in-app browser';
  return null;
}

export interface BrowserEngineInfo {
  browser: string;
  /** Where the browser sends audio for recognition, as far as its vendor documents it. */
  processing: string;
  /** Known to work well with the Web Speech API. */
  reliable: boolean;
}

export async function describeBrowserEngine(): Promise<BrowserEngineInfo> {
  const agent = ua();
  const nav = navigator as Navigator & { brave?: { isBrave?: () => Promise<boolean> } };
  const brave = nav.brave?.isBrave ? await nav.brave.isBrave().catch(() => false) : false;
  if (brave) return { browser: 'Brave', processing: 'Brave blocks Google’s speech service, so recognition fails with a network error.', reliable: false };
  if (/Edg\//.test(agent)) return { browser: 'Microsoft Edge', processing: 'Audio is sent to Microsoft’s online speech service.', reliable: true };
  if (/OPR\//.test(agent)) return { browser: 'Opera', processing: 'Opera ships the API without a working speech service.', reliable: false };
  if (/Firefox\//.test(agent)) return { browser: 'Firefox', processing: 'Firefox has no built-in speech recognition.', reliable: false };
  if (isSafari() || isIOS()) return { browser: isIOS() ? 'Safari (iOS)' : 'Safari', processing: 'Apple’s speech recognition; audio may be sent to Apple’s servers.', reliable: true };
  if (/Chrome\//.test(agent)) return { browser: 'Chrome', processing: 'Audio is sent to Google’s online speech service.', reliable: true };
  return { browser: 'This browser', processing: 'Unknown speech service.', reliable: false };
}
