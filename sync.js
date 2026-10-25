import { renderScreenshot, closeBrowser } from './render.js';
const CODEPEN_API = 'https://api.codepen.io/v2';
const NOTION_API = 'https://api.notion.com/v1';
const NOTION_VERSION = '2025-09-03';

const { CODEPEN_API_KEY, NOTION_TOKEN, NOTION_DATA_SOURCE_ID } = process.env;
const DRY_RUN = process.argv.includes('--dry-run');
const limitArg = process.argv.find((arg) => arg.startsWith('--limit='));
const LIMIT = limitArg ? Number(limitArg.split('=')[1]) : Infinity;

if (!CODEPEN_API_KEY || !NOTION_TOKEN || !NOTION_DATA_SOURCE_ID) {
  console.error('Missing CODEPEN_API_KEY, NOTION_TOKEN or NOTION_DATA_SOURCE_ID in .env');
  process.exit(1);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// All of your pens, following CodePen's Link: rel="next" pagination.
async function fetchAllPens() {
  const pens = [];
  let url = `${CODEPEN_API}/pens?per_page=100`;
  while (url) {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${CODEPEN_API_KEY}` },
    });
    if (!res.ok) throw new Error(`CodePen ${res.status}: ${await res.text()}`);
    pens.push(...(await res.json()));
    const next = (res.headers.get('link') || '').match(/<([^>]+)>;\s*rel="next"/);
    url = next ? next[1] : null;
  }
  return pens;
}

async function notion(method, path, body) {
  const res = await fetch(`${NOTION_API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${NOTION_TOKEN}`,
      'Notion-Version': NOTION_VERSION,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`Notion ${res.status}: ${await res.text()}`);
  return res.json();
}

// Two steps: create an upload slot, then send the bytes to it. Returns its ID.
async function uploadToNotion(image, filename) {
  const upload = await notion('POST', '/file_uploads', { filename, content_type: 'image/jpeg' });
  const form = new FormData();
  form.append('file', new Blob([image], { type: 'image/jpeg' }), filename);
  const res = await fetch(`${NOTION_API}/file_uploads/${upload.id}/send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${NOTION_TOKEN}`, 'Notion-Version': NOTION_VERSION },
    body: form,
  });
  if (!res.ok) throw new Error(`Notion upload ${res.status}: ${await res.text()}`);
  return upload.id;
}

// Existing rows, looked up by CodePen ID (preferred) or by URL (fallback).
async function fetchExistingRows() {
  const byPenId = new Map();
  const byUrl = new Map();
  let cursor;
  do {
    const data = await notion('POST', `/data_sources/${NOTION_DATA_SOURCE_ID}/query`, {
      page_size: 100,
      ...(cursor && { start_cursor: cursor }),
    });
    for (const page of data.results) {
      const url = page.properties.URL?.url;
      const name = (page.properties.Name?.title ?? []).map((t) => t.plain_text).join('');
      const created = (page.properties.Created?.date?.start) || null;
      const updated = (page.properties.Updated?.date?.start) || null;
      const description = (page.properties.Description?.rich_text ?? [])
        .map((t) => t.plain_text)
        .join('');
      // const tags = (page.properties.Tags?.multi_select ?? []).map((option) => option.name);
      const screenshot = page.properties.Screenshot?.files?.[0]?.external?.url ?? null;
      const hasUpload = page.properties.Screenshot?.files?.[0]?.type === 'file';
      const penId = (page.properties.ID?.rich_text ?? []).map((t) => t.plain_text).join('');
      const row = { id: page.id, penId, url, name, description, /*tags,*/ created, updated, screenshot, hasUpload };
      if (penId) byPenId.set(penId, row);
      if (url) byUrl.set(url, row);
    }
    cursor = data.has_more ? data.next_cursor : undefined;
  } while (cursor);
  return { byPenId, byUrl };
}
// V2 screenshots load anywhere. Classic ones (shots.codepen.io) sit behind a
// Cloudflare browser check that Notion can't pass, so never link those.
function screenshotUrl(pen) {
  if (pen.editor !== 'V2') return null;
  return pen.screenshot_urls?.large ?? null;
}

function toProperties(pen) {
  return {
    Name: { title: [{ text: { content: pen.title || 'Untitled' } }] },
    ID: { rich_text: [{ text: { content: pen.id } }] },
    URL: { url: pen.urls.editor },
    Created: { date: { start: pen.created_at } },
    Updated: { date: { start: pen.updated_at } },
    Description: {
      rich_text: pen.description ? [{ text: { content: pen.description.slice(0, 2000) } }] : [],
    },
    // Tags: { multi_select: (pen.tags || []).map((name) => ({ name })) },
  };
}
// Notion reformats dates (and may drop seconds), so compare to the minute.
function sameMinute(a, b) {
  if (!a || !b) return false;
  return Math.floor(Date.parse(a) / 60000) === Math.floor(Date.parse(b) / 60000);
}

// Uploaded image wins; otherwise link V2's own screenshot; otherwise empty.
function screenshotProperty(pen, uploadId) {
  if (uploadId) {
    return { files: [{ type: 'file_upload', file_upload: { id: uploadId }, name: `${pen.id}.jpg` }] };
  }
  const url = screenshotUrl(pen);
  return { files: url ? [{ type: 'external', name: 'screenshot.jpg', external: { url } }] : [] };
}

// Classic pens need a local render when they have no uploaded image yet,
// or when the pen changed since the last one.
function needsRender(row, pen) {
  if (pen.editor === 'V2') return false;
  return !row?.hasUpload || !sameMinute(row.updated, pen.updated_at);
}

// True when any synced field in Notion differs from CodePen.
function hasChanged(row, pen) {
  const title = pen.title || 'Untitled';
  const description = (pen.description || '').slice(0, 2000);
  // const tags = [...(pen.tags || [])].sort().join(',');
  return (
    row.penId !== pen.id ||
    row.url !== pen.urls.editor ||
    row.name !== title ||    row.description !== description ||
    // [...row.tags].sort().join(',') !== tags ||
    !sameMinute(row.created, pen.created_at) ||
    !sameMinute(row.updated, pen.updated_at) ||
    row.screenshot !== screenshotUrl(pen)
  );
}
async function main() {
  const pens = await fetchAllPens();
  const { byPenId, byUrl } = await fetchExistingRows();
  console.log(`CodePen: ${pens.length} pens · Notion: ${byUrl.size} rows`);

  let created = 0;
  let updated = 0;
  let unchanged = 0;
  let failed = 0;

  try {
    for (const pen of pens.slice(0, LIMIT)) {
      const title = pen.title || 'Untitled';
      const row = byPenId.get(pen.id) ?? byUrl.get(pen.urls.editor);
      const render = needsRender(row, pen);

      if (row && !render && !hasChanged(row, pen)) {
        unchanged++;
        continue;
      }

      // Classic pens: render locally and upload, since Notion can't load CodePen's copy.
      let uploadId = null;
      if (render && !DRY_RUN) {
        try {
          const { image, unsupported } = await renderScreenshot(pen.id);
          uploadId = await uploadToNotion(image, `${pen.id}.jpg`);
          if (unsupported.length) {
            console.log(`  ! ${title}: not compiled, may look off: ${unsupported.join(', ')}`);
          }
        } catch (err) {
          console.log(`  ! ${title}: screenshot failed (${err.message})`);
          failed++;
        }
      }

      const properties = toProperties(pen);
      // Write Screenshot for V2 pens, fresh uploads, or to clear a broken shots.codepen.io link.
      if (pen.editor === 'V2' || uploadId || row?.screenshot) {
        properties.Screenshot = screenshotProperty(pen, uploadId);
      }

      if (!row) {
        console.log(`+ ${title}`);
        if (!DRY_RUN) {
          await notion('POST', '/pages', {
            parent: { type: 'data_source_id', data_source_id: NOTION_DATA_SOURCE_ID },
            properties,
          });
        }
        created++;
      } else {
        console.log(`~ ${title}${render ? ' (screenshot)' : ''}`);
        if (!DRY_RUN) await notion('PATCH', `/pages/${row.id}`, { properties });
        updated++;
      }

      // Stay under Notion's ~3 requests/second average.
      if (!DRY_RUN) await sleep(350);
    }
  } finally {
    await closeBrowser();
  }

  console.log(
    `${DRY_RUN ? '[dry run] ' : ''}created ${created} · updated ${updated} · unchanged ${unchanged} · screenshots failed ${failed}`,
  );
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});