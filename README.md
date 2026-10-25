# CodePen → Notion sync (v1: Name + URL)

## Context

You want your CodePen pens listed in the Notion database **Demos & codepens**, created and kept current by a plain script you own and run yourself — no AI in the loop. This first version syncs only two fields: the pen title into `Name` (title property) and the pen's editor URL into `URL` (URL property). It's a fresh, standalone project with zero npm dependencies (Node 25's built-in `fetch` and `--env-file`), so later fields (ID, dates, screenshot) slot in as one-line additions.

How it works: fetch every pen from the CodePen REST API v2 → fetch every existing row from the Notion database → for each pen, create a row if its URL isn't in Notion yet, or rename the row if the title changed. Re-running is safe; unchanged pens are skipped.

| Thing                    | Value                                                                  |
| ------------------------ | ---------------------------------------------------------------------- |
| Project folder           | `C:\Users\annaj\1_Projects\_Apps\codepen-notion-sync` (change freely)  |
| Notion database          | Demos & codepens (under Notepad), currently empty                      |
| Notion data source ID    | `404f07d0-5367-80de-9d6b-000b4e3c4c70`                                 |
| Match key                | `URL` (the pen's `urls.editor`)                                        |
| CodePen endpoint         | `GET https://api.codepen.io/v2/pens` (REST API v2, current)            |
| Notion API version       | `2025-09-03` (data-source endpoints)                                   |

---

## Step 1 — Get a CodePen API key

1. Go to CodePen → **Settings → API** → **Generate API Key**.
2. Click **Reveal** and copy it (starts with `cp_user_`). Keep it somewhere safe for Step 4. Treat it like a password — it has full read/write access to your pens.

## Step 2 — Create a Notion integration and connect it to the database

1. Go to https://www.notion.so/profile/integrations → **New integration**.
2. Name it `CodePen sync`, pick your workspace, type **Internal**, save.
3. On the **Configuration** tab, make sure **Read content**, **Update content** and **Insert content** are checked. Copy the **Internal Integration Secret** (starts with `ntn_`) for Step 4.
4. Open the **Demos & codepens** database in Notion → `•••` (top right) → **Connections** → add **CodePen sync**. Without this, every Notion call returns `object_not_found`.

## Step 3 — Confirm the data source ID (optional sanity check)

In the database: `•••` → **Manage data sources** → **Copy data source ID**. It should be `404f07d0-5367-80de-9d6b-000b4e3c4c70`. If it differs, use yours in Step 4.

## Step 4 — Create the project

In a terminal:

```powershell
mkdir C:\Users\annaj\1_Projects\_Apps\codepen-notion-sync
cd C:\Users\annaj\1_Projects\_Apps\codepen-notion-sync
```

Create these four files.

**`package.json`**

```json
{
  "name": "codepen-notion-sync",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "sync": "node --env-file=.env sync.js",
    "sync:dry": "node --env-file=.env sync.js --dry-run"
  }
}
```

**`.env.example`** (committed, no secrets)

```ini
CODEPEN_API_KEY=cp_user_xxx
NOTION_TOKEN=ntn_xxx
NOTION_DATA_SOURCE_ID=404f07d0-5367-80de-9d6b-000b4e3c4c70
```

**`.env`** — copy `.env.example` to `.env` and paste your real keys from Steps 1–2.

**`.gitignore`**

```gitignore
.env
sync.log
```

## Step 5 — Write `sync.js`

```js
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
      if (url) byUrl.set(url, { id: page.id, name });
    }
    cursor = data.has_more ? data.next_cursor : undefined;
  } while (cursor);
  return byUrl;
}

function toProperties(pen) {
  return {
    Name: { title: [{ text: { content: pen.title || 'Untitled' } }] },
    URL: { url: pen.urls.editor },
  };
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
```

## Step 6 — Dry run, then real run

```powershell
npm run sync:dry
```

Expect `CodePen: N pens · Notion: 0 rows`, a `+` line per pen with its URL, and `[dry run] created N`. Nothing is written. Eyeball a couple of URLs — open one in the browser and confirm it opens the pen in the editor.

```powershell
npm run sync
```

Then open the database in Notion: one row per pen, `Name` and `URL` filled.

## Step 7 — Prove it's idempotent

Run `npm run sync` again. Expect `created 0 · renamed 0 · unchanged N`. Then rename one pen on CodePen, run again, and expect `renamed 1`.

## Step 8 — Schedule it (optional, still no AI)

Windows **Task Scheduler** → **Create Basic Task**:

| Field          | Value                                                         |
| -------------- | ------------------------------------------------------------- |
| Name           | `CodePen → Notion sync`                                       |
| Trigger        | Daily, then in Properties → Triggers → repeat every 6 hours   |
| Action         | Start a program                                               |
| Program        | `cmd.exe`                                                     |
| Arguments      | `/c node --env-file=.env sync.js >> sync.log 2>&1`            |
| Start in       | `C:\Users\annaj\1_Projects\_Apps\codepen-notion-sync`         |

Check `sync.log` after the first scheduled run.

---

## Troubleshooting

| Error                                   | Cause / fix                                                                        |
| --------------------------------------- | ---------------------------------------------------------------------------------- |
| `CodePen 401` / `UNAUTHENTICATED`       | Wrong or rotated `CODEPEN_API_KEY`.                                                |
| `CodePen 403` / `FORBIDDEN`             | Free plan hitting non-public pens; PRO needed for those.                           |
| `CodePen 429`                           | Rate limit (Free: 100 req/hour, 1,000 reads/day). Wait and retry.                  |
| `Notion 401`                            | Wrong `NOTION_TOKEN`.                                                              |
| `Notion 404 object_not_found`           | Integration not connected to the database (Step 2.4) or wrong data source ID.     |
| `Notion 400 validation_error`           | A property name doesn't match — must be exactly `Name` and `URL`.                  |
| `Missing ... in .env`                   | `.env` not in the folder you ran from, or a key is blank.                          |

## Known limits of v1

- **Match key is the URL.** If CodePen ever changes a pen's `urls.editor`, that pen would get a duplicate row. The fix in v2 is to fill your existing `ID` property with `pen.id` and match on that instead.
- **No deletions.** A pen deleted on CodePen stays in Notion.
- **Rows added by hand** with a URL that isn't an exact CodePen editor URL are ignored, never touched.

## Next fields (v2, when ready)

Add to `toProperties` and the comparison: `ID` ← `pen.id` (text, becomes the match key), `Created date` ← `pen.created_at`, `Modified date` ← `pen.updated_at`, `Screenshot` ← `pen.screenshot_urls.large` as an external file.

## Sources

- CodePen REST API v2 — https://blog.codepen.io/docs/api/api-v2/rest-api-v2/ (opened live 2026-10-24; page last updated October 1, 2026)
- CodePen API v2 keys & limits — https://blog.codepen.io/docs/api/api-v2/ (opened)
- Notion 2025-09-03 upgrade guide — https://developers.notion.com/docs/upgrade-guide-2025-09-03 (opened)
- Notion query a data source — https://developers.notion.com/reference/query-a-data-source (opened)