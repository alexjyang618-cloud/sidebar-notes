/*
 * Sidebar Notes, main process.
 *
 * One frameless, transparent, always-on-top window holds the notch. While
 * docked it is a strip along one screen edge, deep enough for the open panel;
 * while the notch is being dragged it covers the whole work area. Clicks
 * pass through every transparent pixel: the page reports whether the
 * pointer is over the notch or panel, and the window ignores the mouse
 * otherwise (mouse moves are still forwarded so hover keeps working).
 *
 * There is no taskbar button; the app lives in the system tray.
 */
const path = require('path');
const fs = require('fs');
const {
  app, BrowserWindow, Tray, Menu, ipcMain, screen, globalShortcut,
  nativeImage, nativeTheme, clipboard, dialog
} = require('electron');
const { Store } = require('./store');
const Motion = require('../shared/motion');
const Model = require('../shared/model');

const APP_ID = 'com.sidebarnotes.app';
const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';
const CAN_CLICK_THROUGH = IS_WIN || IS_MAC;
const HIDE_MS = 60 * 60 * 1000;
/* Windows starts the app at login with this flag; only then does it stay closed. */
const STARTUP_FLAG = '--startup';
const LAUNCHED_AT_LOGIN = process.argv.includes(STARTUP_FLAG);
const FLUSH_TIMEOUT_MS = 1500;
const TRAY_REOPEN_GUARD_MS = 400;
const FALLBACK_HOTKEYS = ['Alt+Shift+N', 'Ctrl+Alt+Shift+N'];
const ASSETS = path.join(__dirname, '..', '..', 'assets');
const EDGE_LABELS = { left: 'Left', right: 'Right', top: 'Top', bottom: 'Bottom' };

let win = null;
let tray = null;
let store = null;
let settings = null;
let notes = [];
let mode = 'docked';
let displayId = null;
let panelOpen = false;
let lastPanelClose = 0;
let hiddenUntil = 0;
let hideTimer = null;
let dragPoll = null;
let activeHotkey = null;
let lastMenuCount = -1;
let quitting = false;
let readyToQuit = false;
let flushWaiters = [];
let launchHandled = false;

/* ---------- Displays and window bounds ---------- */

function currentDisplay() {
  const all = screen.getAllDisplays();
  const found = all.find((d) => d.id === displayId) || all.find((d) => d.id === settings.displayId);
  const d = found || screen.getPrimaryDisplay();
  displayId = d.id;
  return d;
}

function workAreaSize() {
  const wa = currentDisplay().workArea;
  return { w: wa.width, h: wa.height };
}

function targetBounds() {
  const wa = currentDisplay().workArea;
  const b = mode === 'full' ? wa : Motion.dockedBounds(wa, settings.edge);
  return { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) };
}

function applyBounds() {
  if (!win || win.isDestroyed()) return;
  win.setBounds(targetBounds());
}

function setInteractive(on) {
  if (!win || win.isDestroyed()) return;
  if (on || !CAN_CLICK_THROUGH) win.setIgnoreMouseEvents(false);
  else win.setIgnoreMouseEvents(true, { forward: true });
}

function send(type, payload) {
  if (!win || win.isDestroyed()) return;
  win.webContents.send('evt', Object.assign({ type }, payload || {}));
}

function onDisplaysChanged() {
  if (!win || win.isDestroyed()) return;
  currentDisplay();
  applyBounds();
  const size = workAreaSize();
  send('workarea', { w: size.w, h: size.h, edge: settings.edge, frac: settings.pos });
}

/* ---------- Window ---------- */

