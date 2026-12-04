/*
 * Notch geometry and motion, shared by the renderer (window.SNMotion) and
 * the main process. All renderer coordinates are relative to the display's
 * work area: x from its left edge, y from its top edge.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SNMotion = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* Liquid spring for picking up and dropping the notch: about 13% overshoot. */
  const SPRING_LIQUID = 'linear(0, 0.026 2%, 0.096 5%, 0.194 8%, 0.311 10%, 0.435 12%, 0.559 15%, 0.676 18%, 0.782 20%, 0.875 22%, 0.953 25%, 1.014 28%, 1.061 30%, 1.094 32%, 1.115 35%, 1.125 38%, 1.126 40%, 1.121 42%, 1.111 45%, 1.097 48%, 1.082 50%, 1.066 52%, 1.051 55%, 1.036 57%, 1.023 60%, 1.012 62%, 1.003 65%, 0.996 68%, 0.991 70%, 0.987 72%, 0.985 75%, 0.984 78%, 0.984 80%, 0.985 82%, 0.987 85%, 0.988 88%, 0.990 90%, 0.992 92%, 0.994 95%, 0.996 98%, 1)';
  /* Opening the panel: as quick as the liquid spring (80% open at 120 ms,
     peak at 236 ms) but only about 5% overshoot; done in 0.48 s. */
  const SPRING_OPEN = 'linear(0, 0.022 2%, 0.081 5%, 0.162 8%, 0.258 10%, 0.359 12%, 0.461 15%, 0.558 18%, 0.648 20%, 0.729 22%, 0.800 25%, 0.860 28%, 0.910 30%, 0.951 32%, 0.982 35%, 1.006 38%, 1.024 40%, 1.035 42%, 1.042 45%, 1.045 48%, 1.046 50%, 1.044 52%, 1.041 55%, 1.037 57%, 1.033 60%, 1.028 62%, 1.023 65%, 1.019 68%, 1.015 70%, 1.011 72%, 1.008 75%, 1.006 78%, 1.004 80%, 1.002 82%, 1.000 85%, 0.999 88%, 0.999 90%, 0.998 92%, 0.998 95%, 0.998 98%, 1)';
  /* Switching between the writing box and the notes list: about 1.5%. */
  const SPRING_SECTION = 'linear(0, 0.024 2%, 0.085 5%, 0.169 8%, 0.265 10%, 0.364 12%, 0.461 15%, 0.552 18%, 0.635 20%, 0.709 22%, 0.773 25%, 0.827 28%, 0.873 30%, 0.910 32%, 0.939 35%, 0.962 38%, 0.980 40%, 0.993 42%, 1.002 45%, 1.008 48%, 1.012 50%, 1.014 52%, 1.015 55%, 1.015 57%, 1.014 60%, 1.013 62%, 1.012 65%, 1.010 68%, 1.009 70%, 1.007 72%, 1.006 75%, 1.005 78%, 1.004 80%, 1.003 82%, 1.002 85%, 1.002 88%, 1.001 90%, 1.001 92%, 1.000 95%, 1.000 98%, 1)';
  const SPRING_LIQUID_FALLBACK = 'cubic-bezier(.34, 1.56, .64, 1)';
  const SPRING_OPEN_FALLBACK = 'cubic-bezier(.3, 1.25, .5, 1)';
  const EASE_CLOSE = 'cubic-bezier(.4, 0, .2, 1)';
  const OPEN_S = 0.48;
  const DROP_S = 0.62;
  const CLOSE_S = 0.28;
  const LAG_S = 0.04;
  const BLOB = 76;
  const MARGIN = 10;
  const EDGES = ['left', 'right', 'top', 'bottom'];

  /* Sizes per look: [depth from the edge, length along it, corner radius, ear size]. */
  const LOOKS = {
    closed: [12, 96, 5, 6],
    hot: [14, 100, 6, 6],
    drop: [26, 120, 13, 8]
  };
  const PANEL = { w: 340, h: 540, r: 30, e: 10 };

  /* Docked window depth: room for the open panel plus its overshoot. */
  const DOCK_DEPTH = { vertical: 400, horizontal: 640 };

  function isEdge(edge) {
    return EDGES.indexOf(edge) >= 0;
  }

  function isVertical(edge) {
    return edge === 'left' || edge === 'right';
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function edgeLength(W, H, edge) {
    return isVertical(edge) ? H : W;
  }

  function sizeFor(look, edge) {
    if (look === 'open') return { w: PANEL.w, h: PANEL.h, r: PANEL.r, e: PANEL.e };
    const t = LOOKS[look] || LOOKS.closed;
    return isVertical(edge) ? { w: t[0], h: t[1], r: t[2], e: t[3] } : { w: t[1], h: t[0], r: t[2], e: t[3] };
  }

  function radiusFor(edge, r) {
    switch (edge) {
      case 'right': return r + 'px 0 0 ' + r + 'px';
      case 'left': return '0 ' + r + 'px ' + r + 'px 0';
      case 'top': return '0 0 ' + r + 'px ' + r + 'px';
      default: return r + 'px ' + r + 'px 0 0';
    }
  }

  /* The notch (or open panel) box, flush to its edge and kept on screen. */
  function geomFor(W, H, edge, pos, look) {
    const z = sizeFor(look, edge);
    let x;
    let y;
    if (isVertical(edge)) {
      x = edge === 'right' ? W - z.w : 0;
      y = clamp(pos - z.h / 2, MARGIN, Math.max(MARGIN, H - z.h - MARGIN));
    } else {
      y = edge === 'top' ? 0 : H - z.h;
      x = clamp(pos - z.w / 2, MARGIN, Math.max(MARGIN, W - z.w - MARGIN));
    }
    return { x, y, w: z.w, h: z.h, e: z.e, radius: radiusFor(edge, z.r) };
  }

  /* The two concave "ears" that blend the notch into the screen edge. */
  function earsFor(W, H, edge, g) {
    const e = g.e;
    if (edge === 'right') return [{ x: W - e, y: g.y - e, e, at: '0 0' }, { x: W - e, y: g.y + g.h, e, at: '0 100%' }];
    if (edge === 'left') return [{ x: 0, y: g.y - e, e, at: '100% 0' }, { x: 0, y: g.y + g.h, e, at: '100% 100%' }];
    if (edge === 'top') return [{ x: g.x - e, y: 0, e, at: '0 100%' }, { x: g.x + g.w, y: 0, e, at: '100% 100%' }];
    return [{ x: g.x - e, y: H - e, e, at: '0 0' }, { x: g.x + g.w, y: H - e, e, at: '100% 0' }];
  }

  /*
   * Fill for an ear: transparent inside the curve, the shell colour outside
   * it. With an outline colour, a 1 px ring runs along the curve so the
   * notch's outline continues smoothly into the screen edge.
   */
  function earBackground(at, color, outline) {
    const head = 'radial-gradient(circle farthest-side at ' + at + ', ';
    if (!outline) return head + 'transparent calc(100% - 0.6px), ' + color + ' 100%)';
    return head + 'transparent calc(100% - 1.6px), ' + outline + ' calc(100% - 1px), ' +
      outline + ' calc(100% - 0.5px), ' + color + ' 100%)';
  }

  function nearestEdge(W, H, x, y) {
    const options = [['left', x], ['right', W - x], ['top', y], ['bottom', H - y]];
    options.sort((a, b) => a[1] - b[1]);
    const edge = options[0][0];
    return { edge, pos: isVertical(edge) ? y : x };
  }

  /*
   * Transition timings. "open" uses the gentle opening spring and "drop" the
   * liquid one; either way the length along the edge trails the depth by
   * 40 ms so it stretches like liquid. `springs` is { open, liquid }.
   */
  function transitions(kind, edge, springs) {
    const sp = typeof springs === 'string' ? { open: springs, liquid: springs } : (springs || {});
    if (kind === 'snap') return { x: 'left 0s', y: 'top 0s', w: 'width 0s', h: 'height 0s' };
    if (kind === 'drag') {
      return { x: 'left .09s ease-out', y: 'top .09s ease-out', w: 'width .45s ' + sp.liquid, h: 'height .45s ' + sp.liquid };
    }
    if (kind === 'close') {
      const c = CLOSE_S + 's ' + EASE_CLOSE;
      return { x: 'left ' + c, y: 'top ' + c, w: 'width ' + c, h: 'height ' + c };
    }
    const spring = kind === 'drop' ? sp.liquid : sp.open;
    const dur = kind === 'drop' ? DROP_S : OPEN_S;
    const lead = dur + 's ' + spring;
    const lag = dur + 's ' + spring + ' ' + LAG_S + 's';
    const xs = isVertical(edge) ? lead : lag;
    const ys = isVertical(edge) ? lag : lead;
    return { x: 'left ' + xs, y: 'top ' + ys, w: 'width ' + xs, h: 'height ' + ys };
  }

  /*
   * Which window corner the renderer's stage is pinned to. The docked window
   * and the full work-area window share this corner, so switching between
   * them never shifts anything on screen.
   */
  function anchorFor(edge) {
    return { x: edge === 'right' ? 'right' : 'left', y: edge === 'bottom' ? 'bottom' : 'top' };
  }

  function depthFor(edge) {
    return isVertical(edge) ? DOCK_DEPTH.vertical : DOCK_DEPTH.horizontal;
  }

  /* Screen bounds of the docked window: a strip along the whole edge. */
  function dockedBounds(wa, edge) {
    const depth = Math.min(depthFor(edge), isVertical(edge) ? wa.width : wa.height);
    switch (edge) {
      case 'left': return { x: wa.x, y: wa.y, width: depth, height: wa.height };
      case 'top': return { x: wa.x, y: wa.y, width: wa.width, height: depth };
      case 'bottom': return { x: wa.x, y: wa.y + wa.height - depth, width: wa.width, height: depth };
      default: return { x: wa.x + wa.width - depth, y: wa.y, width: depth, height: wa.height };
    }
  }

  return {
    SPRING_LIQUID,
    SPRING_OPEN,
    SPRING_SECTION,
    SPRING_LIQUID_FALLBACK,
    SPRING_OPEN_FALLBACK,
    BLOB,
    MARGIN,
    EDGES,
    PANEL,
    isEdge,
    isVertical,
    clamp,
    edgeLength,
    sizeFor,
    geomFor,
    earsFor,
    earBackground,
    nearestEdge,
    transitions,
    anchorFor,
    depthFor,
    dockedBounds
  };
});
