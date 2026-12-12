import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { mock } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import RelatedPosts from "@/components/blog/RelatedPosts";
import { GET as rssGET } from "@/app/rss.xml/route";
import { getSitemapEntries } from "@/lib/sitemap-content";
import * as content from "@/lib/data/content";
import { generateMetadata as hubMetadata } from "@/app/(public)/hub/[slug]/page";
import { generateMetadata as blogMetadata } from "@/app/(public)/blog/[slug]/page";

const props = (slug: string) => ({ params: Promise.resolve({ slug }) });

async function run() {
  mock.method(content, "getPublishedContentBySlug", async (slug: string) =>
    slug === "missing" ? null : { slug, title: "약국 안내", ai_summary: "발행 글 설명" },
  );
  for (const metadata of [hubMetadata, blogMetadata]) {
    for (const slug of ["local-pharmacy", "서울 약국", "100%확인", "a?b#c"]) {
      const result = await metadata(props(slug));
      const expected = "/blog/" + encodeURIComponent(slug);
      assert.equal(result.alternates?.canonical, expected);
      assert.equal(result.openGraph?.url, expected);
      assert.equal(result.title, "약국 안내");
      assert.equal(result.description, "발행 글 설명");
    }
    const missing = await metadata(props("missing"));
    assert.equal(missing.alternates?.canonical, null);
    assert.deepEqual(missing.robots, { index: false, follow: false });
  }

  const pages = readdirSync("src/app/(public)/blog", { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== "[slug]")
    .map((entry) => entry.name);
  const redirects = Array.from(
    readFileSync("next.config.mjs", "utf8").matchAll(/source:\s*"\/blog\/([^"]+)"/g),
    (match) => match[1],
  );
  assert.ok(redirects.includes("night-radius-tips"));
  for (const slug of [...pages, ...redirects]) {
    const result = await hubMetadata(props(slug));
    assert.equal(result.alternates?.canonical, "/hub/" + slug);
    assert.equal(result.openGraph?.url, "/hub/" + slug);
  }
  mock.method(content, "getPublishedContentSitemapChunk", async () =>
    [null, "", ".", "..", "서울 약국", "night-radius-tips", "night-pharmacy-3steps"].map((slug) => ({ slug })),
  );
  const sitemap = await getSitemapEntries("blog-0");
  assert.deepEqual(sitemap.map(({ url }) => new URL(url).pathname), [
    "/blog/" + encodeURIComponent("서울 약국"),
    "/hub/night-radius-tips",
    "/hub/night-pharmacy-3steps",
  ]);
  const posts = ["night-pharmacy-3steps", "서울 약국"].map((slug) => ({
    slug, title: "DB 글", published_at: "2026-12-01T00:00:00Z",
  }));
  const related = renderToStaticMarkup(createElement(RelatedPosts, { posts }));
  assert.match(related, /href="\/hub\/night-pharmacy-3steps"/);
  assert.ok(related.includes('href="/blog/' + encodeURIComponent("서울 약국") + '"'));
  mock.method(content, "listPublishedContentStrict", async () => posts);
  const originalUrl = process.env.TURSO_DATABASE_URL;
  try {
    process.env.TURSO_DATABASE_URL = "file:/local-test-only.sqlite";
    const rss = await (await rssGET()).text();
    for (const path of ["/blog/night-pharmacy-3steps", "/hub/night-pharmacy-3steps", "/blog/" + encodeURIComponent("서울 약국")]) {
      assert.ok(rss.includes(path + "</link>") && rss.includes(path + "</guid>"), path);
    }
  } finally {
    if (originalUrl === undefined) delete process.env.TURSO_DATABASE_URL;
    else process.env.TURSO_DATABASE_URL = originalUrl;
  }
  console.log("PASS blog and hub metadata, missing posts and", pages.length + redirects.length, "route exceptions");
}

run().finally(() => mock.restoreAll()).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
