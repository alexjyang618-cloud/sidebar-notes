const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store, normalizeSettings } = require('../../src/main/store');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sidebar-notes-'));
}

test('notes round-trip through disk', async () => {
  const dir = tempDir();
  const store = new Store(dir);
  assert.deepEqual(store.loadNotes(), []);
  const notes = [{ id: 'a', text: 'hello', createdAt: 1, updatedAt: 2, pinned: true }];
  await store.saveNotes(notes);
  assert.deepEqual(new Store(dir).loadNotes(), notes);
  const leftovers = fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'));
  assert.deepEqual(leftovers, []);
});

test('writes are applied in order', async () => {
  const dir = tempDir();
  const store = new Store(dir);
  const writes = [];
  for (let i = 0; i < 20; i++) writes.push(store.saveNotes([{ id: 'a', text: 'v' + i, createdAt: 1, updatedAt: i }]));
  await Promise.all(writes);
  assert.equal(store.loadNotes()[0].text, 'v19');
});

test('an unreadable notes file is set aside, not overwritten', async () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'notes.json'), '{ not json');
  const store = new Store(dir);
  assert.deepEqual(store.loadNotes(), []);
  const aside = fs.readdirSync(dir).filter((f) => f.startsWith('notes.unreadable-'));
  assert.equal(aside.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, aside[0]), 'utf8'), '{ not json');
});

test('settings are normalized', async () => {
  assert.deepEqual(normalizeSettings({ edge: 'diagonal', pos: 7, finish: 'gold', hotkey: '' }), {
    edge: 'right', pos: 1, displayId: null, finish: 'black', hotkey: 'Alt+Shift+N'
  });
  const dir = tempDir();
  const store = new Store(dir);
  await store.saveSettings({ edge: 'top', pos: 0.25, displayId: 7, finish: 'bezel', hotkey: 'Ctrl+Alt+J' });
  assert.deepEqual(store.loadSettings(), { edge: 'top', pos: 0.25, displayId: 7, finish: 'bezel', hotkey: 'Ctrl+Alt+J' });
});