function createWindow() {
  win = new BrowserWindow(Object.assign(targetBounds(), {
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    focusable: true,
    thickFrame: false,
    roundedCorners: false,
    title: 'Sidebar Notes',
    icon: path.join(ASSETS, IS_WIN ? 'icon.ico' : 'icon.png'),
    /* "toolbar" keeps it out of the taskbar and Alt+Tab on Windows. */
    type: IS_WIN ? 'toolbar' : undefined,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      devTools: !app.isPackaged
    }
  }));

  win.setAlwaysOnTop(true, 'screen-saver');
  setInteractive(false);

  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('render-process-gone', () => {
    if (!quitting && win && !win.isDestroyed()) win.reload();
  });

  win.on('blur', () => send('blur'));
  win.on('close', (e) => {
    if (!quitting) e.preventDefault();
  });
  win.once('ready-to-show', () => {
    if (!isHidden()) win.showInactive();
  });

  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

function fromApp(event) {
  return !!win && !win.isDestroyed() && event.sender === win.webContents;
}

/* ---------- Panel control ---------- */

function openPanel(focus) {
  if (!win || win.isDestroyed()) return;
  if (isHidden()) showNotch();
  setInteractive(true);
  if (focus) win.focus();
  send('open', { focus: !!focus });
}

function togglePanel() {
  if (panelOpen) {
    send('close');
  } else {
    openPanel(true);
  }
}

/* ---------- Hide for an hour ---------- */

function isHidden() {
  return hiddenUntil > Date.now();
}

function hideFor(ms) {
  if (!win || win.isDestroyed()) return;
  send('close');
  hiddenUntil = Date.now() + ms;
  clearTimeout(hideTimer);
  hideTimer = setTimeout(showNotch, ms);
  win.hide();
  refreshTray();
}

function showNotch() {
  clearTimeout(hideTimer);
  hiddenUntil = 0;
  if (win && !win.isDestroyed()) win.showInactive();
  refreshTray();
}

/* ---------- Settings actions ---------- */

function saveSettings() {
  return store.saveSettings(settings).catch((err) => console.error('Saving settings failed', err));
}

function dockTo(edge) {
  if (!Motion.isEdge(edge)) return;
  settings.edge = edge;
  settings.pos = 0.5;
  saveSettings();
  send('dock-to', { edge });
  refreshTray();
}

function setFinish(finish) {
  settings.finish = finish === 'bezel' ? 'bezel' : 'black';
  saveSettings();
  send('finish', { finish: settings.finish });
  refreshTray();
}

function loginItemOptions() {
  if (app.isPackaged) return { args: [STARTUP_FLAG] };
  return { path: process.execPath, args: [path.resolve(app.getAppPath()), STARTUP_FLAG] };
}

function loginItemsSupported() {
  return IS_WIN || IS_MAC;
}

function launchesAtStartup() {
  if (!loginItemsSupported()) return false;
  try {
    return !!app.getLoginItemSettings(loginItemOptions()).openAtLogin;
  } catch (err) {
    return false;
  }
}

function setLaunchAtStartup(on) {
  if (!loginItemsSupported()) return;
  app.setLoginItemSettings(Object.assign({ openAtLogin: !!on }, loginItemOptions()));
  refreshTray();
}

/* ---------- Saving and exporting ---------- */

function requestFlush() {
  return new Promise((resolve) => {
    if (!win || win.isDestroyed()) {
      resolve();
      return;
    }
    const timer = setTimeout(done, FLUSH_TIMEOUT_MS);
    function done() {
      clearTimeout(timer);
      flushWaiters = flushWaiters.filter((w) => w !== done);
      resolve();
    }
    flushWaiters.push(done);
    send('flush');
  });
}

async function exportNotes() {
  await requestFlush();
  const stamp = new Date().toISOString().slice(0, 10);
  const result = await dialog.showSaveDialog({
    title: 'Export notes',
    defaultPath: path.join(app.getPath('documents'), 'Sidebar Notes ' + stamp + '.md'),
    filters: [
      { name: 'Markdown', extensions: ['md'] },
      { name: 'Plain text', extensions: ['txt'] }
    ]
  });
  if (result.canceled || !result.filePath) return;
  const now = Date.now();
  const body = /\.txt$/i.test(result.filePath) ? Model.toPlainText(notes, now) : Model.toMarkdown(notes, now);
  try {
    await fs.promises.writeFile(result.filePath, body, 'utf8');
  } catch (err) {
    dialog.showErrorBox('Export failed', String((err && err.message) || err));
  }
}

