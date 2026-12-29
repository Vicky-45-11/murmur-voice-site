// Test double for the Web Speech API. It models two behaviours of Chrome that
// matter for Murmur: only one recognition session can be active per page
// (starting another aborts the first with an "aborted" error), and every
// session fires `end` when it finishes, however it finished.
type Handler<E = unknown> = ((event: E) => void) | null;

export class FakeRecognition {
  static instances: FakeRecognition[] = [];
  static active: FakeRecognition | null = null;
  static starts = 0;
  /** When true, sessions start but the audio never arrives (a broken capture device). */
  static noAudio = false;
  static reset() {
    FakeRecognition.noAudio = false;
    FakeRecognition.instances = [];
    FakeRecognition.active = null;
    FakeRecognition.starts = 0;
  }

  lang = '';
  continuous = false;
  interimResults = false;
  maxAlternatives = 1;
  onresult: Handler<unknown> = null;
  onerror: Handler<{ error: string }> = null;
  onend: Handler<void> = null;
  onstart: Handler<void> = null;
  onaudiostart: Handler<void> = null;
  onspeechstart: Handler<void> = null;
  running = false;
  private results: { transcript: string; isFinal: boolean }[] = [];

  constructor() {
    FakeRecognition.instances.push(this);
  }

  start() {
    if (this.running) throw new DOMException('already started', 'InvalidStateError');
    const previous = FakeRecognition.active;
    if (previous && previous !== this) previous.finish('aborted');
    FakeRecognition.active = this;
    FakeRecognition.starts += 1;
    this.running = true;
    queueMicrotask(() => {
      if (!this.running) return;
      this.onstart?.();
      if (!FakeRecognition.noAudio) this.onaudiostart?.();
    });
  }

  stop() {
    if (!this.running) return;
    // Like Chrome, stop() promotes pending interim text to a final result.
    const last = this.results[this.results.length - 1];
    if (last && !last.isFinal) {
      last.isFinal = true;
      this.emitResults(this.results.length - 1);
    }
    this.finish();
  }

  abort() {
    if (!this.running) return;
    this.finish('aborted');
  }

  /** Simulate speech: interim text that later becomes final. */
  say(transcript: string, isFinal = true) {
    const last = this.results[this.results.length - 1];
    if (last && !last.isFinal) {
      last.transcript = transcript;
      last.isFinal = isFinal;
    } else {
      this.results.push({ transcript, isFinal });
    }
    this.onspeechstart?.();
    this.emitResults(this.results.length - 1);
  }

  /** Re-send an already final result, as Chrome on Android sometimes does. */
  resend(index: number) {
    this.emitResults(index);
  }

  fail(error: string) {
    this.onerror?.({ error });
    this.finish();
  }

  /** The browser ends a session on its own (silence, ~60 s limit). */
  endSession() {
    this.finish();
  }

  private emitResults(resultIndex: number) {
    const results = this.results.map((r) => {
      const alt = { transcript: r.transcript, confidence: 0.9 };
      return Object.assign([alt], { isFinal: r.isFinal, length: 1 });
    });
    this.onresult?.({ resultIndex, results });
  }

  private finish(error?: string) {
    if (!this.running) return;
    this.running = false;
    if (FakeRecognition.active === this) FakeRecognition.active = null;
    if (error) this.onerror?.({ error });
    this.onend?.();
  }
}

export function installFakeRecognition() {
  FakeRecognition.reset();
  (window as unknown as { webkitSpeechRecognition: unknown }).webkitSpeechRecognition = FakeRecognition;
  return FakeRecognition;
}
