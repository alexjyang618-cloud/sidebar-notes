/*
 * Runs the main process against a fake Electron module, to check the
 * wiring: window options, click-through, docking, saving, tray menu, hotkey.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { EventEmitter } = require('events');

function createFakeElectron(userData, opts) {
  const calls = { ignore: [], bounds: [], sent: [], focus: 0, blur: 0, shortcuts: [], clipboard: [], login: [] };
  const handlers = {};
  const listeners = {};
  let readyResolve;
  const ready = new Promise((r) => { readyResolve = r; });

  const displays = [
    { id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1032 } },
    { id: 2, workArea: { x: 1920, y: 0, width: 1280, height: 984 } }
  ];
  let cursor = { x: 100, y: 100 };

  class FakeWebContents extends EventEmitter {
    send(channel, msg) { calls.sent.push({ channel, msg }); }
    setWindowOpenHandler(fn) { this.openHandler = fn; }
    reload() {}
  }

  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.webContents = new FakeWebContents();
      this.focused = false;
      calls.window = this;
    }
    setAlwaysOnTop(on, level) { this.top = [on, level]; }
    setIgnoreMouseEvents(ignore, o) { calls.ignore.push({ ignore, forward: !!(o && o.forward) }); }
    setBounds(b) { calls.bounds.push(b); }
    loadFile(f) { this.file = f; }
    isDestroyed() { return false; }
    isFocused() { return this.focused; }
    focus() { calls.focus++; this.focused = true; }
    blur() { calls.blur++; this.focused = false; }
    showInactive() { this.visible = true; }
    isVisible() { return !!this.visible; }
    hide() { this.visible = false; }
  }

  class Tray extends EventEmitter {
    constructor(image) { super(); this.image = image; calls.tray = this; }
    setContextMenu(menu) { this.menu = menu; }
    setToolTip(t) { this.tip = t; }
    setImage(i) { this.image = i; }
  }

  const app = new EventEmitter();
  Object.assign(app, {
    isPackaged: false,
    requestSingleInstanceLock: () => true,
    whenReady: () => ready,
    getPath: (name) => (name === 'userData' ? userData : os.tmpdir()),
    getAppPath: () => path.join(__dirname, '..', '..'),
    setAppUserModelId() {},
    quit() { calls.quit = (calls.quit || 0) + 1; },
    getLoginItemSettings: () => ({ openAtLogin: false }),
    setLoginItemSettings: (s) => calls.login.push(s)
  });

  const electron = {
    app,
    BrowserWindow,
    Tray,
    Menu: { buildFromTemplate: (template) => ({ template }) },
    ipcMain: {
      handle: (ch, fn) => { handlers[ch] = fn; },
      on: (ch, fn) => { listeners[ch] = fn; }
    },
    screen: Object.assign(new EventEmitter(), {
      getAllDisplays: () => displays,
      getPrimaryDisplay: () => displays[0],
      getCursorScreenPoint: () => cursor,
      getDisplayNearestPoint: (p) => (p.x >= 1920 ? displays[1] : displays[0])
    }),
    globalShortcut: {
      register: (accel) => {
        calls.shortcuts.push(accel);
        return !(opts && opts.taken && opts.taken.includes(accel));
      },
      unregisterAll() {}
    },
    nativeImage: { createFromPath: (p) => ({ path: p }) },
    nativeTheme: Object.assign(new EventEmitter(), { shouldUseDarkColors: true, shouldUseDarkColorsForSystemIntegratedUI: true }),
    clipboard: { writeText: (t) => calls.clipboard.push(t) },
    dialog: { showErrorBox() {}, showSaveDialog: async () => ({ canceled: true }) }
  };

  return {
    electron,
    calls,
    handlers,
    listeners,
    ready: () => readyResolve(),
    setCursor: (p) => { cursor = p; },
    sender: () => ({ sender: calls.window.webContents })
  };
}

function loadMain(fake) {
  const mainPath = require.resolve('../../src/main/main.js');
  delete require.cache[mainPath];
  const original = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return fake.electron;
    return original.call(this, request, parent, isMain);
  };
  try {
    return require(mainPath);
  } finally {
    Module._load = original;
  }
}

const tick = () => new Promise((r) => setTimeout(r, 20));

/* Waits for a condition instead of guessing a delay (disks are slower on CI). */
async function waitFor(check, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 15));
  }
  return false;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    return null;
  }
}

