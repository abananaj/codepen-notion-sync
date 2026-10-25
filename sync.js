import { renderScreenshot, closeBrowser } from './render.js';
import {
  NOTION_API, NOTION_VERSION, NOTION_TOKEN, NOTION_DATA_SOURCE_ID, DRY_RUN, LIMIT,
  sleep, sameMinute, codepenGetAll, notion, fetchAllPages, plainText,
} from './lib.js';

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

// Existing pen rows, looked up by CodePen ID (preferred) or by URL (fallback).
async function fetchExistingRows() {
  const byPenId = new Map();
  const byUrl = new Map();
  for (const page of await fetchAllPages()) {
    const p = page.properties;
    if (p.Select?.select?.name === 'Collection') continue; // sync-collections.js owns these
    const row = {
      id: page.id,
      type: p.Select?.select?.name ?? null,
      penId: plainText(p.ID?.rich_text),
      url: p.URL?.url,
      name: plainText(p.Name?.title),
      description: plainText(p.Description?.rich_text),
      // tags: (p.Tags?.multi_select ?? []).map((option) => option.name),
      created: p.Created?.date?.start || null,
      updated: p.Updated?.date?.start || null,
      screenshot: p.Screenshot?.files?.[0]?.external?.url ?? null,
      hasUpload: p.Screenshot?.files?.[0]?.type === 'file',
    };
    if (row.penId) byPenId.set(row.penId, row);
    if (row.url) byUrl.set(row.url, row);
  }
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
    Select: { select: { name: 'Pen' } },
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
    row.type !== 'Pen' ||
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
  const pens = await codepenGetAll('/pens');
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