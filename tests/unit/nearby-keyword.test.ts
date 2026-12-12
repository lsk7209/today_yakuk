import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { GET } from "../../src/app/api/nearby/route";
import { getTursoClient } from "../../src/lib/turso";

async function search(q: string, limit: number) {
  const params = new URLSearchParams({ q, limit: String(limit) });
  const response = await GET(new Request(`http://localhost/api/nearby?${params}`));
  assert.equal(response.status, 200);
  return response.json() as Promise<{
    items: { hpid: string; operating_hours: unknown }[];
    total: number;
    hasMore: boolean;
  }>;
}

async function main() {
  process.env.TURSO_DATABASE_URL = "file::memory:";
  process.env.TURSO_AUTH_TOKEN = "local-file-unused";
  const db = getTursoClient();
  try {
    await db.executeMultiple(readFileSync("turso-schema.sql", "utf8"));
    // Insert lower-ranked matches first, including a tie on name and address.
    const rows = [
      ["address", "가약국", "서울 행복로"],
      ["contains", "가행복약국", null],
      ["prefix", "행복약국", "서울"],
      ["exact-b", "행복", "부산"],
      ["exact-a", "행복", "부산"],
      ["literal", "A%_약국", null],
      ["other", "ABC약국", null],
    ];
    for (const args of rows) {
      await db.execute({
        sql: `INSERT INTO pharmacies (hpid, name, address, operating_hours)
              VALUES (?, ?, ?, '{"mon":{"open":"09:00","close":"18:00"}}')`,
        args,
      });
    }

    const first = await search(" 행복 ", 2);
    assert.deepEqual(first.items.map(p => p.hpid), ["exact-a", "exact-b"]);
    assert.equal(first.total, 2);
    assert.equal(first.hasMore, true);
    assert.deepEqual(first.items[0].operating_hours, { mon: { open: "09:00", close: "18:00" } });
    assert.deepEqual(Object.keys(first.items[0]).sort(), ["address", "hpid", "name", "operating_hours", "tel"]);

    const full = await search("행복", 5);
    assert.deepEqual(full.items.map(p => p.hpid), ["exact-a", "exact-b", "prefix", "contains", "address"]);
    assert.equal(full.hasMore, false);
    assert.deepEqual((await search("a%_", 5)).items.map(p => p.hpid), ["literal"]);
    assert.deepEqual(await search("없는약국", 5), { items: [], total: 0, hasMore: false });
    // The exact match is physically last, past the home page limit.
    for (let i = 0; i < 21; i++) {
      await db.execute({
        sql: "INSERT INTO pharmacies (hpid, name, address, latitude, longitude) VALUES (?, ?, ?, ?, ?)",
        args: [`sample-${i}`, i === 20 ? "별약국" : `별약국 ${i}`, "강원", 37.5, 127 + i / 10000],
      });
    }
    const top = await search("별약국", 20);
    assert.equal(top.items.length, 20);
    assert.equal(top.items[0].hpid, "sample-20");
    assert.equal(top.hasMore, true);

    const nearby = await GET(new Request("http://localhost/api/nearby?lat=37.5&lon=127&limit=20"));
    assert.equal(nearby.status, 200);
    const gps = await nearby.json();
    assert.equal(gps.items.length, 20);
    assert.equal(gps.items[0].hpid, "sample-0");
    assert.equal(gps.hasMore, true);
    assert.equal(gps.coverageLimited, false);
    console.log("Nearby keyword ordering, truncation and literal matching PASS");
  } finally {
    db.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
