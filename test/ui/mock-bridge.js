/* Stands in for the Electron preload bridge so the page can run in a browser. */
(function () {
  const MIN = 60 * 1000;
  const HOUR = 60 * MIN;
  const now = Date.now();
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const sinceMidnight = now - today.getTime();
  /* Ages that land in Today even early in the morning. */
  const todayAge = (ms) => Math.min(ms, Math.max(sinceMidnight - MIN, 0));
  const yesterday = (h) => today.getTime() - (24 - h) * HOUR;

  function note(id, text, ts, pinned) {
    return { id, text, createdAt: ts, updatedAt: ts, pinned: !!pinned };
  }

  const notes = [
    note('n0', 'Q1 goal: ship the notch app before February', now - 4 * 24 * HOUR, true),
    note('n1', 'Notch should pulse green when a note is saved', now - todayAge(2 * MIN)),
    note('n2', 'Call Sam about Saturday’s hike — bring the spare headlamp', now - todayAge(48 * MIN)),
    note('n3', 'Gift idea: framed print of the lake photo from June', now - todayAge(3 * HOUR)),
    note('n4', 'Groceries: oat milk, limes, basil, coffee filters', yesterday(21)),
    note('n5', 'Podcast idea — 10-minute episodes, one tool per week', yesterday(13.5)),
    note('n6', 'Notch bounce: overshoot ~12%, settle by 600 ms', now - 4 * 24 * HOUR),
    note('n7', 'Try 25-minute deep-work blocks with 5 off', now - 5 * 24 * HOUR),
    note('n8', 'Remember which edge the notch was docked on', now - 6 * 24 * HOUR)
  ];

  const sn = {
    saved: null,
    saves: 0,
    interactive: [],
    modes: [],
    docks: [],
    dragging: [],
    copied: [],
    opened: 0,
    closed: [],
    flushed: 0,
    emit: null
  };
  window.__sn = sn;

  window.notesBridge = {
    init: async () => ({
      notes,
      settings: { edge: 'right', pos: 0.45, finish: 'black' },
      workArea: { w: window.innerWidth, h: window.innerHeight },
      hotkey: 'Alt+Shift+N',
      platform: 'browser'
    }),
    saveNotes: async (list) => {
      sn.saved = JSON.parse(JSON.stringify(list));
      sn.saves++;
      return { ok: true, count: list.length };
    },
    setInteractive: (on) => sn.interactive.push(on),
    setMode: (mode, edge) => sn.modes.push([mode, edge]),
    dock: (edge, frac) => sn.docks.push([edge, frac]),
    dragging: (on) => sn.dragging.push(on),
    copyText: (text) => sn.copied.push(text),
    panelOpened: () => { sn.opened++; },
    panelClosed: (opts) => sn.closed.push(opts),
    flushed: () => { sn.flushed++; },
    onEvent: (cb) => { sn.emit = cb; }
  };
})();
