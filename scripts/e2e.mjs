// Browser check for CI: needs `npm install --no-save playwright@1.65.0` and a Chromium. Serves site/ itself.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const port = 8931;
const server = spawn(process.execPath, ['scripts/serve.mjs', 'site', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((ok) => server.stdout.once('data', ok));
mkdirSync('test-results', { recursive: true });
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const names = ['Signal box', 'Train graph', 'Blocking times', 'Safety proof', 'Driving', 'Shunting'];
try {
  for (const [width, height] of [[375, 812], [1024, 768]]) for (const throttle of [1, 6]) {
    const page = await browser.newPage({ viewport: { width, height } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
    await page.goto(`http://127.0.0.1:${port}/`);
    for (const [i, n] of names.entries()) {
      await page.getByRole('tab', { name: n }).click();
      await page.waitForSelector('#p svg');
      const info = await page.evaluate(() => {
        const svg = document.querySelector('#p svg');
        const b = svg.getBoundingClientRect();
        // Words must not be split: no element may be narrower than its longest word.
        const split = [...document.querySelectorAll('h1,h2,h3,button,td,th,label,.say,p')].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline').map((e) => e.textContent.trim().slice(0, 40));
        return { over: document.documentElement.scrollWidth - innerWidth, w: b.width, h: b.height, marks: svg.querySelectorAll('*').length, split };
      });
      assert.ok(info.over <= 0, `${n} at ${width}: ${info.over}px sideways`);
      assert.ok(info.w > 250 && info.h > 60 && info.marks > 10, `${n} at ${width} draws something`);
      assert.deepEqual(info.split, [], `${n} at ${width}: text wider than its box`);
      if (throttle === 1) await page.screenshot({ path: `test-results/${width}-${i + 1}.png`, fullPage: true });
    }
    // Set a route with the keyboard alone.
    await page.getByRole('tab', { name: 'Signal box' }).click();
    await page.locator('#auto').uncheck();
    await page.locator('#net').selectOption('fold');
    await page.locator('[data-node="A1"]').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /Entrance A1/.test(document.querySelector('#say').textContent));
    await page.locator('[data-node="East"]').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /A1-East (set|is refused)/.test(document.querySelector('#say').textContent));
    // Find a planted fault and step through the run.
    await page.getByRole('tab', { name: 'Safety proof' }).click();
    await page.locator('#fault').selectOption('release-early/0');
    await page.waitForFunction(() => /properties fail/.test(document.querySelector('#say').textContent), undefined, { timeout: 60000 });
    await page.locator('#next').click();
    assert.match(await page.locator('#pos').textContent(), /step 1 of/);
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log('browser checks passed');
} finally { await browser.close(); server.kill(); }
