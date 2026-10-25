// Shared by sync.js (pens) and sync-collections.js (collections).
export const CODEPEN_API = 'https://api.codepen.io/v2';
export const NOTION_API = 'https://api.notion.com/v1';
export const NOTION_VERSION = '2025-09-03';

export const { CODEPEN_API_KEY, NOTION_TOKEN, NOTION_DATA_SOURCE_ID } = process.env;
export const DRY_RUN = process.argv.includes('--dry-run');
const limitArg = process.argv.find((arg) => arg.startsWith('--limit='));
export const LIMIT = limitArg ? Number(limitArg.split('=')[1]) : Infinity;

if (!CODEPEN_API_KEY || !NOTION_TOKEN || !NOTION_DATA_SOURCE_ID) {
  console.error('Missing CODEPEN_API_KEY, NOTION_TOKEN or NOTION_DATA_SOURCE_ID in .env');
  process.exit(1);
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Every item from a CodePen list endpoint, following Link: rel="next" pagination.
export async function codepenGetAll(path) {
  const items = [];
  let url = `${CODEPEN_API}${path}${path.includes('?') ? '&' : '?'}per_page=100`;
  while (url) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${CODEPEN_API_KEY}` } });
    if (!res.ok) throw new Error(`CodePen ${res.status}: ${await res.text()}`);
    items.push(...(await res.json()));
    const next = (res.headers.get('link') || '').match(/<([^>]+)>;\s*rel="next"/);
    url = next ? next[1] : null;
  }
  return items;
}

export async function notion(method, path, body) {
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

// Every row in the database, pens and collections alike.
export async function fetchAllPages() {
  const pages = [];
  let cursor;
  do {
    const data = await notion('POST', `/data_sources/${NOTION_DATA_SOURCE_ID}/query`, {
      page_size: 100,
      ...(cursor && { start_cursor: cursor }),
    });
    pages.push(...data.results);
    cursor = data.has_more ? data.next_cursor : undefined;
  } while (cursor);
  return pages;
}

// Joins a Notion rich_text or title array into one string.
export function plainText(richText) {
  return (richText ?? []).map((t) => t.plain_text).join('');
}

// Notion reformats dates (and may drop seconds), so compare to the minute.
export function sameMinute(a, b) {
  if (!a || !b) return false;
  return Math.floor(Date.parse(a) / 60000) === Math.floor(Date.parse(b) / 60000);
}
