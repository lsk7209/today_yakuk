import "dotenv/config";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { createClient, type Client } from "@libsql/client";
import { getRequiredTursoClient } from "../src/lib/turso";
import { syncFreshnessState, syncSources } from "./lib/sync-run-metrics";

function openMetricsDatabase() {
  const url = process.env.TURSO_DATABASE_URL;
  if (!url?.startsWith("file:")) return getRequiredTursoClient();

  // libSQL creates absent files by default. A typo must not create an empty monitor DB.
  const filename = url.startsWith("file:/") ? fileURLToPath(url) : decodeURIComponent(url.slice(5).split(/[?#]/)[0]);
  if (!fs.statSync(filename).isFile()) throw new Error("Expected an existing SQLite file.");
  return createClient({ url });
}

function count(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export async function readSyncFreshness(db: Client, now = new Date()) {
  // Read only the winning rows. Older ETL smoke fixtures have no count columns.
  const result = await db.execute(`SELECT *, strftime('%Y-%m-%dT%H:%M:%fZ', finished_at) AS finished_utc
    FROM public_data_sync_runs WHERE rowid IN (
      SELECT run_id FROM (
        SELECT rowid AS run_id, ROW_NUMBER() OVER (
          PARTITION BY source ORDER BY julianday(finished_at) DESC, rowid DESC
        ) AS position
        FROM public_data_sync_runs
        WHERE status = 'success' AND verification_status = 'passed'
          AND source IN ('pharmacies', 'hff', 'medicines')
      ) WHERE position = 1
    )`);
  return syncSources.map(source => {
    const row = result.rows.find(candidate => candidate.source === source);
    const finished_at = typeof row?.finished_utc === "string" ? row.finished_utc : null;
    return {
      source,
      state: syncFreshnessState(now, source, row ? finished_at : undefined),
      finished_at,
      db_count_before: count(row?.db_count_before),
      db_count_after: count(row?.db_count_after),
      inserted_count: count(row?.inserted_count),
    };
  });
}

async function main() {
  const db = openMetricsDatabase();
  try {
    if (db.protocol === "file") await db.execute("PRAGMA query_only = ON");
    const report = await readSyncFreshness(db);
    for (const row of report) console.info("[sync-freshness]", JSON.stringify(row));
    // Do not trigger a catch-up from untrusted timestamps.
    if (report.some(row => row.state === "invalid")) throw new Error("Invalid sync timestamp.");
    const value = report.filter(row => row.state !== "fresh").map(row => row.source).join(",");
    console.info(`[sync-freshness] stale_sources=${value || "none"}`);
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `stale_sources=${value}\n`);
  } finally {
    db.close();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error("[sync-freshness] failed", error);
    process.exitCode = 1;
  });
}
