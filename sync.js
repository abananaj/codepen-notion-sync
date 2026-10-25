const CODEPEN_API = 'https://api.codepen.io/v2';
const NOTION_API = 'https://api.notion.com/v1';
const NOTION_VERSION = '2025-09-03';

const { CODEPEN_API_KEY, NOTION_TOKEN, NOTION_DATA_SOURCE_ID } = process.env;
const DRY_RUN = process.argv.includes('--dry-run');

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

// Existing rows keyed by URL → { id, name }.
async function fetchExistingRows() {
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
      const tags = (page.properties.Tags?.multi_select ?? []).map((option) => option.name);
      if (url) byUrl.set(url, { id: page.id, name, description, tags, created, updated });
    }
    cursor = data.has_more ? data.next_cursor : undefined;
  } while (cursor);
  return byUrl;
}

function toProperties(pen) {
  return {
    Name: { title: [{ text: { content: pen.title || 'Untitled' } }] },
    URL: { url: pen.urls.editor },
    Created: { date: { start: pen.created_at } },
    Updated: { date: { start: pen.updated_at } },
    Description: {
      rich_text: pen.description ? [{ text: { content: pen.description.slice(0, 2000) } }] : [],
    },
    Tags: { multi_select: (pen.tags || []).map((name) => ({ name })) },
  };
}
// True when any synced field in Notion differs from CodePen.
function hasChanged(row, pen) {
  const title = pen.title || 'Untitled';
  const description = (pen.description || '').slice(0, 2000);
  const tags = [...(pen.tags || [])].sort().join(',');
  return (
    row.name !== title ||
    row.description !== description ||
    [...row.tags].sort().join(',') !== tags ||
    row.created !== pen.created_at ||
    row.updated !== pen.updated_at
  );
}
async function main() {
  const pens = await fetchAllPens();
  const existing = await fetchExistingRows();
  console.log(`CodePen: ${pens.length} pens · Notion: ${existing.size} rows`);

  let created = 0;
  let renamed = 0;
  let unchanged = 0;

  for (const pen of pens) {
    const title = pen.title || 'Untitled';
    const row = existing.get(pen.urls.editor);

    if (!row) {
      console.log(`+ ${title}  ${pen.urls.editor}`);
      if (!DRY_RUN) {
        await notion('POST', '/pages', {
          parent: { type: 'data_source_id', data_source_id: NOTION_DATA_SOURCE_ID },
          properties: toProperties(pen),
        });
      }
      created++;
    } else if (row.name !== title) {
      console.log(`~ ${row.name} → ${title}`);
      if (!DRY_RUN) await notion('PATCH', `/pages/${row.id}`, { properties: toProperties(pen) });
      renamed++;
    } else {
      unchanged++;
      continue;
    }

    // Stay under Notion's ~3 requests/second average.
    if (!DRY_RUN) await sleep(350);
  }

  console.log(
    `${DRY_RUN ? '[dry run] ' : ''}created ${created} · renamed ${renamed} · unchanged ${unchanged}`,
  );
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});