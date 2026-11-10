import assert from "node:assert/strict";
import { createClient, type Client, type InStatement } from "@libsql/client";
import { contentReviewDigest } from "../../src/lib/publication-review";
import { applyContentRepairs, repairItem } from "../../scripts/repair-blog-content-quality";

async function main() {
  const mechanical = repairItem({ slug: "mechanical", content_html: "약국는", ai_summary: "요약", ai_faq: [], quality_score: 12 });
  assert.equal(mechanical.content_html, "약국은");
  assert.equal(mechanical.quality_score, 12, "wording repair must not fabricate a higher review score");
  assert.equal("reviewer" in mechanical, false);
  assert.equal("reviewed_at" in mechanical, false);
  const db = createClient({ url: "file::memory:" });
  await db.execute(`CREATE TABLE content_queue (
    id TEXT PRIMARY KEY, slug TEXT UNIQUE, title TEXT, hpid TEXT, image_url TEXT,
    content_html TEXT, ai_summary TEXT, ai_faq TEXT, ai_bullets TEXT, ai_cta TEXT,
    extra_sections TEXT, status TEXT, updated_at TEXT
  )`);
  const original = { id: "published", slug: "published", title: "기존 제목", content_html: "기존 본문", ai_summary: "기존 요약", ai_faq: "[]", status: "published", updated_at: "2026-01-01" };
  await db.execute({ sql: `INSERT INTO content_queue(id,slug,title,content_html,ai_summary,ai_faq,status,updated_at) VALUES (?,?,?,?,?,?,?,?)`, args: Object.values(original) });
  const proposal = { slug: "published", content_html: "교정 본문", ai_summary: "교정 요약", ai_faq: [{ question: "확인 질문", answer: "확인 답변" }] };
  const now = "2026-11-10T00:00:00Z";
  const read = async (slug: string) => (await db.execute({ sql: "SELECT * FROM content_queue WHERE slug = ?", args: [slug] })).rows[0];

  const blocked = await applyContentRepairs([proposal], db, { dryRun: false, now });
  assert.equal(blocked.reviewRequired, 1);
  assert.equal(blocked.updated, 0);
  assert.equal((await read("published")).content_html, original.content_html);
  assert.equal((await read("published")).updated_at, original.updated_at);

  const before = await read("published");
  const review = { slug: proposal.slug, digest: contentReviewDigest({ ...before, ...proposal, title: String(before.title) }), reviewer: "test:reviewer", scope: "test:body-faq", reviewed_at: "2026-11-09T00:00:00Z", sources: ["https://nedrug.mfds.go.kr/"] };
  const accepted = await applyContentRepairs([proposal], db, { dryRun: false, now, reviews: [review] });
  assert.equal(accepted.updated, 1);
  assert.equal((await read("published")).status, "published");
  assert.equal((await read("published")).content_html, proposal.content_html);

  await db.execute(`INSERT INTO content_queue(id,slug,title,content_html,ai_summary,ai_faq,status,updated_at) VALUES ('pending','pending','초안','이전 초안','요약','[]','pending','2026-01-01')`);
  const draft = { ...proposal, slug: "pending" };
  const dryRun = await applyContentRepairs([draft], db, { now });
  assert.equal(dryRun.proposed, 1);
  assert.equal(dryRun.updated, 0);
  assert.equal((await read("pending")).status, "pending");
  const changed = await applyContentRepairs([draft], db, { dryRun: false, now });
  assert.equal(changed.updated, 1);
  assert.equal((await read("pending")).status, "review");

  await db.execute(`UPDATE content_queue SET status='pending', content_html='선택 전 본문' WHERE slug='pending'`);
  const racingDb = new Proxy(db, { get(target, key) {
    if (key !== "execute") return Reflect.get(target, key);
    return async (statement: InStatement) => {
      const result = await target.execute(statement);
      const sql = typeof statement === "string" ? statement : statement.sql;
      if (sql.startsWith("SELECT * FROM content_queue")) await target.execute(`UPDATE content_queue SET content_html='다른 작업자의 수정' WHERE slug='pending'`);
      return result;
    };
  } }) as Client;
  const race = await applyContentRepairs([draft], racingDb, { dryRun: false, now });
  assert.equal(race.conflicted, 1);
  assert.equal(race.updated, 0);
  assert.equal((await read("pending")).content_html, "다른 작업자의 수정");
  db.close();
  console.log("PASS repair: published review protection, exact approved repair, dry run, draft re-review and concurrent edit protection");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
