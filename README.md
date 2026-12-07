# Sidebar Notes

A small black notch on the edge of your screen. Hover it and it springs open into a notes panel, so you can write an idea down before it disappears. Built with Electron for Windows.

## Download

Get the latest version from the [Releases page](https://github.com/alexjyang618-cloud/sidebar-notes/releases/latest) (Windows 10 and 11, 64-bit):

- **`Sidebar-Notes-…-portable.exe`**: just the app. Download it and double-click to run; nothing is installed.
- **`Sidebar-Notes-Setup-….exe`**: installs it and adds it to the Start menu, so you can search for "Sidebar Notes".

The app isn't code-signed yet, so Windows SmartScreen may warn the first time: choose **More info → Run anyway**.

## What it does

- **Notch on any edge.** A flat 12 × 96 px notch sits flush against the screen edge, always on top. Hover it and it opens with a soft spring: about 5% overshoot, settling in 0.6 s. Move away and it closes in 0.28 s.
- **Move it anywhere.** Hold the notch (or the grip in the panel) for a quarter second. It becomes a wobbling blob with ripples, and when you let go it snaps to the nearest edge. It works on multiple monitors and remembers where you left it.
- **Writing first.** The writing box fills almost the whole panel.
  - The first line is the note's bold title and everything below it is the body, as in Apple Notes.
  - Enter starts a new line and Ctrl+Enter (or the white + button) starts a new note.
  - Opening the panel, even by hovering, puts the cursor in the writing box so you can start typing straight away. New notes start in the title. When the panel closes, the keyboard goes back to the app you were using.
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

## Build the installer yourself

On Windows:

```bash
npm install
```

```bash
npm run dist
```

This writes `dist/Sidebar-Notes-Setup-0.1.0.exe` and `dist/Sidebar-Notes-0.1.0-portable.exe`. Running the setup file installs the app for your user and adds **Sidebar Notes** to the Start menu, so you can search for it. Opening it from there opens the notes panel. If it's already running, it just opens the panel.

- If `npm run dist` fails with "Cannot create symbolic link: A required privilege is not held by the client", turn on Developer Mode (Settings → System → For developers) or run the terminal as administrator, then try again.
- Once installed, "Launch at startup" in the tray menu starts the app at login. It only shows the notch then, without opening the panel.

## Run it without installing

```bash
npm install
```

```bash
npm start
```

This is handy while changing the code, but Windows doesn't list it in the Start menu this way.

## Publishing a release

Releases are built by GitHub Actions on a Windows machine (`.github/workflows/release.yml`). To publish one:

1. Set the new `"version"` in `package.json` (for example `0.2.0`) and commit it.
2. On GitHub, open **Releases → Draft a new release**, create a matching tag (`v0.2.0`) and publish it.

The workflow then runs the tests, builds both `.exe` files and attaches them to the release, usually within about five minutes. If you leave the description empty, it fills in the standard notes from `.github/release-notes.md`. You can also run it by hand (Actions → Release → Run workflow): give it an existing release's tag to rebuild and re-attach that release's files, or leave the tag empty to just check that it builds.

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
