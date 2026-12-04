/*
 * The notch: hover to open with a liquid spring, hold to pick it up as a
 * wobbling blob, drag to any edge, drop text on it to save a note.
 * Exposed as window.SNNotch.
 *
 * Coordinates are work-area coordinates. The #stage element is the size of
 * the display's work area and is pinned to the window corner given by
 * SNMotion.anchorFor(edge), so the main process can switch the window
 * between the docked strip and the full work area without anything moving.
 */
window.SNNotch = (function () {
  'use strict';

  const M = window.SNMotion;
  const bridge = window.notesBridge;
  const Panel = () => window.SNPanel;

  const HOVER_MS = 120;
  const HOLD_MS = 220;
  const LIFT_MS = 320;
  const SETTLE_MS = 720;
  const PULSE_MS = 1100;
  const REOPEN_GUARD_MS = 400;
  const MOVE_TOLERANCE_SQ = 36;
  const HALF = M.BLOB / 2;
  const CATCH_DEPTH = 24;
  const CATCH_LENGTH = 140;

  const linearEasing = !!(window.CSS && CSS.supports && CSS.supports('transition-timing-function', 'linear(0, 1)'));
  /* Gentle spring for opening; the liquid one for picking up and dropping. */
  const springs = {
    open: linearEasing ? M.SPRING_OPEN : M.SPRING_OPEN_FALLBACK,
    liquid: linearEasing ? M.SPRING_LIQUID : M.SPRING_LIQUID_FALLBACK
  };

  const S = {
    W: 1280,
    H: 800,
    edge: 'right',
    pos: 400,
    open: false,
    hot: false,
    dropHot: false,
    drag: false,
    pressing: false,
    phase: 'follow',
    kind: 'snap',
    px: 0,
    py: 0,
    pulse: false,
    mode: 'docked'
  };
  const T = {};
  const el = {};
  let downAt = null;
  let last = null;
  let droppedAt = 0;
  let closedAt = 0;
  let interactive = null;
  let frame = 0;

  function $(id) { return document.getElementById(id); }

  function px(n) { return n + 'px'; }

  function place(node, x, y, w, h) {
    node.style.left = px(x);
    node.style.top = px(y);
    node.style.width = px(w);
    node.style.height = px(h);
  }

  function init(opts) {
    ['stage', 'notch', 'ear-a', 'ear-b', 'glow', 'ghost', 'ring-1', 'ring-2', 'ring-3', 'catch', 'pill', 'cap', 'plus', 'panel']
      .forEach((id) => { el[id] = $(id); });
    S.W = opts.W;
    S.H = opts.H;
    S.edge = M.isEdge(opts.edge) ? opts.edge : 'right';
    S.pos = clampFrac(opts.frac) * M.edgeLength(S.W, S.H, S.edge);
    bind();
    setInteractive(false);
    render();
  }

  function clampFrac(f) {
    return Number.isFinite(f) ? M.clamp(f, 0, 1) : 0.5;
  }

  /* ---------- Rendering ---------- */

  function look() {
    if (S.open) return 'open';
    if (S.dropHot) return 'drop';
    if (S.hot) return 'hot';
    return 'closed';
  }

  function requestRender() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      render();
    });
  }

  function render() {
    if (frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
    const edge = S.edge;
    const closedLook = !S.open && !S.drag;
    const docked = M.geomFor(S.W, S.H, edge, S.pos, look());
    const rest = M.geomFor(S.W, S.H, edge, S.pos, 'closed');
    const g = S.drag
      ? { x: S.px - HALF, y: S.py - HALF, w: M.BLOB, h: M.BLOB, e: 6, radius: '50%' }
      : docked;
    const kind = S.drag ? (S.phase === 'lift' ? 'drop' : 'drag') : S.kind;
    const t = M.transitions(kind, edge, springs);

    const a = M.anchorFor(edge);
    const stage = el.stage.style;
    stage.width = px(S.W);
    stage.height = px(S.H);
    stage.left = a.x === 'left' ? '0px' : 'auto';
    stage.right = a.x === 'right' ? '0px' : 'auto';
    stage.top = a.y === 'top' ? '0px' : 'auto';
    stage.bottom = a.y === 'bottom' ? '0px' : 'auto';

    document.body.classList.toggle('is-drag', S.drag);

    const n = el.notch;
    place(n, g.x, g.y, g.w, g.h);
    n.style.borderRadius = g.radius;
    n.style.transition = [t.x, t.y, t.w, t.h, 'border-radius .35s ease', 'box-shadow .3s ease'].join(', ');
    n.classList.toggle('is-open', S.open && !S.drag);
    n.classList.toggle('is-drag', S.drag);
    n.classList.toggle('is-drop-hot', S.dropHot && closedLook);

    const ears = M.earsFor(S.W, S.H, edge, S.drag ? rest : docked);
    const delay = !S.drag && S.kind === 'drop' ? '.4s' : '0s';
    [el['ear-a'], el['ear-b']].forEach((ear, i) => {
      const e = ears[i];
      place(ear, e.x, e.y, e.e, e.e);
      ear.style.background = M.earBackground(e.at, 'var(--shell)', 'var(--outline)');
      ear.style.opacity = S.drag ? '0' : '1';
      ear.style.transition = [t.x, t.y, 'width .3s ease', 'height .3s ease', 'opacity .2s ease ' + delay].join(', ');
    });

    const vert = M.isVertical(edge);
    const cap = el.cap.style;
    cap.width = px(vert ? 3 : 36);
    cap.height = px(vert ? 36 : 3);
    el.cap.classList.toggle('on', S.pulse && closedLook && !S.dropHot);
    el.plus.classList.toggle('on', S.dropHot && closedLook);

    const cx = rest.x + rest.w / 2;
    const cy = rest.y + rest.h / 2;
    if (vert) {
      const ex = edge === 'right' ? S.W : 0;
      place(el.glow, ex - 70, cy - 140, 140, 280);
      place(el.catch, edge === 'right' ? S.W - CATCH_DEPTH : 0, cy - CATCH_LENGTH / 2, CATCH_DEPTH, CATCH_LENGTH);
    } else {
      const ey = edge === 'top' ? 0 : S.H;
      place(el.glow, cx - 140, ey - 70, 280, 140);
      place(el.catch, cx - CATCH_LENGTH / 2, edge === 'top' ? 0 : S.H - CATCH_DEPTH, CATCH_LENGTH, CATCH_DEPTH);
    }
    el.glow.classList.toggle('on', S.pulse && !S.open);
    el.catch.classList.toggle('off', !closedLook);

    const pill = el.pill.style;
    if (edge === 'right') { pill.left = px(g.x - 124); pill.top = px(g.y + g.h / 2 - 15); }
    else if (edge === 'left') { pill.left = px(g.x + g.w + 12); pill.top = px(g.y + g.h / 2 - 15); }
    else if (edge === 'top') { pill.left = px(g.x + g.w / 2 - 56); pill.top = px(g.y + g.h + 12); }
    else { pill.left = px(g.x + g.w / 2 - 56); pill.top = px(g.y - 42); }
    el.pill.classList.toggle('on', S.dropHot && closedLook);

    if (S.drag) {
      const target = M.nearestEdge(S.W, S.H, S.px, S.py);
      const gh = M.geomFor(S.W, S.H, target.edge, target.pos, 'closed');
      place(el.ghost, gh.x, gh.y, gh.w, gh.h);
      el.ghost.style.borderRadius = gh.radius;
      ['ring-1', 'ring-2', 'ring-3'].forEach((id) => {
        el[id].style.left = px(S.px - HALF);
        el[id].style.top = px(S.py - HALF);
      });
    }
  }

  /* ---------- Window cooperation ---------- */

  function setInteractive(on) {
    if (on === interactive) return;
    interactive = on;
    bridge.setInteractive(on);
  }

  function setMode(mode) {
    S.mode = mode;
    bridge.setMode(mode, S.edge);
  }

  function hitTest(e) {
    if (S.drag || S.pressing) {
      setInteractive(true);
      return;
    }
    const target = e.target;
    setInteractive(!!(target && target.closest && target.closest('[data-hit]')));
  }

  function inZone(node) {
    return !!(node && node.closest && node.closest('[data-hit]'));
  }

  function point(e) {
    const r = el.stage.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function clampBlob(p) {
    return {
      x: M.clamp(p.x, HALF, S.W - HALF),
      y: M.clamp(p.y, HALF, S.H - HALF)
    };
  }

  /* ---------- Events ---------- */

  function bind() {
    [el.notch, el.catch].forEach((zone) => {
      zone.addEventListener('pointerenter', onEnter);
      zone.addEventListener('pointerleave', onLeave);
      zone.addEventListener('pointerdown', onDown);
      zone.addEventListener('dragenter', onDragEnter);
      zone.addEventListener('dragover', onDragOver);
      zone.addEventListener('dragleave', onDragLeave);
      zone.addEventListener('drop', onDrop);
    });
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onCancel);
    document.addEventListener('mousemove', hitTest, true);
    document.documentElement.addEventListener('mouseleave', () => {
      if (!S.drag && !S.pressing) setInteractive(false);
    });
    document.addEventListener('keydown', onKey);
    /* Never let a stray drop navigate the window away. */
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => e.preventDefault());
  }

  function onEnter() {
    if (S.drag || S.open) return;
    clearTimeout(T.hover);
    if (!S.hot) {
      S.hot = true;
      S.kind = 'open';
      render();
    }
    T.hover = setTimeout(() => {
      if (!S.drag && !S.pressing) open({ focus: true });
    }, HOVER_MS);
  }

  function onLeave(e) {
    if (inZone(e.relatedTarget)) return;
    clearTimeout(T.hover);
    if (S.drag || S.pressing) return;
    if (!S.open) {
      if (S.hot) {
        S.hot = false;
        S.kind = 'close';
        render();
      }
      return;
    }
    if (keepOpen()) return;
    close();
  }

  function onDown(e) {
    if (e.button !== 0) return;
    const grip = e.target.closest && e.target.closest('[data-grip]');
    if (S.open && !grip) return;
    e.preventDefault();
    clearTimeout(T.hover);
    S.pressing = true;
    setInteractive(true);
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch (err) { /* not capturable */ }
    downAt = point(e);
    last = downAt;
    clearTimeout(T.hold);
    T.hold = setTimeout(lift, HOLD_MS);
  }

  function lift() {
    clearTimeout(T.hold);
    T.hold = null;
    clearTimeout(T.settle);
    const fromPanel = S.open;
    if (fromPanel) Panel().onClose();
    const p = clampBlob(last || downAt);
    S.drag = true;
    S.open = false;
    S.hot = false;
    S.dropHot = false;
    S.phase = 'lift';
    S.px = p.x;
    S.py = p.y;
    setMode('full');
    bridge.dragging(true);
    render();
    /* Keep window focus while dragging: losing it could drop the mouse capture. */
    if (fromPanel) bridge.panelClosed({ blur: false });
    clearTimeout(T.phase);
    T.phase = setTimeout(() => {
      S.phase = 'follow';
      render();
    }, LIFT_MS);
  }

  function onMove(e) {
    if (!T.hold && !S.drag) return;
    if (S.drag && e.buttons === 0 && e.pointerType === 'mouse') {
      drop();
      return;
    }
    const p = point(e);
    last = p;
    if (T.hold) {
      const dx = p.x - downAt.x;
      const dy = p.y - downAt.y;
      if (dx * dx + dy * dy > MOVE_TOLERANCE_SQ) lift();
      return;
    }
    const c = clampBlob(p);
    S.px = c.x;
    S.py = c.y;
    requestRender();
  }

  function onUp() {
    S.pressing = false;
    if (T.hold) {
      clearTimeout(T.hold);
      T.hold = null;
      if (!S.open) open({ focus: true });
      return;
    }
    if (S.drag) drop();
  }

  function onCancel() {
    S.pressing = false;
    if (T.hold) {
      clearTimeout(T.hold);
      T.hold = null;
    }
    if (S.drag) drop();
  }

  function drop() {
    const target = M.nearestEdge(S.W, S.H, S.px, S.py);
    droppedAt = Date.now();
    clearTimeout(T.phase);
    S.pressing = false;
    S.drag = false;
    S.phase = 'follow';
    S.edge = target.edge;
    S.pos = target.pos;
    S.open = false;
    S.hot = false;
    S.kind = 'drop';
    render();
    bridge.dragging(false);
    bridge.dock(target.edge, target.pos / M.edgeLength(S.W, S.H, target.edge));
    setInteractive(false);
    clearTimeout(T.settle);
    T.settle = setTimeout(() => setMode('docked'), SETTLE_MS);
  }

  function onKey(e) {
    if (e.key !== 'Escape' || !S.open) return;
    if (Panel().handleEscape()) return;
    e.preventDefault();
    close();
  }

  /* ---------- Dropping text onto the notch ---------- */

  function hasText(e) {
    const types = e.dataTransfer ? Array.from(e.dataTransfer.types || []) : [];
    return types.indexOf('text/plain') >= 0 || types.indexOf('text/uri-list') >= 0;
  }

  function intoTextField(e) {
    return !!(e.target && e.target.closest && e.target.closest('textarea, input'));
  }

  function onDragEnter(e) {
    if (!hasText(e) || intoTextField(e)) return;
    e.preventDefault();
    if (S.drag || S.dropHot) return;
    S.dropHot = true;
    S.kind = 'open';
    setInteractive(true);
    render();
  }

  function onDragOver(e) {
    if (!hasText(e) || intoTextField(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  }

  function onDragLeave(e) {
    if (inZone(e.relatedTarget)) return;
    if (!S.dropHot) return;
    S.dropHot = false;
    S.kind = 'close';
    render();
  }

  function onDrop(e) {
    if (intoTextField(e)) return;
    e.preventDefault();
    e.stopPropagation();
    const dt = e.dataTransfer;
    const text = ((dt && (dt.getData('text/plain') || dt.getData('text/uri-list'))) || '').trim();
    S.dropHot = false;
    S.kind = 'open';
    render();
    if (text && Panel().addNote(text)) pulse();
  }

  /* ---------- Open / close ---------- */

  function keepOpen() {
    return Panel().isLocked() || Panel().isTyping();
  }

  /* Every way of opening puts the cursor in the writing box, ready to type. */
  function open(opts) {
    const o = opts || {};
    if (S.drag) return;
    clearTimeout(T.hover);
    clearTimeout(T.settle);
    if (o.focus) {
      setInteractive(true);
      bridge.focusWindow();
    }
    if (!S.open) {
      S.open = true;
      S.hot = false;
      S.dropHot = false;
      S.kind = 'open';
      render();
      Panel().onOpen(o);
      bridge.panelOpened();
    } else if (o.focus) {
      Panel().focusDraft();
    }
    if (o.focus) setInteractive(true);
  }

  function close() {
    if (!S.open) return;
    const wrote = Panel().onClose();
    S.open = false;
    S.hot = false;
    S.kind = 'close';
    closedAt = Date.now();
    render();
    if (wrote) pulse();
    bridge.panelClosed({ blur: true });
  }

  function toggle() {
    if (S.open) {
      close();
    } else if (Date.now() - closedAt > REOPEN_GUARD_MS) {
      open({ focus: true });
    }
  }

  function onBlur() {
    if (S.open && !Panel().isLocked()) close();
  }

  function pulse() {
    S.pulse = true;
    render();
    clearTimeout(T.pulse);
    T.pulse = setTimeout(() => {
      S.pulse = false;
      render();
    }, PULSE_MS);
  }

  /* ---------- Messages from the main process ---------- */

  function setWorkArea(msg) {
    if (!msg || !(msg.w > 0) || !(msg.h > 0)) return;
    S.W = msg.w;
    S.H = msg.h;
    if (M.isEdge(msg.edge)) S.edge = msg.edge;
    if (Number.isFinite(msg.frac)) S.pos = clampFrac(msg.frac) * M.edgeLength(S.W, S.H, S.edge);
    if (!S.drag) S.kind = 'snap';
    render();
  }

  function dockTo(edge) {
    if (!M.isEdge(edge) || S.drag) return;
    if (S.open) close();
    el.stage.classList.add('fading');
    clearTimeout(T.dock);
    T.dock = setTimeout(() => {
      S.edge = edge;
      S.pos = M.edgeLength(S.W, S.H, edge) / 2;
      S.hot = false;
      S.dropHot = false;
      S.kind = 'snap';
      render();
      setMode('docked');
      bridge.dock(edge, 0.5);
      requestAnimationFrame(() => el.stage.classList.remove('fading'));
    }, 160);
  }

  function state() {
    return {
      edge: S.edge,
      pos: S.pos,
      open: S.open,
      drag: S.drag,
      dropHot: S.dropHot,
      pulse: S.pulse,
      mode: S.mode,
      droppedAt
    };
  }

  return { init, open, close, toggle, onBlur, setWorkArea, dockTo, state };
})();
