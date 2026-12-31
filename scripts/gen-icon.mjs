import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

// Renders assets/icon.svg into assets/icon.png (512x512) and assets/icon.ico (16..256), with no
// npm dependencies: each size is drawn by a headless Edge/Chrome (Windows ships Edge), and the
// ICO holds the PNGs as they are (Windows Vista and later read PNG icon entries).

const SVG = path.resolve('assets', 'icon.svg');
const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];
const PNG_SIZE = 512;

function findBrowser() {
  const env = process.env;
  const candidates = [
    env.VICE_ICON_BROWSER,
    path.join(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  const found = candidates.find((p) => p && fs.existsSync(p));
  if (!found) throw new Error('No Edge or Chrome found (set VICE_ICON_BROWSER to a Chromium browser).');
  return found;
}

function render(browser, svg, size, dir) {
  const html = path.join(dir, `icon-${size}.html`);
  const out = path.join(dir, `icon-${size}.png`);
  const sized = svg.replace('<svg ', `<svg width="${size}" height="${size}" style="display:block" `);
  fs.writeFileSync(html, `<!DOCTYPE html><html><body style="margin:0;background:transparent">${sized}</body></html>`);
  execFileSync(
    browser,
    [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--force-device-scale-factor=1',
      '--default-background-color=00000000',
      `--window-size=${size},${size}`,
      `--screenshot=${out}`,
      pathToFileURL(html).href,
    ],
    { stdio: 'ignore', timeout: 60000 }
  );
  const png = fs.readFileSync(out);
  if (png.readUInt32BE(16) !== size || png.readUInt32BE(20) !== size) {
    throw new Error(`Rendered ${size}px icon has the wrong size`);
  }
  return png;
}

function buildIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // icon
  header.writeUInt16LE(images.length, 4);
  let offset = 6 + 16 * images.length;
  const entries = images.map(({ size, png }) => {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0);
    e.writeUInt8(size >= 256 ? 0 : size, 1);
    e.writeUInt8(0, 2); // palette
    e.writeUInt8(0, 3);
    e.writeUInt16LE(1, 4); // planes
    e.writeUInt16LE(32, 6); // bits per pixel
    e.writeUInt32LE(png.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += png.length;
    return e;
  });
  return Buffer.concat([header, ...entries, ...images.map((i) => i.png)]);
}

const svg = fs.readFileSync(SVG, 'utf8');
const browser = findBrowser();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vice-icon-'));
try {
  const images = ICO_SIZES.map((size) => ({ size, png: render(browser, svg, size, dir) }));
  const big = render(browser, svg, PNG_SIZE, dir);
  fs.writeFileSync(path.resolve('assets', 'icon.png'), big);
  fs.writeFileSync(path.resolve('assets', 'icon.ico'), buildIco(images));
  console.log(`Generated assets/icon.png (${PNG_SIZE}px) and assets/icon.ico (${ICO_SIZES.join(', ')})`);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
