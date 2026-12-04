/*
 * Local storage for notes and settings: JSON files in the app's data folder,
 * written atomically (temp file, flush to disk, rename) one write at a time.
 */
const fs = require('fs');
const path = require('path');
const Model = require('../shared/model');
const { isEdge } = require('../shared/motion');

const DEFAULT_SETTINGS = Object.freeze({
  edge: 'right',
  pos: 0.5,
  displayId: null,
  finish: 'black',
  hotkey: 'Alt+Shift+N'
});

function normalizeSettings(raw) {
  const s = Object.assign({}, DEFAULT_SETTINGS, raw && typeof raw === 'object' ? raw : {});
  return {
    edge: isEdge(s.edge) ? s.edge : DEFAULT_SETTINGS.edge,
    pos: Number.isFinite(s.pos) ? Math.min(1, Math.max(0, s.pos)) : DEFAULT_SETTINGS.pos,
    displayId: Number.isFinite(s.displayId) ? s.displayId : null,
    finish: s.finish === 'bezel' ? 'bezel' : 'black',
    hotkey: typeof s.hotkey === 'string' && s.hotkey.length > 0 && s.hotkey.length <= 60 ? s.hotkey : DEFAULT_SETTINGS.hotkey
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function atomicWrite(file, content) {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.tmp';
  const handle = await fs.promises.open(tmp, 'w');
  try {
    await handle.writeFile(content, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  /* Windows can briefly lock files (antivirus, indexer): retry the swap. */
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.promises.rename(tmp, file);
      return;
    } catch (err) {
      const retryable = err && (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES');
      if (!retryable || attempt >= 5) {
        await fs.promises.rm(tmp, { force: true }).catch(() => {});
        throw err;
      }
      await sleep(40 * (attempt + 1));
    }
  }
}

class Store {
  constructor(dir) {
    this.dir = dir;
    this.notesFile = path.join(dir, 'notes.json');
    this.settingsFile = path.join(dir, 'settings.json');
    this.queue = Promise.resolve();
  }

  /* A file that exists but can't be parsed is set aside, never overwritten. */
  readJson(file) {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return undefined;
      throw err;
    }
    try {
      return JSON.parse(text);
    } catch (err) {
      const aside = file.replace(/\.json$/, '') + '.unreadable-' + Date.now() + '.json';
      try { fs.renameSync(file, aside); } catch (_) { /* leave it in place */ }
      console.error('Could not read ' + file + '; moved it to ' + aside);
      return undefined;
    }
  }

  loadNotes() {
    const raw = this.readJson(this.notesFile);
    if (raw === undefined) return [];
    return Model.sanitizeNotes(Array.isArray(raw) ? raw : raw.notes);
  }

  saveNotes(notes) {
    return this.write(this.notesFile, { version: 1, notes });
  }

  loadSettings() {
    return normalizeSettings(this.readJson(this.settingsFile));
  }

  saveSettings(settings) {
    return this.write(this.settingsFile, normalizeSettings(settings));
  }

  write(file, data) {
    const json = JSON.stringify(data, null, 2) + '\n';
    const next = this.queue.catch(() => {}).then(() => atomicWrite(file, json));
    this.queue = next;
    return next;
  }

  whenIdle() {
    return this.queue.catch(() => {});
  }
}

module.exports = { Store, normalizeSettings, DEFAULT_SETTINGS };
