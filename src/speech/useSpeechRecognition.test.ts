import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { FakeRecognition, installFakeRecognition } from '../test/fakeRecognition';
import { useSpeechRecognition, type FinalPhrase } from './useSpeechRecognition';

const flush = async (ms = 0) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

function setup(opts: { autoStopAfterMs?: number } = {}) {
  const phrases: FinalPhrase[] = [];
  const hook = renderHook(() =>
    useSpeechRecognition({ lang: 'en-US', onFinal: (p) => phrases.push(p), autoStopAfterMs: opts.autoStopAfterMs }),
  );
  return { hook, phrases, text: () => phrases.map((p) => p.text).join(' ') };
}

const current = () => FakeRecognition.instances[FakeRecognition.instances.length - 1];

beforeEach(() => {
  vi.useFakeTimers();
  installFakeRecognition();
});
afterEach(() => vi.useRealTimers());

describe('useSpeechRecognition', () => {
  test('goes connecting → listening and turns speech into final phrases', async () => {
    const { hook, text } = setup();
    act(() => hook.result.current.start());
    expect(hook.result.current.phase).toBe('connecting');
    await flush();
    expect(hook.result.current.phase).toBe('listening');
    act(() => current().say('hello there', false));
    expect(hook.result.current.interim).toBe('hello there');
    act(() => current().say('hello there', true));
    expect(text()).toBe('hello there');
    expect(hook.result.current.interim).toBe('');
  });

  test('stop flushes unfinished words exactly once and ends completed', async () => {
    const { hook, text } = setup();
    act(() => hook.result.current.start());
    await flush();
    act(() => current().say('send the report', false));
    act(() => hook.result.current.stop());
    await flush(1000);
    expect(text()).toBe('send the report');
    expect(hook.result.current.phase).toBe('completed');
    expect(FakeRecognition.starts).toBe(1); // never restarted after a deliberate stop
  });

  test('keeps dictating across browser-ended sessions without duplicating', async () => {
    const { hook, text } = setup();
    act(() => hook.result.current.start());
    await flush();
    act(() => current().say('first part'));
    act(() => current().endSession());
    await flush(500);
    expect(FakeRecognition.starts).toBe(2);
    act(() => current().say('second part'));
    expect(text()).toBe('first part second part');
    expect(hook.result.current.status).toBe('listening');
  });

  test('ignores re-sent and cumulative results (Chrome on Android)', async () => {
    const { hook, text } = setup();
    act(() => hook.result.current.start());
    await flush();
    act(() => current().say('send the'));
    act(() => current().resend(0));
    act(() => current().say('send the file'));
    expect(text()).toBe('send the file');
  });

  test('two dictation components hand over instead of fighting', async () => {
    const a = setup();
    const b = setup();
    act(() => a.hook.result.current.start());
    await flush(10);
    act(() => b.hook.result.current.start());
    await flush(3000);
    expect(FakeRecognition.starts).toBe(2);
    expect(a.hook.result.current.phase).toBe('idle');
    expect(a.hook.result.current.notice).toMatch(/somewhere else/);
    expect(b.hook.result.current.phase).toBe('listening');
    act(() => current().say('only b hears this'));
    expect(a.text()).toBe('');
    expect(b.text()).toBe('only b hears this');
  });

  test('cancel discards unfinished words and does not restart', async () => {
    const { hook, text } = setup();
    act(() => hook.result.current.start());
    await flush();
    act(() => current().say('never mind', false));
    act(() => hook.result.current.cancel());
    await flush(1000);
    expect(text()).toBe('');
    expect(hook.result.current.phase).toBe('idle');
    expect(FakeRecognition.starts).toBe(1);
  });

  test('pause and resume', async () => {
    const { hook, text } = setup();
    act(() => hook.result.current.start());
    await flush();
    act(() => current().say('before pause', false));
    act(() => hook.result.current.pause());
    await flush(500);
    expect(hook.result.current.phase).toBe('paused');
    expect(text()).toBe('before pause');
    act(() => hook.result.current.resume());
    await flush();
    expect(hook.result.current.phase).toBe('listening');
    act(() => current().say('after resume'));
    expect(text()).toBe('before pause after resume');
  });

  test('permission denied is a fatal, actionable error', async () => {
    const { hook } = setup();
    act(() => hook.result.current.start());
    await flush();
    act(() => current().fail('not-allowed'));
    await flush(1000);
    expect(hook.result.current.phase).toBe('error');
    expect(hook.result.current.issue?.code).toBe('permission-denied');
    expect(hook.result.current.issue?.actions).toContain('retry');
    expect(FakeRecognition.starts).toBe(1);
  });

  test('network failure keeps words heard before it', async () => {
    const { hook, text } = setup();
    act(() => hook.result.current.start());
    await flush();
    act(() => current().say('almost done', false));
    act(() => current().fail('network'));
    expect(text()).toBe('almost done');
    expect(hook.result.current.issue?.code).toBe('network');
  });

  test('sessions that never get audio back off, then stop with an error instead of looping forever', async () => {
    FakeRecognition.noAudio = true;
    const { hook } = setup();
    act(() => hook.result.current.start());
    for (let i = 0; i < 12; i += 1) {
      await flush(0);
      act(() => current().fail('no-speech'));
      await flush(2100);
    }
    expect(hook.result.current.phase).toBe('error');
    expect(hook.result.current.issue?.code).toBe('terminated');
    expect(FakeRecognition.starts).toBeLessThanOrEqual(9);
  });

  test('warns, then fails clearly, when the microphone never starts', async () => {
    FakeRecognition.noAudio = true;
    const { hook } = setup();
    act(() => hook.result.current.start());
    await flush(6500);
    expect(hook.result.current.notice).toMatch(/hasn’t started/);
    await flush(9000);
    expect(hook.result.current.phase).toBe('error');
    expect(hook.result.current.issue?.title).toBe('Live dictation never started');
  });

  test('auto-stops after a stretch of silence', async () => {
    const { hook } = setup({ autoStopAfterMs: 5000 });
    act(() => hook.result.current.start());
    await flush();
    act(() => current().say('one thing'));
    await flush(4000);
    expect(hook.result.current.status).toBe('listening');
    await flush(1500);
    expect(hook.result.current.phase).toBe('completed');
    expect(hook.result.current.notice).toMatch(/without speech/);
  });

  test('reports unsupported browsers', () => {
    delete (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;
    const { hook } = setup();
    expect(hook.result.current.phase).toBe('unsupported');
    act(() => hook.result.current.start());
    expect(hook.result.current.issue?.code).toBe('unsupported');
  });

  test('releases the recognizer on unmount', async () => {
    const { hook } = setup();
    act(() => hook.result.current.start());
    await flush();
    const r = current();
    hook.unmount();
    expect(r.running).toBe(false);
    await flush(1000);
    expect(FakeRecognition.starts).toBe(1);
  });
});
