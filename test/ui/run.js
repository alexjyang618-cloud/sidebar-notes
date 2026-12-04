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
    const outline = await page.evaluate(() => getComputedStyle(document.getElementById('notch')).boxShadow);
    assert.match(outline, /rgb\(71, 71, 74\) 0px 0px 0px 1px/, 'slight gray outline');
    const ear = await page.evaluate(() => getComputedStyle(document.getElementById('ear-a')).backgroundImage);
    assert.match(ear, /rgb\(71, 71, 74\)/, 'the ears carry the outline');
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
    assert.equal(await page.evaluate(() => document.activeElement.id), 'title', 'cursor is ready in the title');
    assert.ok((await sn()).focused >= 1, 'asks for keyboard focus');
    await shot('03-open');
  });

  const active = () => page.evaluate(() => document.activeElement && document.activeElement.id);
  const listOpen = () => page.evaluate(() => document.getElementById('panel').classList.contains('list-open'));
  const box = (sel) => page.locator(sel).boundingBox();
  const center = async (sel) => { const b = await box(sel); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };

  await step('the writing box fills the panel; notes are a slim bar', async () => {
    assert.equal(Math.round((await box('#compose')).height), 392);
    assert.equal(Math.round((await box('#notes')).height), 64);
    assert.equal(await listOpen(), false);
    assert.equal(await page.getAttribute('#title', 'placeholder'), null, 'no placeholder text');
    assert.match(await page.textContent('#bar-latest'), /^Latest · Notch feedback$/);
  });

  await step('clicking an empty note puts the cursor in the title', async () => {
    const b = await box('#body');
    await page.mouse.click(b.x + 100, b.y + 120);
    assert.equal(await active(), 'title');
  });

  await step('the first line is a bold title; Enter moves to the next line', async () => {
    await page.keyboard.type('Weekend plan');
    assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('title')).fontWeight), '700');
    assert.match(await page.getAttribute('#status-dot', 'class'), /saving/, 'yellow while saving');
    await page.keyboard.press('Enter');
    assert.equal(await active(), 'body');
    await page.keyboard.type('Hike Saturday, then dinner at 7');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Bring water');
    await wait(500);
    assert.match(await page.getAttribute('#status-dot', 'class'), /\bok\b/, 'green once saved');
    assert.equal(await page.getAttribute('#status-dot', 'aria-label'), 'Saved');
    assert.ok((await sn()).saved.some((n) => n.text === 'Weekend plan\nHike Saturday, then dinner at 7\nBring water'));
    await shot('04-writing-title-and-body');
  });

  await step('Backspace at the start of the body joins it to the title; Enter splits it again', async () => {
    await page.evaluate(() => { const b = document.getElementById('body'); b.focus(); b.setSelectionRange(0, 0); });
    await page.keyboard.press('Backspace');
    assert.equal(await page.inputValue('#title'), 'Weekend planHike Saturday, then dinner at 7');
    assert.equal(await page.inputValue('#body'), 'Bring water');
    assert.equal(await active(), 'title');
    await page.evaluate(() => document.getElementById('title').setSelectionRange(12, 12));
    await page.keyboard.press('Enter');
    assert.equal(await page.inputValue('#title'), 'Weekend plan');
    assert.equal(await page.inputValue('#body'), 'Hike Saturday, then dinner at 7\nBring water');
    assert.equal(await active(), 'body');
  });

  await step('Ctrl+Enter and the + button start a new note with the cursor in the title', async () => {
    await page.keyboard.press('Control+Enter');
    assert.equal(await page.inputValue('#title'), '');
    assert.equal(await page.inputValue('#body'), '');
    assert.equal(await active(), 'title');
    await page.keyboard.type('Quick one');
    await page.click('#new-btn');
    assert.equal(await page.inputValue('#title'), '');
    assert.equal(await active(), 'title');
    await wait(450);
    const texts = (await sn()).saved.map((n) => n.text);
    assert.ok(texts.includes('Weekend plan\nHike Saturday, then dinner at 7\nBring water'));
    assert.ok(texts.includes('Quick one'));
  });

  await step('Ctrl+F no longer jumps to search', async () => {
    await page.keyboard.press('Control+f');
    assert.notEqual(await active(), 'query');
  });

  await step('passing over the notes bar does not open it', async () => {
    const bar = await center('#notes-bar');
    const write = await center('#editor');
    await page.mouse.move(bar.x, bar.y, { steps: 3 });
    await wait(250);
    await page.mouse.move(write.x, write.y, { steps: 3 });
    await wait(600);
    assert.equal(await listOpen(), false);
  });

  await step('resting on the notes bar opens the list; the box shrinks to one line', async () => {
    const bar = await center('#notes-bar');
    await page.mouse.move(bar.x, bar.y, { steps: 3 });
    await wait(300);
    assert.equal(await listOpen(), false, 'still waiting');
    assert.equal(await page.evaluate(() => document.getElementById('notes').classList.contains('is-hot')), true);
    await wait(400);
    assert.equal(await listOpen(), true);
    await wait(600);
    assert.equal(Math.round((await box('#compose')).height), 56);
    assert.equal(Math.round((await box('#notes')).height), 400);
    await shot('05-list-open');
  });

  await step('rows show a bold title, then the time and a preview of the rest', async () => {
    const row = page.locator('.row', { hasText: 'Groceries' });
    assert.equal(await row.locator('.row-title').textContent(), 'Groceries');
    assert.equal(await row.locator('.row-preview').textContent(), 'Oat milk, limes, basil, coffee filters');
    assert.equal(await row.locator('.row-title').evaluate((n) => getComputedStyle(n).fontWeight), '700');
    const bare = page.locator('.row', { hasText: 'Try 25-minute' });
    assert.equal(await bare.locator('.row-preview').textContent(), 'No additional text');
  });

  await step('the bottom row keeps an open list open; leaving closes it', async () => {
    const q = await center('#query');
    await page.mouse.move(q.x, q.y, { steps: 3 });
    await wait(600);
    assert.equal(await listOpen(), true);
    const c = await center('#compose-compact');
    await page.mouse.move(c.x, c.y, { steps: 3 });
    await wait(600);
    assert.equal(await listOpen(), false);
  });

  await step('search opens the list and highlights matches in titles and previews', async () => {
    await page.click('#query');
    assert.equal(await listOpen(), false, 'clicking search alone does not open it');
    await page.keyboard.type('notch');
    assert.equal(await listOpen(), true);
    assert.equal(await page.textContent('#list-count'), '4');
    assert.equal(await page.textContent('#list-title'), 'Results');
    assert.ok(await page.locator('.row-title mark').count() >= 2);
    assert.ok(await page.locator('.row-preview mark').count() >= 2);
    await wait(500);
    await shot('06-search');
    await page.keyboard.press('Escape');
    assert.equal(await page.inputValue('#query'), '');
    assert.equal(await listOpen(), false);
    assert.equal((await state()).open, true, 'Escape in search only clears it');
  });

  await step('delete shows Undo, and Undo restores the note', async () => {
    await page.click('#notes-bar');
    assert.equal(await listOpen(), true, 'clicking the bar opens it at once');
    await wait(500);
    const row = page.locator('.row', { hasText: 'Call Sam' });
    await row.hover();
    await row.locator('button[data-act="del"]').click();
    assert.equal(await page.locator('.row', { hasText: 'Call Sam' }).count(), 0);
    assert.equal(await page.isVisible('#toast'), true);
    assert.match(await page.textContent('#toast-text'), /Deleted “Call Sam”/);
    await wait(300);
    await shot('07-delete-undo');
    await page.click('#undo-btn');
    assert.equal(await page.locator('.row', { hasText: 'Call Sam' }).count(), 1);
    await wait(450);
    assert.ok((await sn()).saved.some((n) => n.text.startsWith('Call Sam')));
  });

  await step('pin moves a note to Pinned; copy uses the clipboard', async () => {
    const row = page.locator('.row', { hasText: 'Gift idea for Mom' });
    await row.hover();
    await row.locator('button[data-act="pin"]').click();
    const first = await page.evaluate(() => {
      const label = document.querySelector('.group-label');
      const titles = [];
      let node = label.nextElementSibling;
      while (node && node.classList.contains('row')) {
        titles.push(node.querySelector('.row-title').textContent);
        node = node.nextElementSibling;
      }
      return { label: label.textContent, titles };
    });
    assert.equal(first.label, 'Pinned');
    assert.ok(first.titles.includes('Gift idea for Mom'));
    const again = page.locator('.row', { hasText: 'Gift idea for Mom' });
    await again.hover();
    await again.locator('button[data-act="copy"]').click();
    assert.ok((await sn()).copied[0].startsWith('Gift idea for Mom\n'));
    assert.equal(await page.textContent('#toast-text'), 'Copied to clipboard');
  });

  await step('clicking a note opens it in the big box for editing', async () => {
    await page.locator('.row', { hasText: 'Podcast idea' }).locator('.row-main').click();
    assert.equal(await page.inputValue('#title'), 'Podcast idea');
    assert.equal(await page.inputValue('#body'), '10-minute episodes, one tool per week.');
    assert.equal(await page.textContent('#compose-title'), 'Editing note');
    assert.equal(await listOpen(), false);
    assert.equal(await active(), 'body');
    await page.keyboard.type(' Start in January.');
    await wait(600);
    assert.ok((await sn()).saved.some((n) => n.text === 'Podcast idea\n10-minute episodes, one tool per week. Start in January.'));
    await shot('08-editing');
  });

  await step('typing keeps the panel open when the pointer leaves', async () => {
    const b = await notchBox();
    await page.mouse.move(b.x + 40, b.y + 40);
    await page.mouse.move(300, 300);
    await wait(400);
    assert.equal((await state()).open, true);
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
    assert.ok(['title', 'body'].includes(await page.evaluate(() => document.activeElement.id)));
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
