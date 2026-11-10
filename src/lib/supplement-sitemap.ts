import type { Client } from "@libsql/client";
import { isIndexableSupplement } from "@/lib/wiki-indexability";

export type SupplementSitemapEntry = {
  id: string;
  name: string;
  created_at: string | null;
};

export const SUPPLEMENT_SITEMAP_READ_BATCH_SIZE = 500;

// SQL deliberately selects a superset: source correspondence is validated by
// the same TypeScript predicate used by detail pages, not a second SQL parser.
const SUPPLEMENT_SITEMAP_CANDIDATES = `
WHERE TRIM(name) != '' AND LOWER(TRIM(name)) NOT LIKE 'test%'
  AND (
    (json_type(CASE WHEN json_valid(nutrition_facts) THEN nutrition_facts ELSE '[]' END) = 'array'
      AND json_array_length(CASE WHEN json_valid(nutrition_facts) THEN nutrition_facts ELSE '[]' END) > 0)
    OR
    (json_type(CASE WHEN json_valid(tags) THEN tags ELSE '[]' END) = 'array'
      AND json_array_length(CASE WHEN json_valid(tags) THEN tags ELSE '[]' END) > 0)
  )`;

function parseArray(value: unknown): unknown[] | null {
  if (typeof value !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Read one consistent snapshot in bounded batches; retain only URL metadata. */
export async function readSupplementSitemapEntries(db: Pick<Client, "transaction">): Promise<SupplementSitemapEntry[]> {
  const transaction = await db.transaction("read");
  let committed = false;
  try {
    const entries: SupplementSitemapEntry[] = [];
    for (let offset = 0; ; offset += SUPPLEMENT_SITEMAP_READ_BATCH_SIZE) {
      const result = await transaction.execute({
        sql: `SELECT id, name, created_at, nutrition_facts, tags FROM supplements
          ${SUPPLEMENT_SITEMAP_CANDIDATES}
          ORDER BY created_at DESC, id ASC LIMIT ? OFFSET ?`,
        args: [SUPPLEMENT_SITEMAP_READ_BATCH_SIZE, offset],
      });
      for (const row of result.rows) {
        const name = typeof row.name === "string" ? row.name : "";
        if (!isIndexableSupplement({
          name,
          nutrition_facts: parseArray(row.nutrition_facts),
          tags: parseArray(row.tags),
        })) continue;
        entries.push({
          id: String(row.id),
          name,
          created_at: typeof row.created_at === "string" ? row.created_at : null,
        });
      }
      if (result.rows.length < SUPPLEMENT_SITEMAP_READ_BATCH_SIZE) break;
    }
    await transaction.commit();
    committed = true;
    return entries;
  } finally {
    // Preserve read errors; never cache a failed read as an empty sitemap.
    if (!committed) await transaction.rollback().catch(() => {});
    transaction.close?.();
  }
}
