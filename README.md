# Sidebar Notes

A small black notch on the edge of your screen. Hover it and it springs open into a notes panel, so you can write an idea down before it disappears. Built with Electron for Windows.

## What it does

- **Notch on any edge.** A flat 12 × 96 px notch sits flush against the screen edge, always on top. Hover it and it opens with a soft spring: about 5% overshoot, settling in 0.6 s. Move away and it closes in 0.28 s.
- **Move it anywhere.** Hold the notch (or the grip in the panel) for a quarter second. It becomes a wobbling blob with ripples, and when you let go it snaps to the nearest edge. It works on multiple monitors and remembers where you left it.
- **Writing first.** The writing box fills almost the whole panel.
  - The first line is the note's bold title and everything below it is the body, as in Apple Notes.
  - Enter starts a new line and Ctrl+Enter (or the white + button) starts a new note.
  - New notes start with the cursor in the title.
- **Autosave.** There's no Save button; notes save as you type. A dot shows the status: gray when empty, yellow while saving, green once saved.
- **Past notes.** Notes live in a slim bar under the writing box, showing the count and your latest note.
  - Rest the pointer on the bar for about half a second, or click it, and it slides open. Passing over it on the way somewhere else does nothing.
  - Each note shows its bold title, then the time and a preview of the rest, grouped into Pinned, Today, Yesterday and Earlier.
  - Click a note to edit it.
- **Search.** Searches titles and text, filters as you type and highlights matches.
- **Quick delete.** One click deletes a note, and a 5-second Undo bar lets you take it back.
- **Pin and copy.** Hover a note to pin it to the top or copy its text.
- **Drop text on the notch.** Drag selected text from any app onto the notch to save it as a note; its first line becomes the title. The notch pulses green when a note is saved.
- **Keep open.** The lock button stops the panel from closing when the mouse leaves. The panel also stays open while you're typing.
- **Tray, not taskbar.** The app has no taskbar button and doesn't appear in Alt+Tab. Its icon is in the hidden tray icons (^). Click the icon to open the panel; right-click it for:
  - dock to an edge
  - notch finish (black or light-gray bezel)
  - launch at startup
  - hide the notch for 1 hour
  - export notes (Markdown with bold titles, or plain text)
  - quit
- **Hotkey.** Alt+Shift+N opens or closes the panel from anywhere. If another app already uses it, the app falls back to Ctrl+Alt+Shift+N. The tray menu shows which one is active.

## Run it

```bash
npm install
```

```bash
npm start
```

## Build a Windows installer

```bash
npm run dist
```

This writes an installer and a portable `.exe` to `dist/`. Build on Windows for best results.

## Where notes are kept

Notes and settings are plain JSON files in `%APPDATA%\Sidebar Notes\`:

- `notes.json`: your notes. Every save is written atomically, so a crash can't leave a half-written file. If the file ever can't be read, it's moved aside (renamed to `notes.unreadable-…json`), never overwritten.
- `settings.json`: the edge, the position, the finish and the hotkey. To use a different hotkey, set `"hotkey"` to an [Electron accelerator](https://www.electronjs.org/docs/latest/api/accelerator) such as `"Ctrl+Alt+J"`, then restart the app.

## Tests

```bash
npm test
```

```bash
npm run test:ui
```

- `npm test` runs the unit tests: notes model, notch geometry, storage, and the main process against a fake Electron.
- `npm run test:ui` drives the real panel in Chromium (via Playwright) through hover, writing with a title, opening the notes list, search, delete and undo, pin, copy, editing, drag-to-dock and text drop. It saves screenshots to `test/ui/output/`.

## How it works

- **One window.** A single frameless, transparent, always-on-top window. While docked, it's a strip along one edge, deep enough for the open panel. While you drag, it covers the whole work area. The page's coordinates are pinned to a corner that both sizes share, so switching between them never shifts anything.
- **Click-through.** Clicks pass through every transparent pixel. The page tells the main process whether the pointer is over the notch or the panel, and the window ignores the mouse otherwise. Mouse moves are still forwarded, so hover keeps working.
- **Security.** The page runs sandboxed with context isolation and a strict Content Security Policy. It reaches the main process only through the small bridge in `src/preload/preload.js`.

```
src/main/       main process: window, tray, hotkey, IPC, storage
src/preload/    the bridge exposed to the page
src/renderer/   the notch and panel (plain HTML, CSS and JavaScript)
src/shared/     notes model and notch geometry, shared and unit-tested
scripts/        icon generator
test/           unit tests and the browser UI test
```