/* ---------- Tray ---------- */

function trayImage() {
  const dark = typeof nativeTheme.shouldUseDarkColorsForSystemIntegratedUI === 'boolean'
    ? nativeTheme.shouldUseDarkColorsForSystemIntegratedUI
    : nativeTheme.shouldUseDarkColors;
  /* A light glyph on a dark taskbar, a dark glyph on a light one. */
  return nativeImage.createFromPath(path.join(ASSETS, dark ? 'tray-light.png' : 'tray-dark.png'));
}

function buildMenu() {
  const count = notes.length;
  const hidden = isHidden();
  return Menu.buildFromTemplate([
    { label: 'Sidebar Notes · ' + Model.countLabel(count) + ' · docked ' + settings.edge, enabled: false },
    { type: 'separator' },
    {
      label: 'Open notes',
      accelerator: activeHotkey || undefined,
      registerAccelerator: false,
      click: () => openPanel(true)
    },
    {
      label: 'Dock to',
      submenu: Motion.EDGES.map((edge) => ({
        label: EDGE_LABELS[edge],
        type: 'radio',
        checked: settings.edge === edge,
        click: () => dockTo(edge)
      }))
    },
    {
      label: 'Notch finish',
      submenu: [
        { label: 'Black', type: 'radio', checked: settings.finish === 'black', click: () => setFinish('black') },
        { label: 'Bezel (light gray)', type: 'radio', checked: settings.finish === 'bezel', click: () => setFinish('bezel') }
      ]
    },
    {
      label: 'Launch at startup',
      type: 'checkbox',
      checked: launchesAtStartup(),
      enabled: loginItemsSupported(),
      click: (item) => setLaunchAtStartup(item.checked)
    },
    hidden
      ? { label: 'Show notch now', click: showNotch }
      : { label: 'Hide notch for 1 hour', click: () => hideFor(HIDE_MS) },
    { label: 'Export notes…', click: () => { exportNotes(); } },
    { type: 'separator' },
    { label: 'Quit Sidebar Notes', click: () => app.quit() }
  ]);
}

function refreshTray() {
  if (!tray) return;
  lastMenuCount = notes.length;
  tray.setContextMenu(buildMenu());
  tray.setToolTip('Sidebar Notes · ' + Model.countLabel(notes.length));
}

function createTray() {
  tray = new Tray(trayImage());
  tray.on('click', () => {
    if (Date.now() - lastPanelClose < TRAY_REOPEN_GUARD_MS) return;
    togglePanel();
  });
  refreshTray();
  nativeTheme.on('updated', () => {
    if (tray) tray.setImage(trayImage());
  });
}

/* ---------- Global hotkey ---------- */

function registerHotkey() {
  globalShortcut.unregisterAll();
  activeHotkey = null;
  const candidates = [settings.hotkey].concat(FALLBACK_HOTKEYS);
  for (const accelerator of candidates.filter((c, i) => c && candidates.indexOf(c) === i)) {
    try {
      if (globalShortcut.register(accelerator, togglePanel)) {
        activeHotkey = accelerator;
        break;
      }
    } catch (err) {
      console.error('Invalid hotkey "' + accelerator + '"', err.message);
    }
  }
}

/* ---------- IPC ---------- */

