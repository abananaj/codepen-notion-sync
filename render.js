import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import * as sass from 'sass';

const CODEPEN_API = 'https://api.codepen.io/v2';

let browser = null;

// One Chromium for the whole run; starting it per pen would be slow.
async function getBrowser() {
  browser ??= await chromium.launch();
  return browser;
}

export async function closeBrowser() {
  await browser?.close();
  browser = null;
}

async function fetchPenFiles(penId) {
  const res = await fetch(`${CODEPEN_API}/pens/${penId}/files`, {
    headers: { Authorization: `Bearer ${process.env.CODEPEN_API_KEY}` },
  });
  if (!res.ok) throw new Error(`CodePen ${res.status}: ${await res.text()}`);
  return res.json();
}

// Writes the pen to a temp folder. Sass is compiled to CSS and index.html is
// pointed at the .css file. Returns the folder and any files left uncompiled.
async function writePenToDisk(files) {
  const dir = await mkdtemp(join(tmpdir(), 'codepen-'));
  const unsupported = [];
  const renames = [];
  let html = null;

  for (const file of files) {
    let path = file.path;
    let content = file.content ?? '';

    if (path === '/index.html') {
      html = content;
      continue;
    }
    if (/\.s[ac]ss$/.test(path)) {
      const syntax = path.endsWith('.sass') ? 'indented' : 'scss';
      content = sass.compileString(content, { syntax }).css;
      const cssPath = path.replace(/\.s[ac]ss$/, '.css');
      renames.push([path, cssPath]);
      path = cssPath;
    } else if (!/\.(css|js)$/.test(path)) {
      unsupported.push(path);
    }
    // Refuse any path that would land outside the temp folder (e.g. "/../x").
    const target = resolve(dir, '.' + path);
    if (!target.startsWith(dir + sep)) {
      unsupported.push(path);
      continue;
    }
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  }

  if (html === null) throw new Error('pen has no /index.html');
  for (const [from, to] of renames) html = html.replaceAll(`.${from}`, `.${to}`);
  await writeFile(join(dir, 'index.html'), html);

  return { dir, unsupported };
}

// Renders a Classic pen on this PC and returns a 1280×720 JPEG.
export async function renderScreenshot(penId) {
  const files = await fetchPenFiles(penId);
  const { dir, unsupported } = await writePenToDisk(files);
  const page = await (await getBrowser()).newPage({ viewport: { width: 1280, height: 720 } });
  try {
    await page.goto(pathToFileURL(join(dir, 'index.html')).href, { waitUntil: 'load', timeout: 20000 });
    await page.waitForTimeout(1500); // let fonts and entrance animations settle
    const image = await page.screenshot({ type: 'jpeg', quality: 80 });
    return { image, unsupported };
  } finally {
    await page.close();
    await rm(dir, { recursive: true, force: true });
  }
}