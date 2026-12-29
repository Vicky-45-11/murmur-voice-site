// Every way dictation can fail, with a message a person can act on.

export type SpeechIssueCode =
  | 'unsupported'
  | 'insecure-context'
  | 'blocked-in-frame'
  | 'in-app-browser'
  | 'permission-denied'
  | 'no-microphone'
  | 'audio-capture'
  | 'network'
  | 'service-unavailable'
  | 'no-speech'
  | 'terminated'
  | 'language-unsupported'
  | 'rate-limited'
  | 'transcription-unavailable'
  | 'transcription-failed'
  | 'translation-failed'
  | 'file-too-large'
  | 'start-failed';

export type RecoveryAction = 'retry' | 'mic-check' | 'switch-engine' | 'upload' | 'open-tab' | 'change-language';

export interface SpeechIssue {
  code: SpeechIssueCode;
  title: string;
  message: string;
  actions: RecoveryAction[];
}

const ISSUES: Record<SpeechIssueCode, Omit<SpeechIssue, 'code'>> = {
  unsupported: {
    title: 'This browser can’t do live dictation',
    message: 'Use Chrome, Edge or Safari for live dictation, or record with the high-accuracy engine or upload an audio file.',
    actions: ['switch-engine', 'upload'],
  },
  'insecure-context': {
    title: 'The microphone needs a secure page',
    message: 'Browsers only allow the microphone on https:// pages or localhost. Open the site over https.',
    actions: [],
  },
  'blocked-in-frame': {
    title: 'This preview blocks the microphone',
    message: 'The page is shown inside another site that doesn’t allow microphone access. Open Murmur in its own tab.',
    actions: ['open-tab'],
  },
  'in-app-browser': {
    title: 'In-app browsers usually can’t dictate',
    message: 'You opened this inside an app’s built-in browser, which rarely supports speech recognition. Open it in Chrome or Safari.',
    actions: ['open-tab', 'upload'],
  },
  'permission-denied': {
    title: 'Microphone access is blocked',
    message: 'Click the lock or tune icon next to the address bar, set Microphone to Allow, then try again. On a phone, also check the browser’s microphone permission in system settings.',
    actions: ['retry', 'mic-check'],
  },
  'no-microphone': {
    title: 'No microphone found',
    message: 'Plug in or turn on a microphone, or pick another one in your system sound settings.',
    actions: ['mic-check', 'upload'],
  },
  'audio-capture': {
    title: 'The microphone couldn’t be opened',
    message: 'Another app may be using it, or the system default input isn’t working. Close other apps that use the mic, or choose another input.',
    actions: ['retry', 'mic-check', 'switch-engine'],
  },
  network: {
    title: 'The browser’s speech service is unreachable',
    message: 'Live dictation in Chrome and Edge runs on the vendor’s servers. Check your connection; privacy browsers and some networks block the service.',
    actions: ['retry', 'switch-engine', 'upload'],
  },
  'service-unavailable': {
    title: 'Speech recognition is turned off',
    message: 'The browser’s speech service is disabled. In Safari, turn on Dictation (and Siri on iPhone) in system settings.',
    actions: ['switch-engine', 'upload'],
  },
  'no-speech': {
    title: 'No speech was heard',
    message: 'The mic is on but nothing sounded like speech. Move closer, check the level bar moves, or pick another microphone.',
    actions: ['retry', 'mic-check'],
  },
  terminated: {
    title: 'Recognition keeps stopping',
    message: 'The browser ended the session several times in a row without hearing you. Try again, or switch to the high-accuracy engine.',
    actions: ['retry', 'switch-engine', 'mic-check'],
  },
  'language-unsupported': {
    title: 'This language isn’t available here',
    message: 'Your browser can’t recognise the selected language. Pick another, or use the high-accuracy engine, which detects language itself.',
    actions: ['change-language', 'switch-engine'],
  },
  'rate-limited': {
    title: 'Too many requests',
    message: 'The transcription service is limiting requests. Wait a minute and try again.',
    actions: ['retry'],
  },
  'transcription-unavailable': {
    title: 'High-accuracy transcription isn’t set up',
    message: 'This deployment has no transcription provider configured, so the high-accuracy engine is off. Live browser dictation still works.',
    actions: ['switch-engine'],
  },
  'transcription-failed': {
    title: 'Transcription failed',
    message: 'The transcription service returned an error. Your recording is kept, so you can try again.',
    actions: ['retry', 'switch-engine'],
  },
  'translation-failed': {
    title: 'Translation failed',
    message: 'The translation couldn’t be produced. Your original transcript is unchanged.',
    actions: ['retry'],
  },
  'file-too-large': {
    title: 'That file is too large',
    message: 'Files must be under the upload limit. Trim the audio or export it at a lower bitrate.',
    actions: ['upload'],
  },
  'start-failed': {
    title: 'Dictation couldn’t start',
    message: 'The browser refused to start recognition. Wait a second and try again.',
    actions: ['retry'],
  },
};

export function issue(code: SpeechIssueCode, override?: Partial<Omit<SpeechIssue, 'code'>>): SpeechIssue {
  return { code, ...ISSUES[code], ...override };
}

/** Map a Web Speech API error string. `null` means recoverable by restarting. */
export function issueFromRecognitionError(error: string, ctx: { inFrame: boolean }): SpeechIssue | null {
  switch (error) {
    case 'not-allowed':
      return issue(ctx.inFrame ? 'blocked-in-frame' : 'permission-denied');
    case 'service-not-allowed':
      return issue('service-unavailable');
    case 'audio-capture':
      return issue('audio-capture');
    case 'network':
      return issue('network');
    case 'language-not-supported':
      return issue('language-unsupported');
    default:
      return null; // no-speech, aborted, bad-grammar: handled by the restart loop
  }
}
