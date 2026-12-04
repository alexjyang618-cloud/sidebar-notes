/*
 * Notes model: pure functions shared by the main process (Node) and the
 * renderer (loaded as a plain script, exposed as window.SNModel).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SNModel = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MAX_NOTES = 10000;
  const MAX_TEXT = 100000;
  const DAY_MS = 24 * 60 * 60 * 1000;
  const GROUP_ORDER = ['Pinned', 'Today', 'Yesterday', 'Earlier'];

  function newId(now) {
    const rand = Math.random().toString(36).slice(2, 10);
    return 'n' + Math.floor(now).toString(36) + rand;
  }

  function createNote(text, now) {
    return { id: newId(now), text: String(text), createdAt: now, updatedAt: now, pinned: false };
  }

  function startOfDay(ts) {
    const d = new Date(ts);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }

  function startOfYesterday(now) {
    const d = new Date(startOfDay(now));
    d.setDate(d.getDate() - 1);
    return d.getTime();
  }

  function dayBucket(ts, now) {
    if (ts >= startOfDay(now)) return 'Today';
    if (ts >= startOfYesterday(now)) return 'Yesterday';
    return 'Earlier';
  }

  function clock(ts) {
    return new Date(ts).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }

  /*
   * Short label for a note's time. Inside a date group ("Yesterday") the
   * day is implied, so only the clock time is shown there.
   */
  function timeLabel(ts, now, inDateGroup) {
    const diff = Math.max(0, now - ts);
    const bucket = dayBucket(ts, now);
    if (bucket === 'Today') {
      if (diff < 60 * 1000) return 'Just now';
      if (diff < 60 * 60 * 1000) return Math.floor(diff / 60000) + ' min ago';
      return clock(ts);
    }
    if (bucket === 'Yesterday') return inDateGroup ? clock(ts) : 'Yesterday';
    const d = new Date(ts);
    if (now - ts < 6 * DAY_MS) return d.toLocaleDateString(undefined, { weekday: 'short' });
    const sameYear = d.getFullYear() === new Date(now).getFullYear();
    return d.toLocaleDateString(undefined, sameYear
      ? { month: 'short', day: 'numeric' }
      : { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function oneLine(text) {
    return String(text).replace(/\s+/g, ' ').trim();
  }

  function normalizeQuery(query) {
    return oneLine(query || '').toLowerCase();
  }

  /* The editor's two fields: the first line of a note is its title. */
  function splitTitle(text) {
    const s = String(text);
    const i = s.indexOf('\n');
    return i < 0 ? { title: s, body: '' } : { title: s.slice(0, i), body: s.slice(i + 1) };
  }

  function joinTitle(title, body) {
    return body.length ? title + '\n' + body : title;
  }

  /*
   * For lists and previews, like Apple Notes: the first non-empty line is
   * the title and the rest, on one line, is the body.
   */
  function titleBody(text) {
    const lines = String(text).split(/\r?\n/);
    const i = lines.findIndex((l) => l.trim());
    if (i < 0) return { title: '', body: '' };
    return { title: lines[i].trim(), body: oneLine(lines.slice(i + 1).join(' ')) };
  }

  /* Body preview; when a search hits deep in the body, start near the match. */
  function previewFor(body, query) {
    if (!body) return '';
    const q = normalizeQuery(query);
    if (!q) return body;
    const i = body.toLowerCase().indexOf(q);
    return i > 24 ? '…' + body.slice(i - 16) : body;
  }

  function sortNotes(notes) {
    return notes.slice().sort((a, b) => (b.updatedAt - a.updatedAt) || (b.createdAt - a.createdAt));
  }

  function filterNotes(notes, query) {
    const q = normalizeQuery(query);
    if (!q) return notes.slice();
    return notes.filter((n) => oneLine(n.text).toLowerCase().includes(q));
  }

  /* Pinned notes first, then Today / Yesterday / Earlier, newest first. */
  function groupNotes(notes, query, now) {
    const list = sortNotes(filterNotes(notes, query));
    const map = { Pinned: [], Today: [], Yesterday: [], Earlier: [] };
    for (const n of list) map[n.pinned ? 'Pinned' : dayBucket(n.updatedAt, now)].push(n);
    return {
      total: list.length,
      groups: GROUP_ORDER.filter((k) => map[k].length > 0).map((k) => ({ label: k, items: map[k] }))
    };
  }

  /* Splits text into plain and matching runs, for highlighting search hits. */
  function splitMatches(text, query) {
    const s = String(text);
    const q = normalizeQuery(query);
    if (!q) return [{ t: s, hit: false }];
    const lower = s.toLowerCase();
    if (lower.length !== s.length) return [{ t: s, hit: false }];
    const out = [];
    let i = 0;
    while (i < s.length) {
      const j = lower.indexOf(q, i);
      if (j < 0) {
        out.push({ t: s.slice(i), hit: false });
        break;
      }
      if (j > i) out.push({ t: s.slice(i, j), hit: false });
      out.push({ t: s.slice(j, j + q.length), hit: true });
      i = j + q.length;
    }
    return out;
  }

  /*
   * Autosave: the text box is always bound to one note. Typing into an
   * empty box creates a note; typing more updates it. Clearing a brand-new
   * note removes it; clearing a note being edited keeps its last text.
   */
  function applyDraft(notes, currentId, text, editing, now) {
    const exists = !!currentId && notes.some((n) => n.id === currentId);
    if (String(text).trim()) {
      if (exists) {
        return {
          notes: notes.map((n) => (n.id === currentId ? Object.assign({}, n, { text: String(text), updatedAt: now }) : n)),
          currentId
        };
      }
      const note = createNote(text, now);
      return { notes: [note].concat(notes), currentId: note.id };
    }
    if (exists && !editing) {
      return { notes: notes.filter((n) => n.id !== currentId), currentId: null };
    }
    return { notes, currentId: exists ? currentId : null };
  }

  function sanitizeNotes(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    const seen = new Set();
    const now = Date.now();
    for (const n of raw) {
      if (out.length >= MAX_NOTES) break;
      if (!n || typeof n !== 'object') continue;
      if (typeof n.text !== 'string' || !n.text.trim()) continue;
      let id = typeof n.id === 'string' && n.id.length > 0 && n.id.length <= 64 ? n.id : null;
      while (!id || seen.has(id)) id = newId(now);
      seen.add(id);
      const createdAt = Number.isFinite(n.createdAt) ? n.createdAt : now;
      const updatedAt = Number.isFinite(n.updatedAt) ? n.updatedAt : createdAt;
      out.push({ id, text: n.text.slice(0, MAX_TEXT), createdAt, updatedAt, pinned: n.pinned === true });
    }
    return out;
  }

  function fmtDate(ts) {
    return new Date(ts).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
  }

  function fmtStamp(ts) {
    return new Date(ts).toLocaleString(undefined, {
      year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'
    });
  }

  /* Export sections: Pinned, then one section per calendar day. */
  function exportSections(notes) {
    const sorted = sortNotes(notes);
    const sections = [];
    const pinned = sorted.filter((n) => n.pinned);
    if (pinned.length) sections.push({ title: 'Pinned', notes: pinned });
    let cur = null;
    for (const n of sorted) {
      if (n.pinned) continue;
      const key = startOfDay(n.updatedAt);
      if (!cur || cur.key !== key) {
        cur = { key, title: fmtDate(n.updatedAt), notes: [] };
        sections.push(cur);
      }
      cur.notes.push(n);
    }
    return sections;
  }

  function countLabel(count) {
    return count + ' ' + (count === 1 ? 'note' : 'notes');
  }

  function toMarkdown(notes, now) {
    const lines = ['# Sidebar Notes', '', 'Exported ' + fmtStamp(now) + ' · ' + countLabel(notes.length), ''];
    for (const s of exportSections(notes)) {
      lines.push('## ' + s.title, '');
      for (const n of s.notes) {
        const body = n.text.trim().split(/\r?\n/);
        lines.push('- **' + body[0].trim().replace(/([\\*_])/g, '\\$1') + '**');
        for (const extra of body.slice(1)) lines.push('  ' + extra);
        lines.push('  _' + fmtStamp(n.updatedAt) + '_');
      }
      lines.push('');
    }
    return lines.join('\n');
  }

  function toPlainText(notes, now) {
    const lines = ['Sidebar Notes', 'Exported ' + fmtStamp(now) + ' · ' + countLabel(notes.length), ''];
    for (const s of exportSections(notes)) {
      lines.push('== ' + s.title + ' ==', '');
      for (const n of s.notes) {
        lines.push(fmtStamp(n.updatedAt), n.text.trim(), '');
      }
    }
    return lines.join('\n');
  }

  return {
    MAX_NOTES,
    MAX_TEXT,
    createNote,
    dayBucket,
    timeLabel,
    oneLine,
    normalizeQuery,
    splitTitle,
    joinTitle,
    titleBody,
    previewFor,
    sortNotes,
    filterNotes,
    groupNotes,
    splitMatches,
    applyDraft,
    sanitizeNotes,
    toMarkdown,
    toPlainText,
    countLabel
  };
});
