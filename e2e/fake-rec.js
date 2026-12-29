// Injected into the page: a scripted SpeechRecognition (test only).
(() => {
  class FakeRec {
    constructor() { this.running = false; this.results = []; window.__rec = this; window.__recStarts = (window.__recStarts || 0) + 1; }
    start() { this.running = true; setTimeout(() => { this.onstart && this.onstart(); this.onaudiostart && this.onaudiostart(); }, 20); }
    stop() { const l = this.results[this.results.length - 1]; if (l && !l.isFinal) { l.isFinal = true; this.emit(this.results.length - 1); } this.end(); }
    abort() { this.end(); }
    end() { if (!this.running) return; this.running = false; this.onend && this.onend(); }
    say(t, final = true) { const l = this.results[this.results.length - 1]; if (l && !l.isFinal) { l.transcript = t; l.isFinal = final; } else this.results.push({ transcript: t, isFinal: final }); this.onspeechstart && this.onspeechstart(); this.emit(this.results.length - 1); }
    fail(e) { this.onerror && this.onerror({ error: e }); this.end(); }
    emit(i) { this.onresult && this.onresult({ resultIndex: i, results: this.results.map((r) => Object.assign([{ transcript: r.transcript, confidence: 0.9 }], { isFinal: r.isFinal })) }); }
  }
  window.webkitSpeechRecognition = FakeRec;
  window.SpeechRecognition = FakeRec;
})();
