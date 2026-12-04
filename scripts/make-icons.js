/*
 * Renders the app and tray icons from SVG into PNGs and a multi-size .ico.
 * Needs Playwright with Chromium (npx playwright install chromium).
 *   node scripts/make-icons.js
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const OUT = path.join(__dirname, '..', 'assets');

const APP_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
  <rect x="12" y="12" width="232" height="232" rx="58" fill="#000000"/>
  <rect x="13" y="13" width="230" height="230" rx="57" fill="none" stroke="#3a3a3c" stroke-width="2"/>
  <rect x="66" y="58" width="108" height="140" rx="26" fill="none" stroke="#ffffff" stroke-width="14"/>
  <path d="M94 104h52M94 136h32" stroke="#ffffff" stroke-width="14" stroke-linecap="round"/>
  <rect x="164" y="94" width="30" height="68" rx="15" fill="#ffffff"/>
</svg>`;

function traySvg(color) {
  return `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">
  <rect x="1.75" y="1.75" width="10.5" height="12.5" rx="3" fill="none" stroke="${color}" stroke-width="1.5"/>
  <path d="M4.5 6.25h4M4.5 9.25h2.5" stroke="${color}" stroke-width="1.5" stroke-linecap="round"/>
  <rect x="10.75" y="4.75" width="3.5" height="6.5" rx="1.75" fill="${color}"/>
</svg>`;
}

async function render(page, svg, size) {
  await page.setViewportSize({ width: size, height: size });
  const src = 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
  await page.setContent(
    `<html><body style="margin:0;background:transparent"><img src="${src}" width="${size}" height="${size}" style="display:block"></body></html>`
  );
  await page.waitForFunction(() => document.images[0].complete);
  return page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
}

/* ICO container holding PNG-compressed images (supported since Windows Vista). */
function buildIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const entries = [];
  let offset = 6 + 16 * images.length;
  for (const { size, png } of images) {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0);
    e.writeUInt8(size >= 256 ? 0 : size, 1);
    e.writeUInt8(0, 2);
    e.writeUInt8(0, 3);
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(png.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += png.length;
    entries.push(e);
  }
  return Buffer.concat([header].concat(entries, images.map((i) => i.png)));
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  try {
    fs.writeFileSync(path.join(OUT, 'icon.svg'), APP_SVG.trim() + '\n');
    const icoSizes = [16, 24, 32, 48, 64, 128, 256];
    const icoImages = [];
    for (const size of icoSizes) icoImages.push({ size, png: await render(page, APP_SVG, size) });
    fs.writeFileSync(path.join(OUT, 'icon.ico'), buildIco(icoImages));
    fs.writeFileSync(path.join(OUT, 'icon.png'), await render(page, APP_SVG, 512));

    const scales = [[1, ''], [1.25, '@1.25x'], [1.5, '@1.5x'], [2, '@2x']];
    for (const [name, color] of [['tray-light', '#ffffff'], ['tray-dark', '#1a1a1a']]) {
      for (const [scale, suffix] of scales) {
        const png = await render(page, traySvg(color), Math.round(16 * scale));
        fs.writeFileSync(path.join(OUT, name + suffix + '.png'), png);
      }
    }
  } finally {
    await browser.close();
  }
  console.log('Icons written to ' + OUT);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
