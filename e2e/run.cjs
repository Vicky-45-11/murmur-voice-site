// Browser end-to-end checks with a fake microphone (Chromium flags) and a scripted
// SpeechRecognition. Test-only: no real speech service or provider is used.
//
//   python3 e2e/make-audio.py && mkdir -p e2e/shots
//   node e2e/fake-upstream.mjs &                                   # stand-in provider on :8787
//   GROQ_API_KEY=test GROQ_BASE_URL=http://localhost:8787 npx vite --port 5174 &
//   npx vite --port 5175 &                                          # no provider configured
//   node e2e/run.cjs

const { chromium } = require('playwright');
(async () => {
const shots = '' + require('path').join(__dirname, 'shots') + '';
const args = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-audio-capture=' + require('path').join(__dirname, 'speech.wav') + ''];
const browser = await chromium.launch({ args });
const results = [];
const check = (name, ok, extra = '') => { results.push(`${ok ? 'PASS' : 'FAIL'} ${name} ${extra}`); };
const errors = [];

async function page(url, { fake = false, scale = 1, width = 1280 } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: scale, permissions: ['microphone'] });
  if (fake) await ctx.addInitScript({ path: require('path').join(__dirname, 'fake-rec.js') });
  const p = await ctx.newPage();
  p.on('console', (m) => { if (m.type() === 'error') errors.push(`${url}: ${m.text()}`); });
  p.on('pageerror', (e) => errors.push(`${url}: ${e.message}`));
  await p.goto(url);
  await p.locator('#demo').scrollIntoViewIfNeeded();
  return p;
}

// 1. Browser engine with scripted recognition.
{
  const p = await page('http://localhost:5175/', { fake: true });
  await p.getByRole('button', { name: 'Start dictating' }).click();
  await p.waitForTimeout(200);
  await p.evaluate(() => window.__rec.say('um so hey can we move the sync to 3', false));
  const interim = await p.locator('.interim-inline').textContent();
  check('interim text shows while speaking', interim?.includes('move the sync'));
  await p.evaluate(() => window.__rec.say('um so hey can we move the sync to 3 no wait 4'));
  await p.evaluate(() => window.__rec.end()); // browser ends the session on its own
  await p.waitForTimeout(400);
  await p.evaluate(() => window.__rec.say('thanks'));
  await p.getByRole('button', { name: /^Stop/ }).click();
  await p.waitForTimeout(300);
  const out = await p.locator('.pane-output .output').textContent();
  check('dictation survives a browser-ended session', out === 'So, hey can we move the sync to 4? Thanks.', JSON.stringify(out));
  check('exactly one restart', (await p.evaluate(() => window.__recStarts)) === 2);
  // Cancel discards the take
  await p.getByRole('button', { name: 'Start dictating' }).click();
  await p.waitForTimeout(200);
  await p.evaluate(() => window.__rec.say('discard me'));
  await p.keyboard.press('Escape');
  await p.waitForTimeout(200);
  const after = await p.locator('#raw-input').inputValue();
  check('Esc cancels and discards the take', !after.includes('discard'), JSON.stringify(after));
  // Permission error shows an actionable panel
  await p.getByRole('button', { name: 'Start dictating' }).click();
  await p.waitForTimeout(200);
  await p.evaluate(() => window.__rec.fail('not-allowed'));
  await p.waitForTimeout(200);
  const alert = await p.getByRole('alert').textContent();
  check('permission error panel', alert.includes('Microphone access is blocked') && alert.includes('Try again'));
  check('high accuracy disabled without a key', await p.getByRole('radio', { name: /High accuracy/ }).isDisabled());
  await p.getByRole('button', { name: 'Mic check' }).click();
  await p.getByRole('button', { name: 'Test microphone' }).click();
  await p.waitForTimeout(4000);
  const diag = await p.locator('.mic-check').textContent();
  check('mic check lists the fake device', /Fake|Default|Microphone/i.test(await p.locator('#mic-device').textContent()));
  check('mic check reports a signal', diag.includes('picking you up well') || diag.includes('Very quiet'), diag.match(/(picking you up well|Very quiet|No signal)/)?.[0]);
  check('mic check says server not configured', diag.includes('Not configured on this deployment'));
  await p.locator('.mic-check').screenshot({ path: `${shots}/mic-check.png` });
  await p.context().close();
}

