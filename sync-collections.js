import {
  NOTION_DATA_SOURCE_ID, DRY_RUN, LIMIT,
  sleep, sameMinute, codepenGetAll, notion, fetchAllPages, plainText,
} from './lib.js';

// Splits the database: collection rows keyed by CodePen ID, and every pen's
// Notion page ID keyed by pen ID (for filling the Pens relation).
function indexRows(pages) {
  const collections = new Map();
  const penPageIds = new Map();
  for (const page of pages) {
    const p = page.properties;
    const id = plainText(p.ID?.rich_text);
    if (!id) continue;
    if (p.Select?.select?.name === 'Collection') {
      collections.set(id, {
        pageId: page.id,
        pensPropertyId: p.Pens?.id,
        name: plainText(p.Name?.title),
        description: plainText(p.Description?.rich_text),
        url: p.URL?.url ?? null,
        created: p.Created?.date?.start || null,
        updated: p.Updated?.date?.start || null,
      });
    } else {
      penPageIds.set(id, page.id);
    }
  }
  return { collections, penPageIds };
}

// The full Pens relation. Page objects only include part of a long relation.
async function fetchRelationIds(pageId, propertyId) {
  const ids = [];
  let cursor;
  do {
    const query = cursor ? `?start_cursor=${encodeURIComponent(cursor)}` : '';
    const data = await notion('GET', `/pages/${pageId}/properties/${propertyId}${query}`);
    ids.push(...data.results.map((item) => item.relation.id));
    cursor = data.has_more ? data.next_cursor : undefined;
  } while (cursor);
  return ids;
}

function toProperties(collection) {
  return {
    Name: { title: [{ text: { content: collection.title || 'Untitled' } }] },
    Select: { select: { name: 'Collection' } },
    ID: { rich_text: [{ text: { content: collection.id } }] },
    URL: { url: collection.url },
    Created: { date: { start: collection.created_at } },
    Updated: { date: { start: collection.updated_at } },
    Description: {
      rich_text: collection.description
        ? [{ text: { content: collection.description.slice(0, 2000) } }]
        : [],
    },
  };
}

// True when any synced field, or the set of linked pens, differs.
function hasChanged(row, collection, currentPens, wantedPens) {
  return (
    row.name !== (collection.title || 'Untitled') ||
    row.description !== (collection.description || '').slice(0, 2000) ||
    row.url !== collection.url ||
    !sameMinute(row.created, collection.created_at) ||
    !sameMinute(row.updated, collection.updated_at) ||
    [...currentPens].sort().join() !== [...wantedPens].sort().join()
  );
}

async function main() {
  const collections = await codepenGetAll('/collections');
  const { collections: rows, penPageIds } = indexRows(await fetchAllPages());
  console.log(
    `CodePen: ${collections.length} collections · Notion: ${rows.size} collection rows, ${penPageIds.size} pen rows`,
  );

  let created = 0;
  let updated = 0;
  let unchanged = 0;

  for (const collection of collections.slice(0, LIMIT)) {
    const title = collection.title || 'Untitled';
    const row = rows.get(collection.id);

    // This collection's pens → their Notion page IDs. Pens not synced yet are skipped.
    const pens = await codepenGetAll(`/collections/${collection.id}/pens`);
    const wantedPens = [];
    let missing = 0;
    for (const pen of pens) {
      const pageId = penPageIds.get(pen.id);
      if (pageId) wantedPens.push(pageId);
      else missing++;
    }
    if (missing) console.log(`  ! ${title}: ${missing} pen(s) not in Notion yet (run npm run sync first)`);
    if (wantedPens.length > 100) {
      console.log(`  ! ${title}: ${wantedPens.length} pens; Notion takes 100 per request, linking the first 100`);
      wantedPens.length = 100;
    }

    const properties = {
      ...toProperties(collection),
      Pens: { relation: wantedPens.map((id) => ({ id })) },
    };

    if (!row) {
      console.log(`+ ${title} (${wantedPens.length} pens)`);
      if (!DRY_RUN) {
        await notion('POST', '/pages', {
          parent: { type: 'data_source_id', data_source_id: NOTION_DATA_SOURCE_ID },
          properties,
        });
      }
      created++;
    } else {
      const currentPens = await fetchRelationIds(row.pageId, row.pensPropertyId);
      if (!hasChanged(row, collection, currentPens, wantedPens)) {
        unchanged++;
        continue;
      }
      console.log(`~ ${title} (${wantedPens.length} pens)`);
      if (!DRY_RUN) await notion('PATCH', `/pages/${row.pageId}`, { properties });
      updated++;
    }

    // Stay under Notion's ~3 requests/second average.
    if (!DRY_RUN) await sleep(350);
  }

  console.log(
    `${DRY_RUN ? '[dry run] ' : ''}collections created ${created} · updated ${updated} · unchanged ${unchanged}`,
  );
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