function registerIpc() {
  ipcMain.handle('init', (event) => {
    if (!fromApp(event)) throw new Error('Unexpected sender');
    const size = workAreaSize();
    return {
      notes,
      settings: { edge: settings.edge, pos: settings.pos, finish: settings.finish },
      workArea: size,
      hotkey: activeHotkey,
      platform: process.platform
    };
  });

  ipcMain.handle('notes:save', async (event, payload) => {
    if (!fromApp(event)) throw new Error('Unexpected sender');
    notes = Model.sanitizeNotes(payload);
    await store.saveNotes(notes);
    if (notes.length !== lastMenuCount) refreshTray();
    return { ok: true, count: notes.length };
  });

  ipcMain.on('win:interactive', (event, on) => {
    if (fromApp(event)) setInteractive(!!on);
  });

  ipcMain.on('win:mode', (event, payload) => {
    if (!fromApp(event) || !payload) return;
    if (Motion.isEdge(payload.edge)) settings.edge = payload.edge;
    mode = payload.mode === 'full' ? 'full' : 'docked';
    applyBounds();
  });

  ipcMain.on('dock', (event, payload) => {
    if (!fromApp(event) || !payload || !Motion.isEdge(payload.edge)) return;
    settings.edge = payload.edge;
    settings.pos = Number.isFinite(payload.frac) ? Math.min(1, Math.max(0, payload.frac)) : 0.5;
    settings.displayId = displayId;
    saveSettings();
    refreshTray();
  });

  ipcMain.on('drag', (event, on) => {
    if (!fromApp(event)) return;
    clearInterval(dragPoll);
    dragPoll = null;
    if (!on) return;
    /* Follow the cursor onto another monitor while dragging. */
    dragPoll = setInterval(() => {
      const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      if (d.id === displayId) return;
      displayId = d.id;
      applyBounds();
      send('workarea', { w: d.workArea.width, h: d.workArea.height });
    }, 50);
  });

  ipcMain.on('clipboard', (event, text) => {
    if (fromApp(event) && typeof text === 'string') clipboard.writeText(text.slice(0, Model.MAX_TEXT));
  });

  /* The panel opened (by hover too): take the keyboard so typing goes straight in. */
  ipcMain.on('win:focus', (event) => {
    if (!fromApp(event) || win.isFocused()) return;
    setInteractive(true);
    win.focus();
  });

  ipcMain.on('panel:opened', (event) => {
    if (fromApp(event)) panelOpen = true;
  });

  ipcMain.on('panel:closed', (event, payload) => {
    if (!fromApp(event)) return;
    panelOpen = false;
    lastPanelClose = Date.now();
    if (payload && payload.blur && win.isFocused()) win.blur();
  });

  /*
   * Opening the app from the Start menu (or a shortcut) opens the panel,
   * just like the tray icon. A launch at login only shows the notch.
   */
  ipcMain.on('renderer:ready', (event) => {
    if (!fromApp(event) || launchHandled) return;
    launchHandled = true;
    if (LAUNCHED_AT_LOGIN) return;
    if (!win.isVisible() && !isHidden()) win.showInactive();
    openPanel(true);
  });

  ipcMain.on('flushed', (event) => {
    if (!fromApp(event)) return;
    flushWaiters.slice().forEach((done) => done());
  });
}

/* ---------- Lifecycle ---------- */

async function start() {
  if (IS_WIN) app.setAppUserModelId(APP_ID);
  if (IS_MAC && app.dock) app.dock.hide();

  store = new Store(app.getPath('userData'));
  try {
    settings = store.loadSettings();
    notes = store.loadNotes();
  } catch (err) {
    dialog.showErrorBox('Sidebar Notes can’t open its notes', String((err && err.message) || err));
    readyToQuit = true;
    app.quit();
    return;
  }
  displayId = settings.displayId;

  registerIpc();
  createWindow();
  registerHotkey();
  createTray();

  screen.on('display-added', onDisplaysChanged);
  screen.on('display-removed', onDisplaysChanged);
  screen.on('display-metrics-changed', onDisplaysChanged);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => openPanel(true));
  app.whenReady().then(start);

  /* The tray keeps the app alive; it only quits from the menu. */
  app.on('window-all-closed', () => {});

  app.on('before-quit', (event) => {
    quitting = true;
    if (readyToQuit) return;
    event.preventDefault();
    requestFlush()
      .then(() => (store ? store.whenIdle() : null))
      .finally(() => {
        readyToQuit = true;
        app.quit();
      });
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    clearInterval(dragPoll);
    clearTimeout(hideTimer);
  });
}

module.exports = { _test: { targetBounds, buildMenu, state: () => ({ mode, settings, notes, panelOpen, displayId, activeHotkey }) } };
