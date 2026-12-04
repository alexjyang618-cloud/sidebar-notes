const test = require('node:test');
const assert = require('node:assert/strict');
const Model = require('../../src/shared/model');

const NOW = new Date(2026, 11, 4, 15, 0, 0).getTime();
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

function note(id, text, ageMs, extra) {
  return Object.assign({ id, text, createdAt: NOW - ageMs, updatedAt: NOW - ageMs, pinned: false }, extra || {});
}

test('typing into an empty box creates a note, typing more updates it', () => {
  let r = Model.applyDraft([], null, 'First idea', false, NOW);
  assert.equal(r.notes.length, 1);
  assert.equal(r.notes[0].text, 'First idea');
  const id = r.currentId;
  assert.ok(id);

  r = Model.applyDraft(r.notes, id, 'First idea, refined', false, NOW + 1000);
  assert.equal(r.notes.length, 1);
  assert.equal(r.currentId, id);
  assert.equal(r.notes[0].text, 'First idea, refined');
  assert.equal(r.notes[0].updatedAt, NOW + 1000);
});

test('clearing a brand-new note removes it; clearing an edited note keeps its text', () => {
  const created = Model.applyDraft([], null, 'oops', false, NOW);
  const cleared = Model.applyDraft(created.notes, created.currentId, '   ', false, NOW);
  assert.equal(cleared.notes.length, 0);
  assert.equal(cleared.currentId, null);

  const existing = [note('a', 'keep me', HOUR)];
  const edited = Model.applyDraft(existing, 'a', '', true, NOW);
  assert.equal(edited.notes.length, 1);
  assert.equal(edited.notes[0].text, 'keep me');
  assert.equal(edited.currentId, 'a');
});

test('groups: pinned first, then Today, Yesterday, Earlier, newest first', () => {
  const notes = [
    note('old', 'old one', 5 * DAY),
    note('y', 'yesterday', 20 * HOUR),
    note('t1', 'today early', 3 * HOUR),
    note('t2', 'today late', 2 * MIN),
    note('p', 'pinned', 10 * DAY, { pinned: true })
  ];
  const { total, groups } = Model.groupNotes(notes, '', NOW);
  assert.equal(total, 5);
  assert.deepEqual(groups.map((g) => g.label), ['Pinned', 'Today', 'Yesterday', 'Earlier']);
  assert.deepEqual(groups[1].items.map((n) => n.id), ['t2', 't1']);
});

test('search is case-insensitive, ignores extra spaces and highlights matches', () => {
  const notes = [note('a', 'The NOTCH bounces', MIN), note('b', 'groceries', MIN), note('c', 'notch\nedge', MIN)];
  const { total } = Model.groupNotes(notes, '  notch ', NOW);
  assert.equal(total, 2);
  assert.deepEqual(Model.splitMatches('The NOTCH bounces', 'notch'), [
    { t: 'The ', hit: false },
    { t: 'NOTCH', hit: true },
    { t: ' bounces', hit: false }
  ]);
  assert.deepEqual(Model.splitMatches('abc', ''), [{ t: 'abc', hit: false }]);
});

test('time labels', () => {
  assert.equal(Model.timeLabel(NOW - 10 * 1000, NOW, true), 'Just now');
  assert.equal(Model.timeLabel(NOW - 48 * MIN, NOW, true), '48 min ago');
  assert.match(Model.timeLabel(NOW - 3 * HOUR, NOW, true), /\d/);
  assert.equal(Model.timeLabel(NOW - 20 * HOUR, NOW, false), 'Yesterday');
  assert.match(Model.timeLabel(NOW - 20 * HOUR, NOW, true), /\d/);
  assert.match(Model.timeLabel(NOW - 3 * DAY, NOW, true), /^\D+$/);
});

test('sanitizeNotes drops junk and repairs ids and timestamps', () => {
  const clean = Model.sanitizeNotes([
    null,
    { text: '' },
    { id: 'x', text: 'ok', createdAt: 1, updatedAt: 2, pinned: true },
    { id: 'x', text: 'duplicate id' },
    { text: 'no id', pinned: 'yes' }
  ]);
  assert.equal(clean.length, 3);
  assert.equal(new Set(clean.map((n) => n.id)).size, 3);
  assert.equal(clean[0].pinned, true);
  assert.equal(clean[2].pinned, false);
  assert.ok(Number.isFinite(clean[2].createdAt));
  assert.deepEqual(Model.sanitizeNotes('nope'), []);
});

test('export to Markdown and plain text', () => {
  const notes = [note('a', 'Line one\nLine two', HOUR), note('p', 'Pinned idea', DAY, { pinned: true })];
  const md = Model.toMarkdown(notes, NOW);
  assert.match(md, /^# Sidebar Notes/);
  assert.match(md, /## Pinned\n\n- \*\*Pinned idea\*\*/);
  assert.match(md, /- \*\*Line one\*\*\n  Line two\n  _/);
  assert.match(md, /2 notes/);
  const txt = Model.toPlainText(notes, NOW);
  assert.match(txt, /== Pinned ==/);
  assert.match(txt, /Line one\nLine two/);
});

test('first line is the title, the rest is the body (like Apple Notes)', () => {
  assert.deepEqual(Model.splitTitle('Groceries\nOat milk\nLimes'), { title: 'Groceries', body: 'Oat milk\nLimes' });
  assert.deepEqual(Model.splitTitle('Just a title'), { title: 'Just a title', body: '' });
  assert.equal(Model.joinTitle('Title', ''), 'Title');
  assert.equal(Model.joinTitle('Title', 'Body'), 'Title\nBody');
  assert.equal(Model.joinTitle('', 'Body only'), '\nBody only');
  /* Round trip, including an empty line right after the title. */
  for (const text of ['A\nB\nC', 'A', 'A\n\nB', '\nB']) {
    const p = Model.splitTitle(text);
    assert.equal(Model.joinTitle(p.title, p.body), text);
  }
  /* Lists use the first non-empty line as the title. */
  assert.deepEqual(Model.titleBody('\n  Groceries  \nOat milk,\n\nlimes'), { title: 'Groceries', body: 'Oat milk, limes' });
  assert.deepEqual(Model.titleBody('   '), { title: '', body: '' });
});

test('preview starts near a search match deep in the body', () => {
  const body = 'one two three four five six seven eight nine ten eleven notch twelve';
  assert.equal(Model.previewFor(body, ''), body);
  assert.match(Model.previewFor(body, 'notch'), /^….*notch twelve$/);
  assert.equal(Model.previewFor('notch early', 'notch'), 'notch early');
  assert.equal(Model.previewFor('', 'x'), '');
});

test('markdown export escapes characters in bold titles', () => {
  const md = Model.toMarkdown([note('a', 'Use *stars* and _lines_\nbody', MIN)], NOW);
  assert.match(md, /- \*\*Use \\\*stars\\\* and \\_lines\\_\*\*/);
});
