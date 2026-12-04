const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../../src/shared/motion');

const W = 1920;
const H = 1032;

test('closed notch is 12 px deep, 96 px long and flush to each edge', () => {
  const right = M.geomFor(W, H, 'right', 500, 'closed');
  assert.deepEqual([right.x, right.w, right.h], [W - 12, 12, 96]);
  assert.equal(right.y, 500 - 48);
  const left = M.geomFor(W, H, 'left', 500, 'closed');
  assert.equal(left.x, 0);
  const top = M.geomFor(W, H, 'top', 900, 'closed');
  assert.deepEqual([top.y, top.w, top.h], [0, 96, 12]);
  const bottom = M.geomFor(W, H, 'bottom', 900, 'closed');
  assert.equal(bottom.y + bottom.h, H);
});

test('open panel stays on screen near a corner', () => {
  const g = M.geomFor(W, H, 'right', 5, 'open');
  assert.equal(g.w, 340);
  assert.equal(g.h, 540);
  assert.ok(g.y >= M.MARGIN);
  const low = M.geomFor(W, H, 'right', H, 'open');
  assert.ok(low.y + low.h <= H - M.MARGIN);
});

test('ears sit at both ends of the notch, on the screen edge', () => {
  const g = M.geomFor(W, H, 'right', 500, 'closed');
  const [a, b] = M.earsFor(W, H, 'right', g);
  assert.deepEqual([a.x, a.y, a.e], [W - 6, g.y - 6, 6]);
  assert.deepEqual([b.x, b.y], [W - 6, g.y + g.h]);
  const gt = M.geomFor(W, H, 'top', 900, 'closed');
  const [c, d] = M.earsFor(W, H, 'top', gt);
  assert.deepEqual([c.x, c.y, d.x, d.y], [gt.x - 6, 0, gt.x + gt.w, 0]);
});

test('nearest edge after a drop', () => {
  assert.deepEqual(M.nearestEdge(W, H, 1800, 400), { edge: 'right', pos: 400 });
  assert.deepEqual(M.nearestEdge(W, H, 30, 600), { edge: 'left', pos: 600 });
  assert.deepEqual(M.nearestEdge(W, H, 960, 20), { edge: 'top', pos: 960 });
  assert.deepEqual(M.nearestEdge(W, H, 960, 1000), { edge: 'bottom', pos: 960 });
});

test('docked window is a strip along the edge; stage anchor matches it', () => {
  const wa = { x: 0, y: 0, width: W, height: H };
  assert.deepEqual(M.dockedBounds(wa, 'right'), { x: W - 400, y: 0, width: 400, height: H });
  assert.deepEqual(M.dockedBounds(wa, 'left'), { x: 0, y: 0, width: 400, height: H });
  assert.deepEqual(M.dockedBounds(wa, 'top'), { x: 0, y: 0, width: W, height: 640 });
  assert.deepEqual(M.dockedBounds(wa, 'bottom'), { x: 0, y: H - 640, width: W, height: 640 });
  /* Second monitor to the right, with a top taskbar. */
  const wa2 = { x: 1920, y: 40, width: 1280, height: 984 };
  assert.deepEqual(M.dockedBounds(wa2, 'right'), { x: 1920 + 1280 - 400, y: 40, width: 400, height: 984 });
  /* Corner shared by the docked strip and the full work area. */
  assert.deepEqual(M.anchorFor('right'), { x: 'right', y: 'top' });
  assert.deepEqual(M.anchorFor('bottom'), { x: 'left', y: 'bottom' });
});

test('the open panel plus overshoot fits inside the docked strip', () => {
  const overshoot = 1.13;
  assert.ok(M.PANEL.w * overshoot + M.PANEL.e < M.depthFor('right'));
  assert.ok(M.PANEL.h * overshoot + M.PANEL.e < M.depthFor('top'));
});

test('transitions: gentle spring to open, liquid spring to drop, ease to close', () => {
  const springs = { open: M.SPRING_OPEN, liquid: M.SPRING_LIQUID };
  const open = M.transitions('open', 'right', springs);
  assert.equal(open.w, 'width 0.48s ' + M.SPRING_OPEN);
  assert.equal(open.h, 'height 0.48s ' + M.SPRING_OPEN + ' 0.04s');
  const drop = M.transitions('drop', 'top', springs);
  assert.equal(drop.h, 'height 0.62s ' + M.SPRING_LIQUID);
  assert.equal(drop.w, 'width 0.62s ' + M.SPRING_LIQUID + ' 0.04s');
  assert.match(M.transitions('close', 'right', springs).w, /cubic-bezier\(\.4, 0, \.2, 1\)/);
  assert.equal(M.transitions('snap', 'right', springs).w, 'width 0s');
});

/* Peak of a linear() easing, read from its stops. */
function peak(easing) {
  return Math.max(...easing.slice(7, -1).split(', ').map((stop) => parseFloat(stop)));
}

/* Value of a linear() easing at a given fraction of its duration. */
function at(easing, frac) {
  const stops = easing.slice(7, -1).split(', ').map((stop, i, all) => {
    const [v, p] = stop.split(' ');
    return { v: parseFloat(v), p: p ? parseFloat(p) / 100 : i / (all.length - 1) };
  });
  const j = stops.findIndex((s) => s.p >= frac);
  if (j <= 0) return stops[0].v;
  const a = stops[j - 1];
  const b = stops[j];
  return a.v + (b.v - a.v) * (frac - a.p) / (b.p - a.p);
}

test('opening is as quick as before: about 80% open 120 ms in', () => {
  const t = M.transitions('open', 'right', { open: M.SPRING_OPEN, liquid: M.SPRING_LIQUID });
  const seconds = parseFloat(t.w.split(' ')[1]);
  assert.ok(Math.abs(at(M.SPRING_OPEN, 0.12 / seconds) - 0.8) < 0.02);
});

test('springs: opening overshoots about 5%, sections about 1.5%, the blob about 13%', () => {
  assert.ok(Math.abs(peak(M.SPRING_OPEN) - 1.046) < 0.002);
  assert.ok(Math.abs(peak(M.SPRING_SECTION) - 1.015) < 0.002);
  assert.ok(Math.abs(peak(M.SPRING_LIQUID) - 1.126) < 0.002);
  for (const easing of [M.SPRING_OPEN, M.SPRING_SECTION, M.SPRING_LIQUID]) {
    assert.match(easing, /^linear\(0, .*, 1\)$/);
  }
});

test('ears can carry a 1 px outline ring along their curve', () => {
  const plain = M.earBackground('0 0', '#000');
  assert.equal(plain, 'radial-gradient(circle farthest-side at 0 0, transparent calc(100% - 0.6px), #000 100%)');
  const ringed = M.earBackground('0 100%', '#000', '#444');
  assert.match(ringed, /transparent calc\(100% - 1\.6px\), #444 calc\(100% - 1px\), #444 calc\(100% - 0\.5px\), #000 100%\)$/);
});
