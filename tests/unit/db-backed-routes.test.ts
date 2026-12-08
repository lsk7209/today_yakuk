import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { GET as recentGET } from "../../src/app/api/blog/recent/route";
import { GET as rssGET } from "../../src/app/rss.xml/route";

const turso = createRequire(__filename)("../../src/lib/turso") as typeof import("../../src/lib/turso");
const originalClient = turso.getTursoClient;
const originalUrl = process.env.TURSO_DATABASE_URL;
const originalError = console.error;

async function main() {
  process.env.TURSO_DATABASE_URL = "file:/local-test-only.sqlite";
  const diagnostics: unknown[][] = [];
  console.error = (...args: unknown[]) => { diagnostics.push(args); };
  try {
    const rows = [{
      id: "local-test", slug: "published-test", title: "Published test article",
      ai_summary: "Summary", published_at: "2026-12-01T00:00:00Z",
      publish_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z",
      status: "published", image_url: null,
    }];
    turso.getTursoClient = (() => ({
      execute: async () => ({ rows }),
    })) as unknown as typeof turso.getTursoClient;
    const recent = await recentGET();
    assert.equal(recent.status, 200);
    assert.equal((await recent.json())[0].slug, "published-test");
    assert.match(recent.headers.get("Cache-Control") || "", /s-maxage=3600/);
    const rss = await rssGET();
    assert.equal(rss.status, 200);
    assert.match(await rss.text(), /<rss version="2\.0">[\s\S]*Published test article/);

    turso.getTursoClient = (() => ({
      execute: async () => { throw new Error("SQL SELECT secret token=private URL=file:/sensitive.sqlite"); },
    })) as unknown as typeof turso.getTursoClient;
    const failedRecent = await recentGET();
    assert.equal(failedRecent.status, 503);
    assert.equal(failedRecent.headers.get("Cache-Control"), "no-store");
    assert.notDeepEqual(await failedRecent.json(), []);
    const failedRss = await rssGET();
    assert.equal(failedRss.status, 503);
    assert.equal(failedRss.headers.get("Cache-Control"), "no-store");
    assert.doesNotMatch(await failedRss.text(), /<rss/);
    assert.deepEqual(diagnostics, [["recent_blog_query_failed"], ["published_content_query_failed"]]);
    assert.doesNotMatch(JSON.stringify(diagnostics), /SELECT|secret|private|sensitive/);
    console.log("DB-backed route success and failure responses PASS");
  } finally {
    turso.getTursoClient = originalClient;
    console.error = originalError;
    if (originalUrl === undefined) delete process.env.TURSO_DATABASE_URL;
    else process.env.TURSO_DATABASE_URL = originalUrl;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
