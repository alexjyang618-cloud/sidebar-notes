/*
 * The open panel: a large autosaving writing box (first line = bold title),
 * a notes bar that opens into the full list when you rest on it, search,
 * pin, copy, delete with undo, and the keep-open lock. Exposed as
 * window.SNPanel.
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
  const DWELL_MS = 550;
  const COLLAPSE_MS = 300;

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
    save: 'idle',
    expanded: false
  };
  const el = {};
  let saveTimer = null;
  let savePromise = null;
  let toastTimer = null;
  let tickTimer = null;
  let dwellTimer = null;
  let collapseTimer = null;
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
      'panel', 'compose', 'compose-title', 'status-dot', 'editor', 'title', 'body',
      'compose-compact', 'compact-title', 'compact-snippet', 'compact-dot',
      'notes', 'notes-bar', 'bar-count', 'bar-count-label', 'bar-latest',
      'list-title', 'list-count', 'list-count-label', 'list',
      'toast', 'toast-icon', 'toast-text', 'undo-btn', 'toast-track', 'toast-bar',
      'bottom', 'query', 'clear-query', 'new-btn', 'lock'
    ].forEach((id) => { el[id] = $(id); });

    st.notes = Model.sanitizeNotes(notes);

    el.title.addEventListener('input', onTitleInput);
    el.title.addEventListener('keydown', onTitleKey);
    el.title.addEventListener('paste', onTitlePaste);
    el.body.addEventListener('input', onEdit);
    el.body.addEventListener('keydown', onBodyKey);
    el.body.addEventListener('mousedown', onBodyDown);
    el.editor.addEventListener('mousedown', onEditorDown);
    el['compose-compact'].addEventListener('click', backToWriting);
    el['new-btn'].addEventListener('click', newNote);
    el['notes-bar'].addEventListener('click', expandNow);
    el['notes-bar'].addEventListener('focus', expandNow);
    el.notes.addEventListener('mouseenter', onNotesEnter);
    el.notes.addEventListener('mouseleave', onNotesLeave);
    el.bottom.addEventListener('mouseenter', onBottomEnter);
    el.bottom.addEventListener('mouseleave', onBottomLeave);
    el.query.addEventListener('input', () => setQuery(el.query.value));
    el.query.addEventListener('keydown', onQueryKey);
    el['clear-query'].addEventListener('click', () => { setQuery(''); el.query.focus(); });
    el['undo-btn'].addEventListener('click', undo);
    el.lock.addEventListener('click', toggleLock);
    el.list.addEventListener('click', onListClick);

    renderAll();
  }

  /* ---------- Rendering ---------- */

  function searching() {
    return !!Model.normalizeQuery(st.query);
  }

  function isExpanded() {
    return st.expanded || searching();
  }

  function renderAll() {
    el['clear-query'].hidden = !st.query;
    renderLayout();
    renderStatus();
    renderBar();
    renderList();
  }

  function renderLayout() {
    el.panel.classList.toggle('list-open', isExpanded());
  }

  function currentText() {
    return Model.joinTitle(el.title.value, el.body.value);
  }

  function renderStatus() {
    let text = 'Autosave on';
    let cls = 'dot';
    if (st.save === 'error') {
      text = 'Couldn’t save';
      cls = 'dot err';
    } else if (st.save === 'saving') {
      text = 'Saving…';
      cls = 'dot saving';
    } else if (st.currentId) {
      text = 'Saved';
      cls = 'dot ok';
    }
    [el['status-dot'], el['compact-dot']].forEach((dot) => {
      dot.className = cls;
      dot.setAttribute('aria-label', text);
      dot.title = text;
    });
    const label = st.editing ? 'Editing note' : 'New note';
    el['compose-title'].textContent = label;
    el['compact-title'].textContent = label;
    el['compact-snippet'].textContent = Model.titleBody(currentText()).title;
  }

  function renderBar() {
    const count = st.notes.length;
    el['bar-count'].textContent = String(count);
    el['bar-count-label'].textContent = count === 1 ? 'note' : 'notes';
    const latest = Model.sortNotes(st.notes).find((n) => n.id !== st.currentId && !n.pinned);
    el['bar-latest'].textContent = latest
      ? 'Latest · ' + (Model.titleBody(latest.text).title || 'New note')
      : 'Nothing saved yet';
  }

  function scheduleList() {
    if (listFrame) return;
    listFrame = requestAnimationFrame(() => {
      listFrame = 0;
      renderList();
      renderBar();
    });
  }

  function renderList() {
    if (listFrame) {
      cancelAnimationFrame(listFrame);
      listFrame = 0;
    }
    const now = Date.now();
    const isSearch = searching();
    const result = Model.groupNotes(st.notes, st.query, now);
    el['list-title'].textContent = isSearch ? 'Results' : 'All notes';
    el['list-count'].textContent = String(result.total);
    el['list-count-label'].textContent = isSearch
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
      empty.textContent = isSearch ? 'Nothing matches that search.' : 'No notes yet.';
      frag.appendChild(empty);
    }
    el.list.replaceChildren(frag);
  }

  function appendSegments(parent, text) {
    for (const seg of Model.splitMatches(text, st.query)) {
      const part = document.createElement(seg.hit ? 'mark' : 'span');
      part.textContent = seg.t;
      parent.appendChild(part);
    }
  }

  /* Like Apple Notes: bold title, then the time and a preview of the rest. */
  function rowFor(note, now, inDateGroup) {
    const tb = Model.titleBody(note.text);
    const title = tb.title || 'New note';
    const row = document.createElement('div');
    row.className = note.id === st.currentId ? 'row current' : 'row';
    row.dataset.id = note.id;

    const main = document.createElement('button');
    main.type = 'button';
    main.className = 'row-main';
    main.dataset.act = 'edit';
    main.title = 'Edit';
    main.setAttribute('aria-label', 'Edit note: ' + title.slice(0, 160));

    const line = document.createElement('span');
    line.className = 'row-line';
    if (note.pinned) line.appendChild(icon('pin', 11, true));
    const titleEl = document.createElement('span');
    titleEl.className = 'row-title';
    appendSegments(titleEl, title);
    line.appendChild(titleEl);

    const sub = document.createElement('span');
    sub.className = 'row-sub';
    const when = document.createElement('span');
    when.className = 'row-when';
    when.textContent = Model.timeLabel(note.updatedAt, now, inDateGroup);
    const preview = document.createElement('span');
    preview.className = 'row-preview';
    appendSegments(preview, Model.previewFor(tb.body, st.query) || 'No additional text');
    sub.append(when, preview);

    main.append(line, sub);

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

  /* ---------- Writing: title and body ---------- */

  function setCaret(field, pos) {
    field.focus();
    const p = pos < 0 ? field.value.length : Math.min(pos, field.value.length);
    field.setSelectionRange(p, p);
  }

  /* Puts the cursor in the title for an empty note, else at the end of the text. */
  function focusEditor() {
    if (!el.title.value && !el.body.value) setCaret(el.title, 0);
    else if (el.body.value) setCaret(el.body, -1);
    else setCaret(el.title, -1);
  }

  function onEdit() {
    const r = Model.applyDraft(st.notes, st.currentId, currentText(), st.editing, Date.now());
    st.notes = r.notes;
    if (!r.currentId) st.editing = false;
    st.currentId = r.currentId;
    st.dirty = true;
    scheduleSave();
    scheduleList();
  }

  /* A line break can only reach the title by drag-and-drop; move it to the body. */
  function onTitleInput() {
    const v = el.title.value;
    const i = v.indexOf('\n');
    if (i >= 0) {
      const rest = v.slice(i + 1);
      el.title.value = v.slice(0, i);
      el.body.value = el.body.value.length ? rest + '\n' + el.body.value : rest;
    }
    onEdit();
  }

  function newNoteKey(e) {
    if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || e.isComposing) return false;
    e.preventDefault();
    if (currentText().trim()) newNote();
    return true;
  }

  function onTitleKey(e) {
    if (newNoteKey(e)) return;
    const t = el.title;
    if (e.key === 'Enter' && !e.isComposing) {
      /* Enter ends the title: anything after the cursor moves down into the body. */
      e.preventDefault();
      const after = t.value.slice(t.selectionEnd);
      t.value = t.value.slice(0, t.selectionStart);
      el.body.value = el.body.value.length ? after + '\n' + el.body.value : after;
      onEdit();
      setCaret(el.body, 0);
    } else if (e.key === 'ArrowDown' && !e.shiftKey && t.selectionStart === t.selectionEnd) {
      if (t.selectionStart === t.value.length) {
        e.preventDefault();
        setCaret(el.body, 0);
        return;
      }
      /* On the title's last line the browser jumps to the end; go on into the body. */
      const before = t.selectionStart;
      setTimeout(() => {
        if (document.activeElement === t && t.selectionStart === t.value.length && before !== t.value.length) {
          setCaret(el.body, 0);
        }
      }, 0);
    }
  }

  function onBodyKey(e) {
    if (newNoteKey(e)) return;
    const b = el.body;
    if (e.key === 'Backspace' && b.selectionStart === 0 && b.selectionEnd === 0) {
      /* Backspace at the very start joins the first line back onto the title. */
      e.preventDefault();
      const nl = b.value.indexOf('\n');
      const first = nl < 0 ? b.value : b.value.slice(0, nl);
      const rest = nl < 0 ? '' : b.value.slice(nl + 1);
      const join = el.title.value.length;
      el.title.value += first;
      b.value = rest;
      onEdit();
      setCaret(el.title, join);
    } else if (e.key === 'ArrowUp' && !e.shiftKey && b.selectionStart === b.selectionEnd) {
      if (b.selectionStart === 0) {
        e.preventDefault();
        setCaret(el.title, -1);
        return;
      }
      /* On the first line the browser jumps to the start; go on up into the title. */
      setTimeout(() => {
        if (document.activeElement === b && b.selectionStart === 0 && b.selectionEnd === 0) setCaret(el.title, -1);
      }, 0);
    }
  }

  function onTitlePaste(e) {
    const text = e.clipboardData ? e.clipboardData.getData('text/plain') : '';
    if (!/[\r\n]/.test(text)) return;
    e.preventDefault();
    const t = el.title;
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    const rest = lines.slice(1).join('\n');
    const tail = rest + t.value.slice(t.selectionEnd);
    t.value = t.value.slice(0, t.selectionStart) + lines[0];
    el.body.value = el.body.value.length ? tail + '\n' + el.body.value : tail;
    onEdit();
    setCaret(el.body, rest.length);
  }

  /* Clicking anywhere in an empty note starts in the title. */
  function onBodyDown(e) {
    if (!el.title.value && !el.body.value) {
      e.preventDefault();
      setCaret(el.title, 0);
    }
  }

  function onEditorDown(e) {
    if (e.target !== el.editor) return;
    e.preventDefault();
    focusEditor();
  }

  function startNew() {
    st.currentId = null;
    st.editing = false;
    el.title.value = '';
    el.body.value = '';
    renderAll();
  }

  function newNote() {
    st.query = '';
    el.query.value = '';
    st.expanded = false;
    startNew();
    setCaret(el.title, 0);
  }

  function edit(id) {
    const note = st.notes.find((n) => n.id === id);
    if (!note) return;
    const parts = Model.splitTitle(note.text);
    st.currentId = id;
    st.editing = true;
    el.title.value = parts.title;
    el.body.value = parts.body;
    st.query = '';
    el.query.value = '';
    collapse();
    renderAll();
    focusEditor();
  }

  /* Adds a note dropped onto the notch; its first line becomes the title. */
  function addNote(text) {
    const clean = String(text || '').trim();
    if (!clean) return null;
    const note = Model.createNote(clean.slice(0, Model.MAX_TEXT), Date.now());
    st.notes = [note].concat(st.notes);
    scheduleSave();
    renderList();
    renderBar();
    return note;
  }

  /* ---------- Opening and closing the notes list ---------- */

  function expandNow() {
    clearTimeout(dwellTimer);
    clearTimeout(collapseTimer);
    el.notes.classList.remove('is-hot');
    if (!st.expanded) {
      st.expanded = true;
      renderLayout();
    }
  }

  function collapse() {
    clearTimeout(dwellTimer);
    clearTimeout(collapseTimer);
    el.notes.classList.remove('is-hot');
    if (st.expanded) {
      st.expanded = false;
      renderLayout();
    }
  }

  function scheduleCollapse() {
    clearTimeout(collapseTimer);
    collapseTimer = setTimeout(() => {
      if (!el.notes.contains(document.activeElement)) collapse();
    }, COLLAPSE_MS);
  }

  /* Opening takes intent: rest on the bar for a moment, or click it. */
  function onNotesEnter() {
    clearTimeout(collapseTimer);
    if (isExpanded()) return;
    el.notes.classList.add('is-hot');
    clearTimeout(dwellTimer);
    dwellTimer = setTimeout(expandNow, DWELL_MS);
  }

  function onNotesLeave() {
    clearTimeout(dwellTimer);
    el.notes.classList.remove('is-hot');
    if (st.expanded) scheduleCollapse();
  }

  /* The bottom row never opens the list; it only keeps an open list open. */
  function onBottomEnter() {
    if (st.expanded) clearTimeout(collapseTimer);
  }

  function onBottomLeave() {
    if (st.expanded) scheduleCollapse();
  }

  function backToWriting() {
    st.query = '';
    el.query.value = '';
    collapse();
    renderAll();
    focusEditor();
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
    renderBar();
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
      el.title.value = '';
      el.body.value = '';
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
    renderBar();
  }

  function showToast(toast) {
    clearTimeout(toastTimer);
    st.toast = toast;
    const deleted = toast.kind === 'deleted';
    el['toast-icon'].className = deleted ? 'toast-icon red' : 'toast-icon green';
    el['toast-icon'].replaceChildren(icon(deleted ? 'trash' : 'check', 16, false));
    el['toast-text'].textContent = deleted
      ? 'Deleted “' + (Model.titleBody(toast.note.text).title || 'note') + '”'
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

  /* ---------- Lock ---------- */

  function toggleLock() {
    st.locked = !st.locked;
    el.lock.setAttribute('aria-pressed', st.locked ? 'true' : 'false');
    el.lock.title = st.locked ? 'Kept open — click to allow closing' : 'Keep open';
  }

  /* ---------- Hooks used by the notch ---------- */

  function onOpen(opts) {
    el.panel.setAttribute('aria-hidden', 'false');
    if (Date.now() - lastClosedAt > RESUME_MS) {
      st.currentId = null;
      st.editing = false;
      el.title.value = '';
      el.body.value = '';
    }
    st.dirty = false;
    st.expanded = false;
    st.query = '';
    el.query.value = '';
    renderAll();
    clearInterval(tickTimer);
    tickTimer = setInterval(() => {
      if (!el.list.contains(document.activeElement)) renderList();
    }, TICK_MS);
    if (opts && opts.focus) focusEditor();
  }

  /* Returns true when a note was written while the panel was open. */
  function onClose() {
    el.panel.setAttribute('aria-hidden', 'true');
    lastClosedAt = Date.now();
    clearInterval(tickTimer);
    clearTimeout(dwellTimer);
    clearTimeout(collapseTimer);
    el.notes.classList.remove('is-hot');
    hideToast();
    const active = document.activeElement;
    if (active && el.panel.contains(active)) active.blur();
    const wrote = st.dirty && !!st.currentId;
    st.dirty = false;
    if (saveTimer) flush();
    return wrote;
  }

  /* Typed something since opening, with the cursor still in the box. */
  function isTyping() {
    const a = document.activeElement;
    return st.dirty && (a === el.title || a === el.body) && currentText().trim() !== '';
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
    focusDraft: focusEditor,
    addNote,
    flush: flushNow,
    count
  };
})();
