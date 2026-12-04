/*
 * The open panel: autosaving composer, note list, search, pin, copy,
 * delete with undo, and the keep-open lock. Exposed as window.SNPanel.
 */
window.SNPanel = (function () {
  'use strict';

  const Model = window.SNModel;
  const bridge = window.notesBridge;

  const SAVE_DEBOUNCE_MS = 350;
  const UNDO_MS = 5000;
  const COPIED_MS = 1800;
  const RESUME_MS = 30000;
  const TICK_MS = 30000;

  const ICONS = {
    pin: '<path d="M9 4h6l-1 6 3 3H7l3-3-1-6z"/><path d="M12 13v7" fill="none"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/>',
    del: '<path d="M6 6l12 12M18 6L6 18"/>',
    trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/>',
    check: '<path d="M5 12l5 5L20 7"/>'
  };

  const st = {
    notes: [],
    currentId: null,
    editing: false,
    dirty: false,
    query: '',
    toast: null,
    locked: false,
    save: 'idle'
  };
  const el = {};
  let saveTimer = null;
  let savePromise = null;
  let toastTimer = null;
  let tickTimer = null;
  let listFrame = 0;
  let lastClosedAt = 0;

  function $(id) { return document.getElementById(id); }

  function icon(name, size, filled) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('fill', filled ? 'currentColor' : 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', name === 'del' ? '2.6' : '2.2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.innerHTML = ICONS[name];
    return svg;
  }

  function init(notes) {
    [
      'panel', 'compose', 'compose-title', 'status-dot', 'status-text', 'draft', 'new-btn', 'new-slim',
      'list-title', 'list-count', 'list-count-label', 'list', 'toast', 'toast-icon', 'toast-text',
      'undo-btn', 'toast-track', 'toast-bar', 'query', 'clear-query', 'kbd', 'lock'
    ].forEach((id) => { el[id] = $(id); });

    st.notes = Model.sanitizeNotes(notes);

    el.draft.addEventListener('input', onDraftInput);
    el.draft.addEventListener('keydown', onDraftKey);
    el['new-btn'].addEventListener('click', () => { startNew(); focusDraft(); });
    el['new-slim'].addEventListener('click', () => { setQuery(''); startNew(); focusDraft(); });
    el.query.addEventListener('input', () => setQuery(el.query.value));
    el.query.addEventListener('keydown', onQueryKey);
    el['clear-query'].addEventListener('click', () => { setQuery(''); el.query.focus(); });
    el['undo-btn'].addEventListener('click', undo);
    el.lock.addEventListener('click', toggleLock);
    el.list.addEventListener('click', onListClick);
    document.addEventListener('keydown', onDocKey);

    renderAll();
  }

  /* ---------- Rendering ---------- */

  function renderAll() {
    const searching = !!Model.normalizeQuery(st.query);
    el.compose.hidden = searching;
    el['new-slim'].hidden = !searching;
    el['clear-query'].hidden = !st.query;
    el.kbd.hidden = !!st.query;
    renderStatus();
    renderList();
  }

  function renderStatus() {
    let text = 'Autosave on';
    let cls = 'dot';
    if (st.save === 'error') {
      text = 'Couldn’t save';
      cls = 'dot err';
    } else if (st.save === 'saving') {
      text = 'Saving…';
    } else if (st.currentId) {
      text = 'Saved';
      cls = 'dot ok';
    }
    el['status-text'].textContent = text;
    el['status-dot'].className = cls;
    el['compose-title'].textContent = st.editing ? 'Editing note' : 'New note';
  }

  function scheduleList() {
    if (listFrame) return;
    listFrame = requestAnimationFrame(() => {
      listFrame = 0;
      renderList();
    });
  }

  function renderList() {
    if (listFrame) {
      cancelAnimationFrame(listFrame);
      listFrame = 0;
    }
    const now = Date.now();
    const searching = !!Model.normalizeQuery(st.query);
    const result = Model.groupNotes(st.notes, st.query, now);
    el['list-title'].textContent = searching ? 'Results' : 'All notes';
    el['list-count'].textContent = String(result.total);
    el['list-count-label'].textContent = searching
      ? (result.total === 1 ? 'match' : 'matches')
      : (result.total === 1 ? 'note' : 'notes');

    const frag = document.createDocumentFragment();
    for (const group of result.groups) {
      const label = document.createElement('div');
      label.className = 'group-label';
      label.textContent = group.label;
      frag.appendChild(label);
      const inDateGroup = group.label !== 'Pinned';
      for (const note of group.items) frag.appendChild(rowFor(note, now, inDateGroup));
    }
    if (!result.total) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = searching
        ? 'Nothing matches that search.'
        : 'No notes yet. Type an idea above and it saves itself.';
      frag.appendChild(empty);
    }
    el.list.replaceChildren(frag);
  }

  function rowFor(note, now, inDateGroup) {
    const current = note.id === st.currentId;
    const row = document.createElement('div');
    row.className = current ? 'row current' : 'row';
    row.dataset.id = note.id;

    const main = document.createElement('button');
    main.type = 'button';
    main.className = 'row-main';
    main.dataset.act = 'edit';
    main.title = 'Edit';
    const shown = Model.oneLine(note.text);
    main.setAttribute('aria-label', 'Edit note: ' + shown.slice(0, 160));

    const line = document.createElement('span');
    line.className = 'row-line';
    if (note.pinned) line.appendChild(icon('pin', 11, true));
    const text = document.createElement('span');
    text.className = 'row-text';
    for (const seg of Model.splitMatches(shown, st.query)) {
      const part = document.createElement(seg.hit ? 'mark' : 'span');
      part.textContent = seg.t;
      text.appendChild(part);
    }
    line.appendChild(text);

    const meta = document.createElement('span');
    meta.className = 'row-meta';
    let when = Model.timeLabel(note.updatedAt, now, inDateGroup);
    if (current) when += st.editing ? ' · editing' : ' · writing';
    meta.textContent = when;

    main.append(line, meta);

    const actions = document.createElement('div');
    actions.className = 'row-actions';
    actions.append(
      actionButton('pin', note.pinned ? 'Unpin note' : 'Pin note to top', note.pinned),
      actionButton('copy', 'Copy note', false),
      actionButton('del', 'Delete note', false)
    );
    row.append(main, actions);
    return row;
  }

  function actionButton(act, label, filled) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = act === 'del' ? 'act del' : 'act';
    b.dataset.act = act;
    b.title = label;
    b.setAttribute('aria-label', label);
    b.appendChild(icon(act, act === 'del' ? 12 : 13, filled));
    return b;
  }

  /* ---------- Saving ---------- */

  function scheduleSave() {
    st.save = 'saving';
    renderStatus();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, SAVE_DEBOUNCE_MS);
  }

  function flush() {
    clearTimeout(saveTimer);
    saveTimer = null;
    const snapshot = st.notes;
    savePromise = Promise.resolve()
      .then(() => bridge.saveNotes(snapshot))
      .then(() => {
        if (!saveTimer) st.save = 'saved';
      })
      .catch((err) => {
        console.error('Saving notes failed', err);
        st.save = 'error';
      })
      .then(renderStatus);
    return savePromise;
  }

  /* ---------- Composer ---------- */

  function onDraftInput() {
    const r = Model.applyDraft(st.notes, st.currentId, el.draft.value, st.editing, Date.now());
    st.notes = r.notes;
    if (!r.currentId) st.editing = false;
    st.currentId = r.currentId;
    st.dirty = true;
    scheduleSave();
    scheduleList();
  }

  function onDraftKey(e) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (el.draft.value.trim()) startNew();
    }
  }

  function startNew() {
    st.currentId = null;
    st.editing = false;
    el.draft.value = '';
    renderAll();
  }

  function focusDraft() {
    el.draft.focus();
    const end = el.draft.value.length;
    el.draft.setSelectionRange(end, end);
  }

  function edit(id) {
    const note = st.notes.find((n) => n.id === id);
    if (!note) return;
    st.currentId = id;
    st.editing = true;
    el.draft.value = note.text;
    st.query = '';
    el.query.value = '';
    renderAll();
    focusDraft();
  }

  /* Adds a note dropped onto the notch. */
  function addNote(text) {
    const clean = String(text || '').trim();
    if (!clean) return null;
    const note = Model.createNote(clean.slice(0, Model.MAX_TEXT), Date.now());
    st.notes = [note].concat(st.notes);
    scheduleSave();
    renderList();
    return note;
  }

  /* ---------- Search ---------- */

  function setQuery(value) {
    st.query = value;
    if (el.query.value !== value) el.query.value = value;
    renderAll();
  }

  function onQueryKey(e) {
    if (e.key === 'Escape' && st.query) {
      e.preventDefault();
      e.stopPropagation();
      setQuery('');
    }
  }

  /* ---------- Row actions ---------- */

  function onListClick(e) {
    const button = e.target.closest('button[data-act]');
    if (!button) return;
    const row = button.closest('[data-id]');
    if (!row) return;
    const id = row.dataset.id;
    switch (button.dataset.act) {
      case 'edit': edit(id); break;
      case 'pin': togglePin(id); break;
      case 'copy': copy(id); break;
      case 'del': remove(id); break;
      default: break;
    }
  }

  function togglePin(id) {
    st.notes = st.notes.map((n) => (n.id === id ? Object.assign({}, n, { pinned: !n.pinned }) : n));
    scheduleSave();
    renderList();
  }

  function copy(id) {
    const note = st.notes.find((n) => n.id === id);
    if (!note) return;
    bridge.copyText(note.text);
    showToast({ kind: 'copied' });
  }

  function remove(id) {
    const index = st.notes.findIndex((n) => n.id === id);
    if (index < 0) return;
    const note = st.notes[index];
    st.notes = st.notes.filter((n) => n.id !== id);
    if (st.currentId === id) {
      st.currentId = null;
      st.editing = false;
      el.draft.value = '';
    }
    scheduleSave();
    renderAll();
    showToast({ kind: 'deleted', note, index });
  }

  function undo() {
    const t = st.toast;
    if (!t || t.kind !== 'deleted') return;
    const notes = st.notes.slice();
    notes.splice(Math.min(t.index, notes.length), 0, t.note);
    st.notes = notes;
    hideToast();
    scheduleSave();
    renderList();
  }

  function showToast(toast) {
    clearTimeout(toastTimer);
    st.toast = toast;
    const deleted = toast.kind === 'deleted';
    el['toast-icon'].className = deleted ? 'toast-icon red' : 'toast-icon green';
    el['toast-icon'].replaceChildren(icon(deleted ? 'trash' : 'check', 16, false));
    el['toast-text'].textContent = deleted
      ? 'Deleted “' + Model.oneLine(toast.note.text) + '”'
      : 'Copied to clipboard';
    el['undo-btn'].hidden = !deleted;
    el['toast-track'].hidden = !deleted;
    el.toast.hidden = false;
    const bar = el['toast-bar'];
    bar.style.transition = 'none';
    bar.style.width = '100%';
    void bar.offsetWidth;
    if (deleted) {
      bar.style.transition = 'width ' + UNDO_MS + 'ms linear';
      bar.style.width = '0%';
    }
    toastTimer = setTimeout(hideToast, deleted ? UNDO_MS : COPIED_MS);
  }

  function hideToast() {
    clearTimeout(toastTimer);
    st.toast = null;
    el.toast.hidden = true;
  }

  /* ---------- Lock and keyboard ---------- */

  function toggleLock() {
    st.locked = !st.locked;
    el.lock.setAttribute('aria-pressed', st.locked ? 'true' : 'false');
    el.lock.title = st.locked ? 'Kept open — click to allow closing' : 'Keep open';
  }

  function onDocKey(e) {
    if (!isOpen()) return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'f' || e.key === 'F')) {
      e.preventDefault();
      el.query.focus();
      el.query.select();
    }
  }

  function isOpen() {
    return el.panel && el.panel.getAttribute('aria-hidden') === 'false';
  }

  /* ---------- Hooks used by the notch ---------- */

  function onOpen(opts) {
    el.panel.setAttribute('aria-hidden', 'false');
    if (Date.now() - lastClosedAt > RESUME_MS) {
      st.currentId = null;
      st.editing = false;
      el.draft.value = '';
    }
    st.dirty = false;
    renderAll();
    clearInterval(tickTimer);
    tickTimer = setInterval(() => {
      if (!el.list.contains(document.activeElement)) renderList();
    }, TICK_MS);
    if (opts && opts.focus) focusDraft();
  }

  /* Returns true when a note was written while the panel was open. */
  function onClose() {
    el.panel.setAttribute('aria-hidden', 'true');
    lastClosedAt = Date.now();
    clearInterval(tickTimer);
    hideToast();
    const active = document.activeElement;
    if (active && el.panel.contains(active)) active.blur();
    const wrote = st.dirty && !!st.currentId;
    st.dirty = false;
    if (saveTimer) flush();
    return wrote;
  }

  function isTyping() {
    return document.activeElement === el.draft && el.draft.value.trim() !== '';
  }

  function isLocked() {
    return st.locked;
  }

  /* Escape inside search clears it first; returns true when handled. */
  function handleEscape() {
    if (document.activeElement === el.query && st.query) {
      setQuery('');
      return true;
    }
    return false;
  }

  function flushNow() {
    if (saveTimer) return flush();
    return savePromise || Promise.resolve();
  }

  function count() {
    return st.notes.length;
  }

  return {
    init,
    onOpen,
    onClose,
    isTyping,
    isLocked,
    handleEscape,
    focusDraft,
    addNote,
    flush: flushNow,
    count
  };
})();