test('main process: window, click-through, docking, saving, tray', async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sidebar-main-'));
  const fake = createFakeElectron(userData, { taken: ['Alt+Shift+N'] });
  const main = loadMain(fake);
  fake.ready();
  await tick();

  const w = fake.calls.window;
  assert.ok(w, 'window created');
  const o = w.options;
  assert.equal(o.transparent, true);
  assert.equal(o.frame, false);
  assert.equal(o.skipTaskbar, true);
  assert.equal(o.alwaysOnTop, true);
  assert.equal(o.webPreferences.contextIsolation, true);
  assert.equal(o.webPreferences.sandbox, true);
  assert.equal(o.webPreferences.nodeIntegration, false);
  assert.ok(fs.existsSync(o.webPreferences.preload), 'preload exists');
  assert.ok(fs.existsSync(w.file), 'renderer page exists');
  /* Default: docked to the right edge of the primary display. */
  assert.deepEqual({ x: o.x, y: o.y, width: o.width, height: o.height }, { x: 1520, y: 0, width: 400, height: 1032 });

  /* Hotkey falls back when the first choice is taken. */
  assert.deepEqual(fake.calls.shortcuts.slice(0, 2), ['Alt+Shift+N', 'Ctrl+Alt+Shift+N']);
  assert.equal(main._test.state().activeHotkey, 'Ctrl+Alt+Shift+N');

  /* Init payload. */
  const init = await fake.handlers.init(fake.sender());
  assert.deepEqual(init.workArea, { w: 1920, h: 1032 });
  assert.equal(init.settings.edge, 'right');
  assert.deepEqual(init.notes, []);

  /* Opening from the Start menu opens the panel, once the page is listening. */
  fake.listeners['renderer:ready'](fake.sender());
  assert.deepEqual(fake.calls.sent.at(-1).msg, { type: 'open', focus: true });
  assert.equal(fake.calls.focus, 1);
  fake.listeners['renderer:ready'](fake.sender());
  assert.equal(fake.calls.focus, 1, 'only once per launch');

  /* Hover-open asks for the keyboard; nothing happens if it already has it. */
  fake.calls.window.focused = false;
  fake.listeners['win:focus'](fake.sender());
  assert.equal(fake.calls.focus, 2);
  fake.listeners['win:focus'](fake.sender());
  assert.equal(fake.calls.focus, 2);
  fake.calls.window.focused = false;

  /* Unknown senders are refused. */
  assert.throws(() => fake.handlers.init({ sender: {} }), /Unexpected sender/);

  /* Click-through toggling. */
  fake.listeners['win:interactive'](fake.sender(), true);
  fake.listeners['win:interactive'](fake.sender(), false);
  const last2 = fake.calls.ignore.slice(-2);
  if (process.platform === 'win32' || process.platform === 'darwin') {
    assert.deepEqual(last2, [{ ignore: false, forward: false }, { ignore: true, forward: true }]);
  } else {
    assert.deepEqual(last2, [{ ignore: false, forward: false }, { ignore: false, forward: false }]);
  }

  /* Drag: full work area, then dock to the top edge. */
  fake.listeners['win:mode'](fake.sender(), { mode: 'full', edge: 'right' });
  assert.deepEqual(fake.calls.bounds.at(-1), { x: 0, y: 0, width: 1920, height: 1032 });
  fake.listeners.dock(fake.sender(), { edge: 'top', frac: 0.3 });
  fake.listeners['win:mode'](fake.sender(), { mode: 'docked', edge: 'top' });
  assert.deepEqual(fake.calls.bounds.at(-1), { x: 0, y: 0, width: 1920, height: 640 });

  /* Dragging onto the second monitor moves the window there. */
  fake.listeners.drag(fake.sender(), true);
  fake.listeners['win:mode'](fake.sender(), { mode: 'full', edge: 'top' });
  fake.setCursor({ x: 2500, y: 300 });
  assert.ok(await waitFor(() => fake.calls.bounds.at(-1).x === 1920), 'window follows the cursor to the second monitor');
  fake.listeners.drag(fake.sender(), false);
  assert.deepEqual(fake.calls.bounds.at(-1), { x: 1920, y: 0, width: 1280, height: 984 });
  const wa = fake.calls.sent.filter((s) => s.msg.type === 'workarea').at(-1);
  assert.deepEqual([wa.msg.w, wa.msg.h], [1280, 984]);

  /* Saving notes writes them to disk and updates the tray. */
  const notes = [{ id: 'a', text: 'hello', createdAt: 1, updatedAt: 2, pinned: false }, { text: '' }];
  const res = await fake.handlers['notes:save'](fake.sender(), notes);
  assert.deepEqual(res, { ok: true, count: 1 });
  const onDisk = JSON.parse(fs.readFileSync(path.join(userData, 'notes.json'), 'utf8'));
  assert.equal(onDisk.notes.length, 1);
  assert.match(fake.calls.tray.tip, /1 note/);

  /* Settings were persisted with the new edge. */
  assert.ok(await waitFor(() => {
    const settings = readJson(path.join(userData, 'settings.json'));
    return settings && settings.edge === 'top' && settings.pos === 0.3;
  }), 'settings saved with the new edge');

  /* Tray menu items. */
  const labels = fake.calls.tray.menu.template.map((i) => i.label || i.type);
  assert.deepEqual(labels.slice(2), [
    'Open notes', 'Dock to', 'Notch finish', 'Launch at startup', 'Hide notch for 1 hour', 'Export notes…', 'separator', 'Quit Sidebar Notes'
  ]);
  const dockItems = fake.calls.tray.menu.template[3].submenu;
  assert.deepEqual(dockItems.map((i) => [i.label, i.checked]), [['Left', false], ['Right', false], ['Top', true], ['Bottom', false]]);

  /* Tray "Dock to > Left" tells the page to move. */
  dockItems[0].click();
  assert.equal(fake.calls.sent.at(-1).msg.type, 'dock-to');
  assert.equal(fake.calls.sent.at(-1).msg.edge, 'left');

  /* Opening from the tray focuses; closing gives focus back. */
  fake.calls.tray.emit('click');
  assert.equal(fake.calls.focus, 3);
  assert.deepEqual(fake.calls.sent.at(-1).msg, { type: 'open', focus: true });
  fake.listeners['panel:opened'](fake.sender());
  fake.listeners['panel:closed'](fake.sender(), { blur: true });
  assert.equal(fake.calls.blur, 1);
  /* A tray click right after a close doesn't reopen it. */
  fake.calls.tray.emit('click');
  assert.equal(fake.calls.focus, 3);

  /* Copy goes through the main-process clipboard. */
  fake.listeners.clipboard(fake.sender(), 'copied text');
  assert.deepEqual(fake.calls.clipboard, ['copied text']);

  /* Hide for an hour, then show again. */
  fake.calls.tray.menu.template[6].click();
  assert.equal(w.visible, false);
  assert.equal(fake.calls.tray.menu.template[6].label, 'Show notch now');
  fake.calls.tray.menu.template[6].click();
  assert.equal(w.visible, true);

  /* Quit waits for the page to flush its last edits. */
  const quitEvent = { prevented: false, preventDefault() { this.prevented = true; } };
  fake.electron.app.emit('before-quit', quitEvent);
  assert.equal(quitEvent.prevented, true);
  assert.equal(fake.calls.sent.at(-1).msg.type, 'flush');
  fake.listeners.flushed(fake.sender());
  assert.ok(await waitFor(() => fake.calls.quit === 1), 'quits once edits and pending writes are saved');
});

test('main process: a launch at login only shows the notch', async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sidebar-login-'));
  const fake = createFakeElectron(userData);
  process.argv.push('--startup');
  try {
    loadMain(fake);
  } finally {
    process.argv.splice(process.argv.indexOf('--startup'), 1);
  }
  fake.ready();
  await tick();
  fake.listeners['renderer:ready'](fake.sender());
  assert.equal(fake.calls.focus, 0);
  assert.equal(fake.calls.sent.filter((s) => s.msg.type === 'open').length, 0);
});