// 2. Real Chromium recognition (no Google key in headless builds): must fail loudly, not silently.
{
  const p = await page('http://localhost:5175/');
  await p.getByRole('button', { name: 'Start dictating' }).click();
  await p.waitForTimeout(16500);
  const alert = await p.getByRole('alert').textContent().catch(() => '');
  const status = await p.locator('.demo-status p').textContent().catch(() => '');
  check('real headless Chromium (no speech service) ends in a clear error, not endless listening', !!alert, JSON.stringify(alert || status));
  await p.context().close();
}

// 3. High-accuracy engine end to end through /api with the stand-in provider.
{
  const p = await page('http://localhost:5174/', { scale: 2 });
  await p.getByRole('radio', { name: /High accuracy/ }).click();
  await p.getByRole('button', { name: 'Start recording' }).click();
  await p.waitForTimeout(2500);
  check('recorder is recording', (await p.locator('.demo-status p').textContent()).startsWith('Recording'));
  await p.getByRole('button', { name: 'Pause', exact: true }).click();
  await p.waitForTimeout(500);
  await p.getByRole('button', { name: 'Resume', exact: true }).click();
  await p.waitForTimeout(1000);
  await p.getByRole('button', { name: /^Stop/ }).click();
  try { await p.waitForFunction(() => document.querySelector('.pane-output .output')?.textContent?.toLowerCase().includes('fake provider transcript'), null, { timeout: 10000 }); }
  catch (e) { console.log('DUMP', await p.evaluate(() => document.querySelector('.demo-card').innerText.slice(0, 400) + ' || ' + document.querySelector('.pane-output').innerText)); console.log(errors.join('\n')); throw e; }
  check('recording transcribed via /api/transcribe', true, await p.locator('.pane-output .output').textContent());
  check('timestamps listed', (await p.locator('.timestamps summary').textContent()).includes('1 segments'));
  // Translation through the server route (no on-device Translator in headless Chromium)
  await p.selectOption('#translate-to', 'es');
  await p.waitForTimeout(300);
  await p.getByRole('button', { name: 'Translate', exact: true }).click();
  try { await p.waitForFunction(() => document.querySelector('.translation-output')?.textContent?.includes('TRADUCCIÓN'), null, { timeout: 5000 }); }
  catch (e) { console.log('DUMP', await p.evaluate(() => document.querySelector('.translation')?.innerText)); console.log(errors.join('\n')); throw e; }
  check('translation via server', (await p.locator('.route-tag').textContent()).includes('Groq'));
  // Upload a file
  await p.setInputFiles('input[type=file]', require('path').join(__dirname, 'speech.wav'));
  await p.waitForFunction(() => document.querySelectorAll('.timestamps li').length >= 2, null, { timeout: 10000 });
  check('audio upload transcribed', true);
  await p.locator('.demo-card').screenshot({ path: `${shots}/demo-cloud.png` });
  await p.context().close();
}

// 4. Mobile layout
{
  const p = await page('http://localhost:5175/', { fake: true, width: 390, scale: 2 });
  await p.locator('.demo-card').screenshot({ path: `${shots}/demo-mobile.png` });
  const overflow = await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  check('no horizontal overflow on mobile', !overflow);
  await p.context().close();
}

await browser.close();
console.log(results.join('\n'));
console.log('console errors:', errors.length ? errors.join('\n') : 'none');
})().catch((e) => { console.error(e); process.exit(1); });
