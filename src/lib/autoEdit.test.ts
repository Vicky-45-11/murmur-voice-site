import { describe, expect, test } from 'vitest';
import { autoEdit } from './autoEdit';

const opts = (dictionary: { from: string; to: string }[] = []) => ({
  style: 'casual' as const,
  snippets: [],
  dictionary: dictionary.map((d, i) => ({ id: String(i), ...d })),
});

describe('autoEdit', () => {
  test('keeps the existing English cleanup', () => {
    expect(autoEdit('um so hey can we move the sync to 3 no wait 4 period', opts()).text).toBe('So, hey can we move the sync to 4.');
  });
  test('dictionary entries match words in non-Latin scripts', () => {
    const out = autoEdit('நான் முர்மர் பயன்படுத்துகிறேன்', opts([{ from: 'முர்மர்', to: 'Murmur' }]));
    expect(out.text).toContain('Murmur');
    expect(out.stats.dictionary).toBe(1);
  });
  test('dictionary entries still respect word edges', () => {
    const out = autoEdit('the cat sat on the category', opts([{ from: 'cat', to: 'dog' }]));
    expect(out.text).toBe('The dog sat on the category.');
  });
});
