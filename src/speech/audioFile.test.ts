// @vitest-environment node
import { expect, test } from 'vitest';
import { _test } from './audioFile';

test('encodes 16-bit mono WAV with a valid header', async () => {
  const blob = _test.encodeWav(new Float32Array([0, 1, -1, 0.5]), 16000);
  const view = new DataView(await blob.arrayBuffer());
  const tag = (o: number) => String.fromCharCode(...[0, 1, 2, 3].map((i) => view.getUint8(o + i)));
  expect(tag(0)).toBe('RIFF');
  expect(tag(8)).toBe('WAVE');
  expect(view.getUint32(24, true)).toBe(16000);
  expect(view.getUint32(40, true)).toBe(8);
  expect(view.getInt16(46, true)).toBe(0x7fff);
  expect(view.getInt16(48, true)).toBe(-0x8000);
});
