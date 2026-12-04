/*
 * Drives the real renderer page in Chromium with a stand-in bridge and
 * checks the main interactions. Screenshots go to test/ui/output/.
 *   node test/ui/run.js
 */
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const { pathToFileURL } = require('url');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..', '..');
const OUT = path.join(__dirname, 'output');
const PAGE = pathToFileURL(path.join(ROOT, 'src', 'renderer', 'index.html')).href;
const W = 1280;
const H = 752;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.addInitScript({ path: path.join(__dirname, 'mock-bridge.js') });
  await page.goto(PAGE);
  /* A desktop-like backdrop for the screenshots (the real window is transparent). */
  await page.evaluate(() => { document.documentElement.style.background = '#23252a'; });
  await page.waitForFunction(() => window.__sn && window.__sn.emit);

  const shot = (name) => page.screenshot({ path: path.join(OUT, name + '.png') });
  const notchBox = () => page.locator('#notch').boundingBox();
  const state = () => page.evaluate(() => window.SNNotch.state());
  const sn = () => page.evaluate(() => window.__sn);
  const steps = [];
  const step = async (name, fn) => {
    await fn();
    steps.push(name);
    console.log('ok - ' + name);
  };

  await step('resting notch is 12 x 96 on the right edge', async () => {
    const b = await notchBox();
    assert.equal(Math.round(b.width), 12);
    assert.equal(Math.round(b.height), 96);
    assert.equal(Math.round(b.x + b.width), W);
    await shot('01-resting');
  });

  await step('hover swells it, then it opens with the spring', async () => {
    const b = await notchBox();
    await page.mouse.move(b.x + 6, b.y + b.height / 2);
    await wait(60);
    const hot = await notchBox();
    assert.ok(hot.width > 12, 'swells under the cursor');
    await wait(260);
    await shot('02-opening-overshoot');
    await wait(700);
    const open = await notchBox();
    assert.equal(Math.round(open.width), 340);
    assert.equal(Math.round(open.height), 540);
    assert.equal((await state()).open, true);
    assert.ok((await sn()).interactive.includes(true), 'window takes the mouse over the notch');
    await shot('03-open');
  });

  await step('typing autosaves a new note', async () => {
    await page.click('#draft');
    await page.keyboard.type('Ship the sidebar notes build on Friday');
    await wait(500);
    const s = await sn();
    assert.ok(s.saved.some((n) => n.text === 'Ship the sidebar notes build on Friday'));
    assert.equal(await page.textContent('#status-text'), 'Saved');
    const first = await page.locator('.row.current .row-text').textContent();
    assert.equal(first, 'Ship the sidebar notes build on Friday');
    assert.match(await page.locator('.row.current .row-meta').textContent(), /writing/);
    await shot('04-typing-autosaved');
  });

  await step('Enter starts a new note; the last one stays saved', async () => {
    await page.keyboard.press('Enter');
    assert.equal(await page.inputValue('#draft'), '');
    await page.keyboard.type('Second idea');
    await wait(450);
    const texts = (await sn()).saved.map((n) => n.text);
    assert.ok(texts.includes('Ship the sidebar notes build on Friday'));
    assert.ok(texts.includes('Second idea'));
    await page.keyboard.press('Enter');
  });

  await step('clicking a note reopens it for editing', async () => {
    await page.locator('.row', { hasText: 'Second idea' }).locator('.row-main').click();
    assert.equal(await page.inputValue('#draft'), 'Second idea');
    assert.equal(await page.textContent('#compose-title'), 'Editing note');
    await page.keyboard.type(', with a twist');
    await wait(450);
    assert.ok((await sn()).saved.some((n) => n.text === 'Second idea, with a twist'));
    await page.keyboard.press('Enter');
  });

  await step('search filters and highlights', async () => {
    await page.keyboard.press('Control+f');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'query');
    await page.keyboard.type('notch');
    assert.equal(await page.textContent('#list-count'), '4');
    assert.equal(await page.textContent('#list-title'), 'Results');
    assert.equal(await page.locator('.row-text mark').count(), 4);
    assert.equal(await page.isVisible('#compose'), false);
    await shot('05-search');
    await page.keyboard.press('Escape');
    assert.equal(await page.inputValue('#query'), '');
    assert.equal((await state()).open, true, 'Escape in search only clears it');
  });

  await step('delete shows Undo, and Undo restores the note', async () => {
    const row = page.locator('.row', { hasText: 'Call Sam' });
    await row.hover();
    await row.locator('button[data-act="del"]').click();
    assert.equal(await page.locator('.row', { hasText: 'Call Sam' }).count(), 0);
    assert.equal(await page.isVisible('#toast'), true);
    await wait(400);
    await shot('06-delete-undo');
    await page.click('#undo-btn');
    assert.equal(await page.locator('.row', { hasText: 'Call Sam' }).count(), 1);
    await wait(450);
    assert.ok((await sn()).saved.some((n) => n.text.startsWith('Call Sam')));
  });

  await step('pin moves a note to Pinned; copy uses the clipboard', async () => {
    const row = page.locator('.row', { hasText: 'Gift idea' });
    await row.hover();
    await row.locator('button[data-act="pin"]').click();
    const pinnedTexts = await page.evaluate(() => {
      const labels = Array.from(document.querySelectorAll('.group-label'));
      const out = [];
      let node = labels[0].nextElementSibling;
      while (node && node.classList.contains('row')) {
        out.push(node.querySelector('.row-text').textContent);
        node = node.nextElementSibling;
      }
      return { first: labels[0].textContent, out };
    });
    assert.equal(pinnedTexts.first, 'Pinned');
    assert.ok(pinnedTexts.out.some((t) => t.startsWith('Gift idea')));
    const again = page.locator('.row', { hasText: 'Gift idea' });
    await again.hover();
    await again.locator('button[data-act="copy"]').click();
    assert.ok((await sn()).copied[0].startsWith('Gift idea'));
    assert.equal(await page.textContent('#toast-text'), 'Copied to clipboard');
    await shot('07-pinned-copied');
  });

  await step('the lock keeps it open; moving away closes it otherwise', async () => {
    await page.click('#lock');
    await page.mouse.move(300, 300);
    await wait(400);
    assert.equal((await state()).open, true);
    await page.click('#lock');
    const b = await notchBox();
    await page.mouse.move(b.x + 40, b.y + 40);
    await page.mouse.move(300, 300);
    await wait(500);
    assert.equal((await state()).open, false);
    assert.equal(Math.round((await notchBox()).width), 12);
  });

  await step('hold to pick it up, drag to the top edge, release to dock', async () => {
    const b = await notchBox();
    await page.mouse.move(b.x + 6, b.y + b.height / 2);
    await page.mouse.down();
    await wait(300);
    assert.equal((await state()).drag, true);
    await page.mouse.move(900, 200, { steps: 8 });
    await page.mouse.move(640, 70, { steps: 8 });
    await wait(500);
    assert.equal(await page.evaluate(() => document.body.classList.contains('is-drag')), true);
    await shot('08-dragging-blob');
    await page.mouse.up();
    await wait(250);
    await shot('09-dropping');
    await wait(700);
    const s = await state();
    assert.equal(s.edge, 'top');
    assert.equal(s.drag, false);
    const docked = await notchBox();
    assert.equal(Math.round(docked.y), 0);
    assert.equal(Math.round(docked.width), 96);
    assert.equal(Math.round(docked.height), 12);
    const calls = await sn();
    assert.deepEqual(calls.modes.slice(-2), [['full', 'right'], ['docked', 'top']]);
    assert.equal(calls.docks.at(-1)[0], 'top');
    await page.mouse.move(640, 400);
    await wait(400);
    await shot('10-docked-top');
  });

  await step('dropping text on the notch saves it and pulses green', async () => {
    await page.evaluate(() => {
      const target = document.getElementById('notch');
      const dt = new DataTransfer();
      dt.setData('text/plain', 'Meeting moved to Thursday, 3 PM — room 4B');
      target.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true, cancelable: true }));
      target.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
      window.__dt = dt;
    });
    await wait(700);
    assert.equal((await state()).dropHot, true);
    await shot('11-text-dragged-over');
    await page.evaluate(() => {
      document.getElementById('notch').dispatchEvent(new DragEvent('drop', { dataTransfer: window.__dt, bubbles: true, cancelable: true }));
    });
    await wait(450);
    const s = await state();
    assert.equal(s.dropHot, false);
    assert.equal(s.pulse, true);
    assert.ok((await sn()).saved.some((n) => n.text === 'Meeting moved to Thursday, 3 PM — room 4B'));
    await shot('12-saved-pulse');
  });

  await step('tray and hotkey messages: open with focus, Escape closes', async () => {
    await page.evaluate(() => window.__sn.emit({ type: 'open', focus: true }));
    await wait(900);
    assert.equal((await state()).open, true);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'draft');
    await shot('13-open-from-top');
    await page.keyboard.press('Escape');
    await wait(400);
    assert.equal((await state()).open, false);
  });

  await step('dock-to from the tray moves it to the left edge', async () => {
    await page.evaluate(() => window.__sn.emit({ type: 'dock-to', edge: 'left' }));
    await wait(500);
    const s = await state();
    assert.equal(s.edge, 'left');
    const b = await notchBox();
    assert.equal(Math.round(b.x), 0);
    assert.equal(Math.round(b.width), 12);
    assert.deepEqual((await sn()).modes.at(-1), ['docked', 'left']);
  });

  await step('bezel finish applies from the tray', async () => {
    await page.evaluate(() => window.__sn.emit({ type: 'finish', finish: 'bezel' }));
    const shell = await page.evaluate(() => getComputedStyle(document.getElementById('notch')).backgroundColor);
    assert.equal(shell, 'rgb(208, 208, 208)');
    await page.evaluate(() => window.__sn.emit({ type: 'finish', finish: 'black' }));
  });

  await step('flush request saves and acknowledges', async () => {
    await page.evaluate(() => window.__sn.emit({ type: 'flush' }));
    await wait(100);
    assert.ok((await sn()).flushed >= 1);
  });

  await browser.close();
  assert.deepEqual(errors, [], 'no page errors');
  console.log('\n' + steps.length + ' UI checks passed. Screenshots: ' + OUT);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
