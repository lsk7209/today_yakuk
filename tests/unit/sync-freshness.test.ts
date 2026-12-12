import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { createClient } from "@libsql/client";
import { readSyncFreshness } from "../../scripts/check-sync-freshness";

const now = new Date("2026-12-12T00:00:00Z");

test("verified runs retain matching counts, timezone order and the exact age boundary", async () => {
  const db = createClient({ url: "file::memory:" });
  try {
    await db.execute(`CREATE TABLE public_data_sync_runs
      (source TEXT, finished_at TEXT, status TEXT, verification_status TEXT,
       db_count_before INTEGER, db_count_after INTEGER, inserted_count INTEGER)`);
    await db.execute(`INSERT INTO public_data_sync_runs VALUES
      ('pharmacies','2026-12-10T20:00:00+09:00','success','passed',1,100,99),
      ('pharmacies','2026-12-10T12:00:00Z','success','passed',25,25,0),
      ('pharmacies','2026-12-11T12:00:00Z','success','failed',25,50,25),
      ('hff','2026-12-02T23:59:59Z','success','passed',40,43,3),
      ('medicines','2026-12-11T12:00:00Z','failed','passed',11,12,1)`);
    assert.deepEqual(await readSyncFreshness(db, now), [
      { source: "pharmacies", state: "fresh", finished_at: "2026-12-10T12:00:00.000Z",
        db_count_before: 25, db_count_after: 25, inserted_count: 0 },
      { source: "hff", state: "delayed", finished_at: "2026-12-02T23:59:59.000Z",
        db_count_before: 40, db_count_after: 43, inserted_count: 3 },
      { source: "medicines", state: "missing", finished_at: null,
        db_count_before: null, db_count_after: null, inserted_count: null },
    ]);
  } finally {
    db.close();
  }
});

test("invalid, future and absent completion times never count as fresh", async () => {
  const db = createClient({ url: "file::memory:" });
  try {
    await db.execute(`CREATE TABLE public_data_sync_runs
      (source TEXT, finished_at TEXT, status TEXT, verification_status TEXT)`);
    await db.execute(`INSERT INTO public_data_sync_runs VALUES
      ('pharmacies',NULL,'success','passed'),
      ('hff','not-a-date','success','passed'),
      ('medicines','2027-01-01T00:00:00Z','success','passed')`);
    const report = await readSyncFreshness(db, now);
    assert.deepEqual(report.map(row => row.state), ["invalid", "invalid", "invalid"]);
  } finally {
    db.close();
  }
});

test("offline ETL fixture preserves the CLI contract without a token or database changes", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sync-check-"));
  const filename = path.join(dir, "test data.sqlite");
  const url = pathToFileURL(filename).href;
  const output = path.join(dir, "github-output");
  const run = () => spawnSync(process.execPath, ["-r", "ts-node/register/transpile-only", "scripts/check-sync-freshness.ts"], {
    encoding: "utf8",
    env: { ...process.env, TS_NODE_PROJECT: "tsconfig.sync.json", TURSO_DATABASE_URL: url,
      TURSO_AUTH_TOKEN: "", GITHUB_OUTPUT: output },
  });
  try {
    assert.equal(run().status, 1);
    assert.equal(fs.existsSync(filename), false);
    assert.equal(fs.existsSync(output), false);
    const db = createClient({ url });
    try {
      await db.execute(`CREATE TABLE public_data_sync_runs
        (source TEXT, finished_at TEXT, status TEXT, verification_status TEXT)`);
      await db.execute(`INSERT INTO public_data_sync_runs VALUES
        ('hff',datetime('now'),'success','passed'),
        ('medicines',datetime('now'),'success','passed')`);
    } finally {
      db.close();
    }
    const before = fs.readFileSync(filename);
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^\[sync-freshness\] stale_sources=pharmacies$/m);
    assert.match(result.stdout, /"inserted_count":null/);
    assert.equal(fs.readFileSync(output, "utf8"), "stale_sources=pharmacies\n");
    assert.deepEqual(fs.readFileSync(filename), before);

    const future = createClient({ url });
    try {
      await future.execute(`INSERT INTO public_data_sync_runs VALUES
        ('pharmacies',datetime('now','+1 day'),'success','passed')`);
    } finally {
      future.close();
    }
    const invalid = run();
    assert.equal(invalid.status, 1);
    assert.match(invalid.stdout, /"state":"invalid"/);
    assert.doesNotMatch(invalid.stdout, /stale_sources=/);
    assert.equal(fs.readFileSync(output, "utf8"), "stale_sources=pharmacies\n");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
