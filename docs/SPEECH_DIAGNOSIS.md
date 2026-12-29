# Why dictation sometimes produced no text (and what changed)

Murmur 2.0, phase 1. Investigation of “spoken voice is not consistently converted into text or
translated into the expected language” on the live site.

## How it was investigated

- Read the whole speech path: `useSpeech` (Web Speech API wrapper), `useMicLevel`, `LiveDemo`,
  `VoiceRace`, and the cleanup in `autoEdit`.
- Wrote a test double of the Web Speech API that behaves like Chrome (one session per page,
  `end` after every session, re-sent results on Android) and drove the old and new hooks with it.
- Ran the real app in Chromium with a fake microphone, including Chromium's real
  `webkitSpeechRecognition`, which has no working speech service in headless builds.
- Not possible from here: speaking into a real Chrome on a real device. If the problem persists,
  the browser and device it happens on are the most useful next fact.

## Root causes found

1. **Translation did not exist.** The language picker only set the *recognition* language. Nothing
   ever translated text, so “translated into the expected language” could not happen.
2. **Two dictation components fought over the recognizer.** Browsers allow one recognition session
   per page; starting a second aborts the first. Both the live demo and the voice race restart their
   session whenever it ends, so with both started they aborted each other in a loop: **22 restarts in
   3 seconds** in the test, and no text from either. (Ctrl + Shift + Space starts the demo from
   anywhere on the page, which makes this easy to hit.)
3. **Silent failures looked like “Listening”.** The UI switched to *listening* before the browser
   had started. When the speech service never began (Brave, Opera, in-app browsers, a mic held by
   another app, a muted or wrong default input) there was no error and no timeout, just a listening
   state that never produced words. Headless Chromium reproduces this exactly.
4. **No fallback engine.** Live dictation depends entirely on the browser vendor's speech service.
   Firefox has none; Brave and Opera ship the API without a working service; Chrome needs Google's
   servers. When it failed there was nothing else to use.
5. **Mixed-language speech comes back in one script.** With Tamil or Hindi selected, the browser
   service writes English words in that script; with English selected, Tamil words are guessed as
   English. This is how the service works, but the UI never said so.
6. **Smaller defects:** dictionary entries in non-Latin scripts never matched (`\b` is ASCII-only);
   the level meter reopened the microphone on every automatic restart; a microphone that never
   produced audio restarted forever with no back-off.

## What changed

| Problem | Fix |
|---|---|
| Recognizer fights | `src/speech/lease.ts`: one owner at a time; the previous owner stops for good and says why. |
| Silent “listening” | Real state machine (`idle → connecting / requesting-permission → listening → paused / processing → completed / error`). Listening only after the browser reports audio; a notice at 6 s and a clear error at 15 s if it never starts. |
| Restart storms | Back-off on sessions that end without audio; error after 8 in a row. Auto-stop after 60 s without speech so the mic isn't left on. |
| Generic errors | `src/speech/errors.ts`: every failure has a title, a fix, and actions (retry, mic check, switch engine, upload, open in a tab). |
| No diagnostics | Mic check panel with real values: secure context, permission, devices, live level with a verdict, browser speech service, server and translator availability, and a recognition test. |
| No fallback | High-accuracy engine: MediaRecorder → `/api/transcribe` → Whisper (Groq or OpenAI), in 45 s segments, plus audio upload (long files are split in the browser). Honest “not set up” state when no key is configured. |
| No translation | Chrome's on-device Translator when available, otherwise `/api/text` with the configured provider. Mixed-language input is handled by the server route. |
| Non-Latin dictionary | Unicode-aware word boundaries. |

Kept: continuous dictation across browser-ended sessions, the Android duplicate-result guards,
spoken punctuation and corrections, undo, snippets, styles, recent dictations.

## Limits that remain

- Live dictation still uses the browser's service and the **system default microphone**; browsers
  don't let a page choose the input for it. The device picker applies to the recorder engine.
- The high-accuracy engine is **segmented batch transcription, not streaming**: text arrives after
  each ~45 s segment and when you stop.
- On-device translation needs desktop Chrome 138+ (or Edge) with the language pack downloaded.
- Without `GROQ_API_KEY` or `OPENAI_API_KEY` on the server, the high-accuracy engine, upload and
  server translation are shown as unavailable.
