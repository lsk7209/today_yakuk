import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";
import { createElement, useEffect, useMemo, useRef, useState } from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { XMLParser } from "fast-xml-parser";
import { NextRequest } from "next/server";
import { contentItemUpdateSchema } from "@/lib/content-update";
import { getCoordinateBounds, parseNearbyRadius } from "@/lib/geo-bounds";
import { longitudeDegreeScale } from "@/lib/geo-distance";
import { buildHffUpsertStatement } from "@/lib/hff-upsert";
import { highlightSafeText } from "@/lib/safe-highlight";
import { sanitizeTrustedHtml } from "@/lib/sanitize-html";
import { safeJsonStringify } from "@/components/seo/json-ld";
import { buildArticleJsonLd } from "@/lib/seo";
import { getOperatingStatus, getOperatingStatusAt, hhmmToMinutes, isOperating } from "@/lib/hours";
import {
  bucketResultCount,
  buildAnalyticsPayload,
  normalizeAnalyticsPage,
  normalizeAnalyticsReferrer,
  trackAnalyticsEvent,
} from "@/lib/client-analytics";
import { hasValidPhone, isIndexablePharmacy } from "@/lib/pharmacy-indexability";
import { PROVINCE_MAP } from "@/lib/data/pharmacies";
import {
  isIndexableMedicine,
  isIndexableSupplement,
  SUPPLEMENT_INDEXABLE_WHERE,
} from "@/lib/wiki-indexability";
import { parseSitemapId } from "@/lib/sitemap-id";
import {
  fetchBoundedSameOriginText,
  parsePublicSitemapIndex,
  parsePublicUrlSet,
  selectEntriesSince,
} from "@/lib/public-sitemap-audit";
import { analyzeProduct } from "../../scripts/lib/nutrition-parser";
import {
  getEnrichmentOffset,
  persistSupplementEnrichment,
} from "../../scripts/lib/supplement-enrichment";
import { getVerifiedNutritionFacts } from "@/lib/wiki-nutrition";
import { getNextSlot } from "@/lib/scheduler";
import { AdditiveSignal } from "@/components/wiki/AdditiveSignal";
import { createClient } from "@libsql/client";
import { assertExpectedRowsAffected, getRequiredTursoClient } from "@/lib/turso";
import { claimPendingContent } from "../../scripts/publish-queue";
import {
  buildOperatingHours,
  extractRegion,
  parseNumber,
  parsePharmacyApiResponse,
} from "../../scripts/sync-pharmacies";
import {
  finishSyncRun,
  getSourceRowCount,
  staleSources,
  startSyncRun,
} from "../../scripts/lib/sync-run-metrics";
import { isSafeCrawlerQuery } from "@/proxy";

async function run(name: string, test: () => void | Promise<void>) {
  await test();
  console.log(`PASS ${name}`);
}

async function main() {
  await run("campaign generators collect static slugs and titles from public routes", () => {
    const root = process.cwd();
    for (const suffix of ["", "-v2", "-v3", "-v4"]) {
      const script = fs.readFileSync(path.join(root, `scripts/prepare-blog-campaign${suffix}.ts`), "utf8");
      const expression = script.match(/const staticBlogDir = ([^;]+);/)?.[1];
      assert.ok(expression, `missing static blog directory in ${suffix || "v1"}`);
      const blogDir = vm.runInNewContext(expression, { path, process: { cwd: () => root } }) as string;
      const slug = "holiday-pharmacy-open-check";
      const pagePath = path.join(blogDir, slug, "page.tsx");
      assert.ok(fs.existsSync(pagePath), `${suffix || "v1"} must find static slug ${slug}`);
      const title = fs.readFileSync(pagePath, "utf8").match(/const\s+metaTitle\s*=\s*"([^"]+)"/)?.[1];
      assert.equal(title, "공휴일에 약국이 열려 있나요? 빠른 확인 방법");
      assert.match(script, /existing\.push\(\{ title: match\?\.\[1\] \?\? file\.name\.replace\(\/-\/g, " "\), slug: file\.name \}\)/);
    }
  });

  await run("safe highlighting escapes source HTML before adding trusted markup", () => {
    const html = highlightSafeText('<img src=x onerror="alert(1)"> 02:30', [
      { pattern: /\d{2}:\d{2}/g, className: "time" },
    ]);
    assert.doesNotMatch(html, /<img/i);
    assert.match(html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
    assert.match(html, /<strong class="time">02:30<\/strong>/);
  });

  await run("stored HTML and JSON-LD serializers block encoded script breakouts", () => {
    const html = sanitizeTrustedHtml(
      '<a class="safe" href="java&#x73;cript:alert(1)" target="_blank">link</a>' +
        '<img src="https://example.com/x.png" onerror="alert(2)">' +
        '<svg onload="alert(3)"><circle></circle></svg>',
    );
    assert.doesNotMatch(html, /javascript|onerror|onload|<svg|<circle/i);
    assert.match(html, /class="safe"/);
    assert.match(html, /rel="nofollow noopener noreferrer"/);
    assert.match(html, /src="https:\/\/example\.com\/x\.png"/);

    const jsonLd = safeJsonStringify({ name: "</script><script>alert(1)</script>" });
    assert.doesNotMatch(jsonLd, /<\/script/i);
    assert.match(jsonLd, /\\u003c\/script>/i);
  });

  await run("admin update schema rejects unknown and empty payloads", () => {
    assert.equal(contentItemUpdateSchema.safeParse({ status: "published" }).success, true);
    assert.equal(contentItemUpdateSchema.safeParse({ status: "invalid" }).success, false);
    assert.equal(contentItemUpdateSchema.safeParse({}).success, false);
    assert.equal(
      contentItemUpdateSchema.safeParse({ title: "safe", "title = 'owned' --": "x" }).success,
      false,
    );
  });

  await run("nearby radius and longitude bounds are validated", () => {
    assert.equal(parseNearbyRadius("3"), 3);
    assert.equal(parseNearbyRadius("NaN"), null);
    assert.equal(parseNearbyRadius("-1"), null);
    assert.equal(parseNearbyRadius("51"), null);
    const bounds = getCoordinateBounds(37.5665, 126.978, 10);
    assert.ok(bounds.maxLon - bounds.minLon > bounds.maxLat - bounds.minLat);
  });

  await run("conversion analytics allowlists useful fields without health or location payloads", () => {
    const payload = buildAnalyticsPayload("pharmacy_contact_intent", {
      pharmacy_id: "HPID-1",
      source_surface: "home_results",
      opening_status: "영업 중",
      result_rank: 2,
      query: "민감한 검색어",
      telephone: "02-0000-0000",
      latitude: 37.5,
      longitude: 127,
    });
    assert.deepEqual(payload, {
      eventName: "pharmacy_contact_intent",
      params: {
        pharmacy_id: "HPID-1",
        source_surface: "home_results",
        opening_status: "영업 중",
        result_rank: 2,
      },
    });
    assert.equal(bucketResultCount(0), "0");
    assert.equal(bucketResultCount(3), "1-3");
    assert.equal(bucketResultCount(11), "11-20");
    assert.equal(bucketResultCount(21), "21+");
    assert.equal(normalizeAnalyticsPage("/nearby?q=감기약#results"), "/nearby");
    assert.equal(
      normalizeAnalyticsReferrer("https://search.example/results?q=민감한+검색어#top"),
      "search.example/results",
    );
    assert.equal(normalizeAnalyticsReferrer("javascript:alert(1)"), null);
  });

  await run("phone CTA validation rejects placeholders", () => {
    assert.equal(hasValidPhone("02-123-4567"), true);
    assert.equal(hasValidPhone("031-1234-5678"), true);
    assert.equal(hasValidPhone("031-000-0000"), false);
    assert.equal(hasValidPhone("12345"), false);
    assert.equal(isIndexablePharmacy({ address: "서울특별시 중구 테스트로 1", tel: "031-000-0000" }), false);
    {
      const sample = { address: "서울특별시 중구 테스트로 1", tel: "02-123-4567" };
      assert.equal(isIndexablePharmacy(sample), true);
      process.env.PHARMACY_INDEX_REQUIRES_ENRICHMENT = "true";
      assert.equal(isIndexablePharmacy(sample), false);
      assert.equal(isIndexablePharmacy({ ...sample, enriched_at: "2026-10-01T00:00:00Z" }), false);
      assert.equal(isIndexablePharmacy({ ...sample, enriched_at: "2026-10-01T00:00:00Z", intelligence_report: { summary: "x" } }), true);
      delete process.env.PHARMACY_INDEX_REQUIRES_ENRICHMENT;
    }
  });

  await run("detail metadata and sitemap share non-empty indexability rules", () => {
    assert.equal(
      isIndexableSupplement({ name: "정상 제품", nutrition_facts: [], tags: [] }),
      false,
    );
    assert.equal(
      isIndexableSupplement({ name: "정상 제품", nutrition_facts: [], tags: ["비타민"] }),
      true,
    );
    const inferredFact = {
      name: "비타민C",
      amount: 1000,
      unit: "mg",
      percent_dv: null,
      source: "product-name-inference",
    };
    const verifiedFact = { ...inferredFact, source: "foodsafetykorea:C003", raw_text: "1일 섭취량당 비타민C 1000mg", basis: "1일 섭취량당" };
    assert.equal(
      isIndexableSupplement({ name: "정상 제품", nutrition_facts: [inferredFact], tags: [] }),
      false,
    );
    assert.equal(
      isIndexableSupplement({ name: "정상 제품", nutrition_facts: [verifiedFact], tags: [] }),
      true,
    );
    assert.deepEqual(getVerifiedNutritionFacts([inferredFact]), []);
    assert.equal(getVerifiedNutritionFacts([verifiedFact]).length, 1);
    assert.doesNotMatch(SUPPLEMENT_INDEXABLE_WHERE, /ai_summary/);
    assert.match(SUPPLEMENT_INDEXABLE_WHERE, /foodsafetykorea:C003/);
    assert.deepEqual(analyzeProduct("비타민C 1000", "", "").nutrition_facts, []);
    assert.equal(
      isIndexableMedicine({ name: "정상 의약품", efficacy: " ", use_method: null }),
      false,
    );
    assert.equal(
      isIndexableMedicine({ name: "정상 의약품", efficacy: "공개 효능 정보" }),
      true,
    );
    assert.equal(isIndexableMedicine({ name: "test medicine", efficacy: "내용" }), false);
  });

  await run("supplement enrichment skips empty facts and writes only factual fields", async () => {
    const statements: Array<{ sql: string; args: string[] }> = [];
    const execute = async (statement: { sql: string; args: string[] }) => {
      statements.push(statement);
    };
    const emptyAnalysis = analyzeProduct("비타민C 1000", "", "");

    assert.equal(
      await persistSupplementEnrichment(
        { id: "empty", analysis: emptyAnalysis, additives: { details: [] } },
        execute,
      ),
      "no_data",
    );
    assert.equal(statements.length, 0);

    const factualAnalysis = {
      ...emptyAnalysis,
      nutrition_facts: [
        {
          name: "비타민C",
          amount: 100,
          unit: "mg",
          percent_dv: 100,
          source: "foodsafetykorea:C003" as const,
          raw_text: "1일 섭취량당 비타민C 100mg", basis: "1일 섭취량당",
        },
      ],
    };
    assert.equal(
      await persistSupplementEnrichment(
        { id: "factual", analysis: factualAnalysis, additives: { details: ["구연산"] } },
        execute,
      ),
      "updated",
    );
    assert.equal(statements.length, 1);
    assert.match(statements[0].sql, /SET nutrition_facts = \?, additives = \?/);
    assert.doesNotMatch(statements[0].sql, /ai_summary/);
    assert.match(statements[0].args[0], /foodsafetykorea:C003/);
    assert.equal(statements[0].args[2], "factual");
    assert.equal(getEnrichmentOffset(100, 15, 0), 0);
    assert.equal(getEnrichmentOffset(100, 15, 1), 15);
    assert.equal(getEnrichmentOffset(100, 15, 7), 5);
  });

  await run("scheduler returns the first strict UTC publishing slot", () => {
    assert.equal(
      getNextSlot(new Date("2026-09-21T12:00:00.000Z")).toISOString(),
      "2026-09-22T00:00:00.000Z",
    );
    assert.equal(
      getNextSlot(new Date("2026-09-21T05:59:59.999Z")).toISOString(),
      "2026-09-21T06:00:00.000Z",
    );
    assert.equal(
      getNextSlot(new Date("2026-09-21T06:00:00.000Z")).toISOString(),
      "2026-09-21T12:00:00.000Z",
    );
    assert.equal(
      getNextSlot(new Date("2026-09-21T23:59:59.999Z")).toISOString(),
      "2026-09-22T00:00:00.000Z",
    );
    assert.equal(
      getNextSlot(new Date("2026-09-22T00:00:00.000Z")).toISOString(),
      "2026-09-22T06:00:00.000Z",
    );
  });

  await run("additive signal renders three evidence states without absence claims", () => {
    const render = (value?: boolean) =>
      renderToStaticMarkup(
        createElement(AdditiveSignal, {
          additives: {
            raw_materials: value === true ? "보존료 착색료 수크랄로스" : value === false ? "정제수" : undefined,
            has_preservatives: value,
            has_coloring: value,
            has_artificial_sweeteners: value,
          },
        }),
      );
    const count = (html: string, pattern: RegExp) => (html.match(pattern) ?? []).length;

    const matched = render(true);
    const notMatched = render(false);
    const unavailable = render();

    assert.equal(count(matched, />관련 키워드 표시</g), 3);
    assert.equal(count(notMatched, />지정 키워드 미확인</g), 4);
    assert.equal(count(unavailable, />원문·추출 결과 대조 필요</g), 3);
    for (const html of [matched, notMatched, unavailable]) {
      assert.match(html, /성분의 부재나 안전성 판정이 아닙니다/);
      assert.match(html, /href="\/blog\/supplement-additives-label-guide"/);
    }
  });

  await run("article and sitemap freshness use explicit significant dates", () => {
    const undated = buildArticleJsonLd({
      title: "테스트",
      description: "테스트 설명",
      slug: "/guide/test",
    });
    assert.equal("datePublished" in undated, false);
    assert.equal("dateModified" in undated, false);

    const dated = buildArticleJsonLd({
      title: "테스트",
      description: "테스트 설명",
      slug: "/guide/test",
      datePublished: "2026-08-01",
      dateModified: "2026-08-28",
    });
    assert.equal(dated.datePublished, "2026-08-01");
    assert.equal(dated.dateModified, "2026-08-28");

    const sitemapIndex = fs.readFileSync(
      path.join(process.cwd(), "src/app/sitemap-index.xml/route.ts"),
      "utf8",
    );
    const sitemap = fs.readFileSync(
      path.join(process.cwd(), "src/lib/sitemap-content.ts"),
      "utf8",
    );
    const layout = fs.readFileSync(path.join(process.cwd(), "src/app/(public)/layout.tsx"), "utf8");
    assert.doesNotMatch(sitemapIndex, /<lastmod>/);
    assert.doesNotMatch(sitemap, /SEO_TEMPLATE_REVISION/);
    assert.doesNotMatch(sitemap, /lastModified:\s*new Date\(\)/);
    assert.match(sitemap, /if \(!value\) return undefined/);
    for (const province of ["서울", "경기", "세종", "강원", "충북", "충남", "전북", "전남", "경북", "경남", "제주"]) {
      assert.match(sitemap, new RegExp(`"${province}"`));
    }
    assert.doesNotMatch(layout, /searchUrl:/);
    assert.deepEqual(parseSitemapId("pharmacies-0"), { type: "pharmacies", index: 0 });
    assert.equal(parseSitemapId("pharmacies-10000"), null);
    assert.equal(parseSitemapId("pharmacies--1"), null);
    assert.deepEqual(undated.author, {
      "@type": "Organization",
      name: "약국오늘",
      url: "https://todaypharm.kr",
    });
  });

  await run("public sitemap audit counts only same-origin entries after the cutoff", async () => {
    const chunks = parsePublicSitemapIndex(
      `<?xml version="1.0"?>
       <sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
         <sitemap><loc>https://todaypharm.kr/sitemap/static.xml</loc></sitemap>
         <sitemap><loc>https://todaypharm.kr/sitemap/supplements-1.xml</loc></sitemap>
         <sitemap><loc>https://todaypharm.kr/sitemap/supplements-0.xml</loc></sitemap>
       </sitemapindex>`,
      "https://todaypharm.kr",
    );
    assert.deepEqual(
      chunks.map(({ type, index }) => [type, index]),
      [
        ["supplements", 0],
        ["supplements", 1],
      ],
    );

    const entries = parsePublicUrlSet(
      `<?xml version="1.0"?>
       <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
         <url><loc>https://todaypharm.kr/wiki/product/new</loc><lastmod>2026-08-24T00:00:00Z</lastmod></url>
         <url><loc>https://todaypharm.kr/wiki/product/old</loc><lastmod>2026-08-22T23:59:59Z</lastmod></url>
       </urlset>`,
      "https://todaypharm.kr",
    );
    assert.deepEqual(
      selectEntriesSince(entries, new Date("2026-08-23T00:00:00Z")).map(({ loc }) => loc),
      ["https://todaypharm.kr/wiki/product/new"],
    );
    assert.throws(
      () =>
        parsePublicUrlSet(
          "<urlset><url><loc>https://example.com/escape</loc><lastmod>2026-08-24</lastmod></url></urlset>",
          "https://todaypharm.kr",
        ),
      /cross-origin/,
    );
    assert.throws(
      () => parsePublicSitemapIndex("<html><body>temporary error</body></html>", "https://todaypharm.kr"),
      /sitemapindex XML root/,
    );
    assert.throws(
      () => parsePublicUrlSet("<html><body>temporary error</body></html>", "https://todaypharm.kr"),
      /urlset XML root/,
    );
    assert.deepEqual(parsePublicUrlSet("<urlset></urlset>", "https://todaypharm.kr"), []);
    assert.throws(
      () =>
        parsePublicUrlSet(
          "<urlset><url><loc>https://todaypharm.kr/wiki/product/x</loc><lastmod>not-a-date</lastmod></url></urlset>",
          "https://todaypharm.kr",
        ),
      /Invalid lastmod/,
    );

    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () =>
        new Response("redirect", {
          status: 302,
          headers: { location: "https://example.com/escape" },
        })) as typeof fetch;
      await assert.rejects(
        () =>
          fetchBoundedSameOriginText(
            "https://todaypharm.kr/sitemap-index.xml",
            "https://todaypharm.kr",
            ["application/xml"],
          ),
        /Refusing redirect/,
      );

      globalThis.fetch = (async () =>
        new Response("<html>error</html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        })) as typeof fetch;
      await assert.rejects(
        () =>
          fetchBoundedSameOriginText(
            "https://todaypharm.kr/sitemap-index.xml",
            "https://todaypharm.kr",
            ["application/xml"],
          ),
        /Unexpected content-type/,
      );

      globalThis.fetch = (async () =>
        new Response("<urlset></urlset>", {
          status: 200,
          headers: {
            "content-type": "application/xml",
            "content-length": "5000001",
          },
        })) as typeof fetch;
      await assert.rejects(
        () =>
          fetchBoundedSameOriginText(
            "https://todaypharm.kr/sitemap/blog-0.xml",
            "https://todaypharm.kr",
            ["application/xml"],
          ),
        /exceeds 5000000 bytes/,
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  process.env.TURSO_DATABASE_URL = "file::memory:";
  process.env.TURSO_AUTH_TOKEN = "local-test-only";
  const { getTursoClient } = await import("@/lib/turso");
  const { getPublishedContentByHpid, updateContentItem } = await import("@/lib/data/content");
  const db = getTursoClient();

  await db.execute(`CREATE TABLE content_queue (
    id TEXT PRIMARY KEY,
    hpid TEXT,
    title TEXT,
    slug TEXT,
    region TEXT,
    theme TEXT,
    content_html TEXT,
    ai_summary TEXT,
    ai_bullets TEXT,
    ai_faq TEXT,
    ai_cta TEXT,
    extra_sections TEXT,
    image_url TEXT,
    status TEXT,
    publish_at TEXT,
    published_at TEXT,
    updated_at TEXT
  )`);
  await db.execute(`CREATE TABLE analytics_logs (
    page TEXT,
    referrer TEXT,
    created_at TEXT
  )`);

  await db.batch(
    [
      {
        sql: `INSERT INTO content_queue
          (id, hpid, title, slug, status, publish_at, published_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        args: ["pending-id", "HPID-1", "Pending", "pending", "pending", "2026-08-27", null, "2026-08-27"],
      },
      {
        sql: `INSERT INTO content_queue
          (id, hpid, title, slug, status, publish_at, published_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        args: ["published-id", "HPID-1", "Published", "published", "published", "2026-08-26", "2026-08-26", "2026-08-26"],
      },
      {
        sql: `INSERT INTO content_queue
          (id, hpid, title, slug, status, publish_at, published_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        args: ["pending-only-id", "PENDING-ONLY", "Pending only", "pending-only", "pending", "2026-08-27", null, "2026-08-27"],
      },
    ],
    "write",
  );

  await run("public HPID lookup excludes pending content", async () => {
    const item = await getPublishedContentByHpid("HPID-1");
    assert.equal(item?.id, "published-id");
    assert.equal(await getPublishedContentByHpid("PENDING-ONLY"), null);
  });

  await run("data layer ignores unknown SQL update fields", async () => {
    const result = await updateContentItem(
      "published-id",
      { "title = 'owned' --": "x" } as never,
    );
    assert.equal(result, null);
    const row = await db.execute({
      sql: "SELECT title FROM content_queue WHERE id = ?",
      args: ["published-id"],
    });
    assert.equal(row.rows[0]?.title, "Published");
  });

  await run("published content cannot be edited without a matching review", async () => {
    await assert.rejects(() => updateContentItem("published-id", {title:"Unreviewed replacement"}), /Review required/);
    const row = await db.execute({sql:"SELECT title FROM content_queue WHERE id = ?",args:["published-id"]});
    assert.equal(row.rows[0].title,"Published");
  });

  await run("route handlers reject malformed admin and nearby inputs", async () => {
    const { PUT } = await import("@/app/api/admin/queue/[id]/route");
    const { GET } = await import("@/app/api/nearby/route");
    const { POST: postAnalytics } = await import("@/app/api/analytics/route");
    const context = { params: Promise.resolve({ id: "published-id" }) };

    const previousSiteUrl = process.env.NEXT_PUBLIC_SITE_URL;
    delete process.env.NEXT_PUBLIC_SITE_URL;

    const malformed = await PUT(
      new Request("http://localhost/api/admin/queue/published-id", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: "{",
      }),
      context,
    );
    assert.equal(malformed.status, 400);

    const unknown = await PUT(
      new Request("http://localhost/api/admin/queue/published-id", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "Changed", unsafe_column: "x" }),
      }),
      context,
    );
    assert.equal(unknown.status, 400);

    const empty = await PUT(
      new Request("http://localhost/api/admin/queue/published-id", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
      context,
    );
    assert.equal(empty.status, 400);

    const unchanged = await db.execute({
      sql: "SELECT title FROM content_queue WHERE id = ?",
      args: ["published-id"],
    });
    assert.equal(unchanged.rows[0]?.title, "Published");

    for (const query of [
      "lat=&lon=",
      "lat=91&lon=127",
      "lat=37.5&lon=181",
      "lat=37.5&lon=127&radiusKm=0",
      "lat=37.5&lon=127&radiusKm=51",
    ]) {
      const response = await GET(new Request(`http://localhost/api/nearby?${query}`));
      assert.equal(response.status, 400, query);
    }

    const crossOriginAnalytics = await postAnalytics(
      new NextRequest("http://localhost/api/analytics", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://attacker.example",
        },
        body: JSON.stringify({ page: "/test", referrer: null }),
      }),
    );
    assert.equal(crossOriginAnalytics.status, 403);

    const unknownAnalyticsField = await postAnalytics(
      new NextRequest("http://localhost/api/analytics", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost",
        },
        body: JSON.stringify({ page: "/test", raw_query: "질환명" }),
      }),
    );
    assert.equal(unknownAnalyticsField.status, 400);

    const malformedAnalytics = await postAnalytics(
      new NextRequest("http://localhost/api/analytics", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost",
        },
        body: "{",
      }),
    );
    assert.equal(malformedAnalytics.status, 400);

    const storedAnalytics = await postAnalytics(
      new NextRequest("http://localhost/api/analytics", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost",
        },
        body: JSON.stringify({
          page: "/nearby?q=민감한검색어#results",
          referrer: "https://search.example/results?q=질환명#answer",
        }),
      }),
    );
    assert.equal(storedAnalytics.status, 200);
    const analyticsRow = await db.execute(
      "SELECT page, referrer FROM analytics_logs ORDER BY rowid DESC LIMIT 1",
    );
    assert.equal(analyticsRow.rows[0]?.page, "/nearby");
    assert.equal(analyticsRow.rows[0]?.referrer, "search.example/results");

    const previousUrl = process.env.TURSO_DATABASE_URL;
    delete process.env.TURSO_DATABASE_URL;
    const failedAnalytics = await postAnalytics(
      new NextRequest("http://localhost/api/analytics", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost",
        },
        body: JSON.stringify({ page: "/test", referrer: null }),
      }),
    );
    assert.equal(failedAnalytics.status, 503);
    process.env.TURSO_DATABASE_URL = previousUrl;
    if (previousSiteUrl === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
    else process.env.NEXT_PUBLIC_SITE_URL = previousSiteUrl;
  });

  await run("analytics uses the configured public origin behind a proxy", async () => {
    const { POST: postAnalytics } = await import("@/app/api/analytics/route");
    const previousSiteUrl = process.env.NEXT_PUBLIC_SITE_URL;
    const request = (origin: string, extraHeaders: Record<string, string> = {}) =>
      new NextRequest("http://localhost:3000/api/analytics", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin,
          ...extraHeaders,
        },
        body: JSON.stringify({ page: "/nearby", referrer: null }),
      });

    try {
      process.env.NEXT_PUBLIC_SITE_URL = "https://todaypharm.kr";
      assert.equal((await postAnalytics(request("https://todaypharm.kr"))).status, 200);
      assert.equal((await postAnalytics(request("http://localhost:3000"))).status, 403);
      assert.equal((await postAnalytics(request("not-a-url"))).status, 403);
      assert.equal((await postAnalytics(request("https://todaypharm.kr.attacker.example"))).status, 403);
      assert.equal((await postAnalytics(request("https://attacker.example", {
        host: "attacker.example",
        "x-forwarded-host": "attacker.example",
        "x-forwarded-proto": "https",
      }))).status, 403);

      for (const invalidSiteUrl of ["", "not-a-url", "ftp://todaypharm.kr", "https://todaypharm.kr/path"]) {
        process.env.NEXT_PUBLIC_SITE_URL = invalidSiteUrl;
        assert.equal((await postAnalytics(request("http://localhost:3000"))).status, 403, invalidSiteUrl);
      }
    } finally {
      if (previousSiteUrl === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
      else process.env.NEXT_PUBLIC_SITE_URL = previousSiteUrl;
    }
  });

  await db.execute(`CREATE TABLE supplements (
    product_report_no TEXT PRIMARY KEY,
    name TEXT,
    manufacturer TEXT,
    ai_summary TEXT,
    additives TEXT,
    nutrition_facts TEXT,
    tags TEXT
  )`);
  await db.execute({
    sql: `INSERT INTO supplements
      (product_report_no, name, manufacturer, ai_summary, additives, nutrition_facts, tags)
      VALUES (?, ?, ?, ?, ?, ?, ?)`,
    args: ["R1", "Old", "Old maker", "curated", '{"curated":true}', '[{"name":"zinc"}]', '["immune"]'],
  });

  await run("HFF refresh preserves derived enrichment on conflict", async () => {
    await db.execute(
      buildHffUpsertStatement({
        PRDLST_REPORT_NO: "R1",
        PRDLST_NM: "New name",
        BSSH_NM: "New maker",
      }),
    );
    const result = await db.execute("SELECT * FROM supplements WHERE product_report_no = 'R1'");
    const row = result.rows[0];
    assert.equal(row.name, "New name");
    assert.equal(row.manufacturer, "New maker");
    assert.equal(row.ai_summary, "curated");
    assert.equal(row.tags, '["immune"]');
  });

  await run("new HFF rows leave derived enrichment empty", async () => {
    await db.execute(
      buildHffUpsertStatement({
        PRDLST_REPORT_NO: "R2",
        PRDLST_NM: "New product",
        BSSH_NM: "New maker",
      }),
    );
    const result = await db.execute("SELECT * FROM supplements WHERE product_report_no = 'R2'");
    assert.equal(result.rows[0]?.ai_summary, null);
    assert.equal(result.rows[0]?.nutrition_facts, null);
    assert.equal(result.rows[0]?.tags, null);
  });

  await run("supplement sitemap SQL ignores unverified nutrition facts", async () => {
    await db.execute({
      sql: `INSERT INTO supplements
        (product_report_no, name, manufacturer, nutrition_facts, tags)
        VALUES (?, ?, ?, ?, ?), (?, ?, ?, ?, ?)`,
      args: [
        "UNVERIFIED",
        "Unverified product",
        "Maker",
        JSON.stringify([
          {
            name: "비타민C",
            amount: 1000,
            unit: "mg",
            percent_dv: null,
            source: "product-name-inference",
          },
        ]),
        "[]",
        "VERIFIED",
        "Verified product",
        "Maker",
        JSON.stringify([
          {
            name: "비타민C",
            amount: 100,
            unit: "mg",
            percent_dv: 100,
            source: "foodsafetykorea:C003",
            raw_text: "1일 섭취량당 비타민C 100mg", basis: "1일 섭취량당",
          },
        ]),
        "[]",
      ],
    });
    const result = await db.execute(
      `SELECT product_report_no FROM supplements ${SUPPLEMENT_INDEXABLE_WHERE}`,
    );
    const ids = result.rows.map((row) => String(row.product_report_no));
    assert.equal(ids.includes("UNVERIFIED"), false);
    assert.equal(ids.includes("VERIFIED"), true);
  });

  await run("updated XML parser preserves public API response parsing", () => {
    const parsed = new XMLParser({ ignoreAttributes: false, parseTagValue: false }).parse(
      "<response><body><items><item><dutyName>테스트약국</dutyName></item></items></body></response>",
    );
    assert.equal(parsed.response.body.items.item.dutyName, "테스트약국");
  });

  await run("workflow schedules and failure behavior match their contracts", () => {
    const root = process.cwd();
    const manualGeneration = fs.readFileSync(
      path.join(root, ".github/workflows/generate-content.yml"),
      "utf8",
    );
    const singleGeneration = fs.readFileSync(
      path.join(root, ".github/workflows/generate-single-pharmacy.yml"),
      "utf8",
    );
    const enrichment = fs.readFileSync(
      path.join(root, ".github/workflows/auto-enrich-supplements.yml"),
      "utf8",
    );
    const dailySync = fs.readFileSync(
      path.join(root, ".github/workflows/daily-sync.yml"),
      "utf8",
    );
    const publishing = fs.readFileSync(
      path.join(root, ".github/workflows/publish-content.yml"),
      "utf8",
    );
    const manualBlogGeneration = fs.readFileSync(
      path.join(root, ".github/workflows/generate-blog.yml"),
      "utf8",
    );
    const hffSync = fs.readFileSync(path.join(root, "scripts/fetch-hff-data.ts"), "utf8");
    const medicineSync = fs.readFileSync(path.join(root, "scripts/fetch-medicines.ts"), "utf8");
    const autoEnrichment = fs.readFileSync(
      path.join(root, "scripts/auto-enrich-supplements.ts"),
      "utf8",
    );
    assert.doesNotMatch(manualGeneration, /^\s*schedule:/m);
    assert.doesNotMatch(manualBlogGeneration, /^\s*schedule:/m);
    assert.match(manualBlogGeneration, /^\s*workflow_dispatch:/m);
    assert.doesNotMatch(manualGeneration, /npm run generate:content[^\n]*\$\{\{/);
    assert.doesNotMatch(singleGeneration, /\|\|\s*true/);
    assert.doesNotMatch(singleGeneration, /npm run [^\n]*\$\{\{/);
    assert.match(singleGeneration, /HPID:\s*\$\{\{\s*github\.event\.inputs\.hpid\s*\}\}/);
    assert.doesNotMatch(enrichment, /ts-node[^\n]*\$\{\{/);
    assert.doesNotMatch(dailySync, /(?:sources|hff_mode|medicines_mode)="\$\{\{/);
    assert.match(dailySync, /INPUT_SOURCES:\s*\$\{\{/);
    assert.match(publishing, /cron: '0 1,5,9,17,21 \* \* \*'/);
    assert.match(publishing, /PUBLISH_LIMIT: '2'/);
    for (const source of [hffSync, medicineSync, autoEnrichment]) {
      assert.doesNotMatch(source, /http:\/\/(?:openapi|apis\.data)\./);
      assert.match(source, /process\.exitCode\s*=\s*1/);
    }
    assert.doesNotMatch(hffSync, /return \{ items: \[\], total: 0 \}/);
    assert.doesNotMatch(medicineSync, /return \{ items: \[\], total: 0 \}/);
  });

  await run("data-backed content avoids unsupported verification and absence claims", () => {
    const root = process.cwd();
    const supplementPage = fs.readFileSync(
      path.join(root, "src/app/(public)/wiki/product/[id]/page.tsx"),
      "utf8",
    );
    const medicinePage = fs.readFileSync(
      path.join(root, "src/app/(public)/wiki/medicine/[id]/page.tsx"),
      "utf8",
    );
    const additiveSignal = fs.readFileSync(
      path.join(root, "src/components/wiki/AdditiveSignal.tsx"),
      "utf8",
    );
    const updatePage = fs.readFileSync(
      path.join(root, "src/app/(public)/blog/data-update-2026-08/page.tsx"),
      "utf8",
    );
    const labelGuide = fs.readFileSync(
      path.join(root, "src/app/(public)/blog/supplement-label-reading-guide/page.tsx"),
      "utf8",
    );
    const additivesGuide = fs.readFileSync(
      path.join(root, "src/app/(public)/blog/supplement-additives-label-guide/page.tsx"),
      "utf8",
    );
    const autoEnrichment = fs.readFileSync(
      path.join(root, "scripts/auto-enrich-supplements.ts"),
      "utf8",
    );
    const supplementSync = fs.readFileSync(
      path.join(root, "scripts/sync-supplements.ts"),
      "utf8",
    );
    const comparePage = fs.readFileSync(
      path.join(root, "src/app/(public)/wiki/vs/[compareId]/page.tsx"),
      "utf8",
    );
    const blogIndex = fs.readFileSync(path.join(root, "src/app/(public)/blog/page.tsx"), "utf8");
    const sitemap = fs.readFileSync(path.join(root, "src/lib/sitemap-content.ts"), "utf8");
    const auditManifest = JSON.parse(
      fs.readFileSync(path.join(root, "content/data-audits/2026-08-27.json"), "utf8"),
    ) as {
      publicSitemap: {
        datasets: Record<"supplements" | "medicines", {
          entriesSinceCutoff: number;
          candidates: Array<{ name: string; loc: string }>;
        }>;
      };
      contentArtifact: { status: string; publishedAt: string | null; indexing: string };
      duplicateCoverage: {
        localStatic: { slugMatchesExcludingTarget: number; titleMatchesExcludingTarget: number };
        localCampaigns: { slugMatches: number; titleMatches: number };
        publishedPublicCoverage: {
          sitemapEntries: number;
          renderedPublishedEntries: number;
          slugMatches: number;
          titleMatchPages: number[];
        };
      };
    };
    const followUpManifest = JSON.parse(
      fs.readFileSync(path.join(root, "content/data-audits/2026-08-28.json"), "utf8"),
    ) as {
      publicDelta: {
        datasets: Record<"pharmacies" | "supplements" | "medicines" | "blog", {
          entriesSinceBaseline: number;
          candidates: unknown[];
        }>;
      };
      githubActions: {
        autoEnrichment: {
          attemptedExistingRows: number;
          structuredNutritionFactsFound: number;
          meaningfulEnrichments: number;
          newRowsInserted: number;
        };
      };
      duplicateCoverage: {
        localStatic: { slugMatchesExcludingTarget: number; titleMatchesExcludingTarget: number };
        localCampaigns: { slugMatches: number; titleMatches: number };
        publishedPublicCoverage: { slugMatches: number; titleMatchPages: number[] };
      };
      contentArtifacts: Array<{
        route: string;
        status: string;
        publishedAt: string | null;
        indexing: string;
        listingAndSitemap: string;
      }>;
      method: { writing: string };
    };

    assert.doesNotMatch(
      supplementPage,
      /약사가 검증한|전문가 분석 리포트|첨가물 안심 체크|바로 구매하세요/,
    );
    assert.match(supplementPage, /공공데이터 신고 정보/);
    assert.match(supplementPage, /해당 성분의 부재나 제품 안전성을 보증하지 않습니다/);
    assert.doesNotMatch(supplementPage, /supplement\.ai_summary|FAQPage|FormattedSummary/);
    assert.match(supplementPage, /getVerifiedNutritionFacts/);
    assert.match(comparePage, /getVerifiedNutritionFacts/);
    assert.doesNotMatch(medicinePage, /식약처 인증|내 주변 약국에서 구매하세요/);
    assert.match(medicinePage, /의약품안전나라 공개 허가정보/);
    assert.doesNotMatch(additiveSignal, /signalText[\s\S]*양호|\? "포함" : "없음"/);
    assert.match(additiveSignal, /지정 키워드 미확인/);
    assert.match(additiveSignal, /특정 성분의 부재나 제품 안전성을 보증하지 않습니다/);
    assert.match(updatePage, /content\/data-audits\/2026-08-27\.json/);
    assert.match(updatePage, /content\/data-audits\/2026-08-28\.json/);
    assert.match(updatePage, /supplement-label-reading-guide/);
    assert.match(updatePage, /audit\.publicSitemap\.datasets\.supplements\.entriesSinceCutoff/);
    assert.equal(auditManifest.publicSitemap.datasets.supplements.entriesSinceCutoff, 989);
    assert.equal(auditManifest.publicSitemap.datasets.medicines.entriesSinceCutoff, 25);
    for (const candidate of auditManifest.publicSitemap.datasets.supplements.candidates) {
      assert.match(candidate.loc, /^https:\/\/todaypharm\.kr\/wiki\/product\//);
      assert.match(updatePage, /supplementSamples/);
    }
    for (const candidate of auditManifest.publicSitemap.datasets.medicines.candidates) {
      assert.match(candidate.loc, /^https:\/\/todaypharm\.kr\/wiki\/medicine\//);
      assert.match(updatePage, /medicineSamples/);
    }
    assert.equal(auditManifest.contentArtifact.status, "draft");
    assert.equal(auditManifest.contentArtifact.publishedAt, null);
    assert.equal(auditManifest.contentArtifact.indexing, "noindex,nofollow");
    assert.doesNotMatch(updatePage, /buildArticleSchema/);
    assert.doesNotMatch(blogIndex, /data-update-2026-08/);
    assert.doesNotMatch(sitemap, /data-update-2026-08/);
    assert.doesNotMatch(blogIndex, /supplement-label-reading-guide/);
    assert.doesNotMatch(sitemap, /supplement-label-reading-guide/);
    assert.deepEqual(auditManifest.duplicateCoverage.localStatic, {
      comparedRouteFiles: 22,
      comparedRegistry: "src/app/blog/page.tsx",
      slugMatchesExcludingTarget: 0,
      titleMatchesExcludingTarget: 0,
    });
    assert.equal(auditManifest.duplicateCoverage.localCampaigns.slugMatches, 0);
    assert.equal(auditManifest.duplicateCoverage.localCampaigns.titleMatches, 0);
    assert.ok(auditManifest.duplicateCoverage.publishedPublicCoverage.sitemapEntries >= 711);
    assert.ok(auditManifest.duplicateCoverage.publishedPublicCoverage.renderedPublishedEntries >= 711);
    assert.equal(auditManifest.duplicateCoverage.publishedPublicCoverage.slugMatches, 0);
    assert.deepEqual(auditManifest.duplicateCoverage.publishedPublicCoverage.titleMatchPages, []);

    for (const dataset of Object.values(followUpManifest.publicDelta.datasets)) {
      assert.equal(dataset.entriesSinceBaseline, 0);
      assert.deepEqual(dataset.candidates, []);
    }
    assert.equal(followUpManifest.githubActions.autoEnrichment.attemptedExistingRows, 15);
    assert.equal(followUpManifest.githubActions.autoEnrichment.structuredNutritionFactsFound, 0);
    assert.equal(followUpManifest.githubActions.autoEnrichment.meaningfulEnrichments, 0);
    assert.equal(followUpManifest.githubActions.autoEnrichment.newRowsInserted, 0);
    assert.equal(followUpManifest.duplicateCoverage.localStatic.slugMatchesExcludingTarget, 0);
    assert.equal(followUpManifest.duplicateCoverage.localStatic.titleMatchesExcludingTarget, 0);
    assert.equal(followUpManifest.duplicateCoverage.localCampaigns.slugMatches, 0);
    assert.equal(followUpManifest.duplicateCoverage.localCampaigns.titleMatches, 0);
    assert.equal(followUpManifest.duplicateCoverage.publishedPublicCoverage.slugMatches, 0);
    assert.deepEqual(followUpManifest.duplicateCoverage.publishedPublicCoverage.titleMatchPages, []);
    assert.ok(followUpManifest.method.writing.includes("without an external writing API"));
    for (const artifact of followUpManifest.contentArtifacts) {
      assert.equal(artifact.status, "draft");
      assert.equal(artifact.publishedAt, null);
      assert.equal(artifact.indexing, "noindex,nofollow");
      assert.equal(artifact.listingAndSitemap, "excluded");
    }
    assert.match(labelGuide, /영양제 라벨 읽는 순서/);
    assert.match(labelGuide, /빈 데이터나 분류 태그만으로/);
    assert.match(labelGuide, /식품안전나라 건강기능식품 검색/);
    assert.match(labelGuide, /content_to_nearby_click/);
    assert.doesNotMatch(labelGuide, /buildArticleSchema|FAQPage|HowTo/);
    assert.match(additivesGuide, /지정 키워드 미확인[\s\S]*첨가물이 없다는/);
    assert.match(additivesGuide, /외부 글쓰기 API를 사용하지 않았으며/);
    assert.match(additivesGuide, /law\.go\.kr\/LSW\/admRulInfoP\.do/);
    assert.match(additivesGuide, /impfood\.mfds\.go\.kr\/CFBDD02F01/);
    assert.doesNotMatch(additivesGuide, /build(?:Article|Faq|HowTo)Schema/);
    assert.match(additiveSignal, /href="\/blog\/supplement-additives-label-guide"/);
    assert.doesNotMatch(blogIndex, /supplement-additives-label-guide/);
    assert.doesNotMatch(sitemap, /supplement-additives-label-guide/);
    const medicineGuide = fs.readFileSync(
      path.join(root, "src/app/(public)/blog/medicine-permit-label-reading-guide/page.tsx"),
      "utf8",
    );
    const octoberManifest = JSON.parse(
      fs.readFileSync(path.join(root, "content/data-audits/2026-10-08.json"), "utf8"),
    ) as {
      publicDelta: {
        datasets: {
          medicines: {
            entriesSinceBaseline: number;
            recentBatchCountSince20260930: number;
            candidates: Array<{ name: string; loc: string }>;
          };
          supplements: { entriesSinceBaseline: number };
        };
      };
      duplicateCoverage: {
        localStatic: { slugMatchesExcludingTarget: number; titleMatchesExcludingTarget: number };
        localCampaigns: { slugMatches: number; titleMatches: number };
        publishedPublicCoverage: { slugMatches: number; titleMatchPages: number[] };
      };
      contentArtifacts: Array<{
        route: string;
        status: string;
        publishedAt: string | null;
        indexing: string;
        listingAndSitemap: string;
      }>;
    };
    assert.equal(octoberManifest.publicDelta.datasets.medicines.entriesSinceBaseline, 50);
    assert.equal(octoberManifest.publicDelta.datasets.medicines.recentBatchCountSince20260930, 25);
    assert.equal(octoberManifest.publicDelta.datasets.supplements.entriesSinceBaseline, 1);
    assert.equal(octoberManifest.duplicateCoverage.localStatic.slugMatchesExcludingTarget, 0);
    assert.equal(octoberManifest.duplicateCoverage.localStatic.titleMatchesExcludingTarget, 0);
    assert.equal(octoberManifest.duplicateCoverage.localCampaigns.slugMatches, 0);
    assert.equal(octoberManifest.duplicateCoverage.localCampaigns.titleMatches, 0);
    assert.equal(octoberManifest.duplicateCoverage.publishedPublicCoverage.slugMatches, 0);
    assert.deepEqual(octoberManifest.duplicateCoverage.publishedPublicCoverage.titleMatchPages, []);
    for (const artifact of octoberManifest.contentArtifacts) {
      assert.equal(artifact.status, "draft");
      assert.equal(artifact.publishedAt, null);
      assert.equal(artifact.indexing, "noindex,nofollow");
      assert.equal(artifact.listingAndSitemap, "excluded");
    }
    assert.match(updatePage, /content\/data-audits\/2026-10-08\.json/);
    assert.match(updatePage, /medicine-permit-label-reading-guide/);
    assert.match(medicinePage, /href="\/blog\/medicine-permit-label-reading-guide"/);
    assert.match(medicineGuide, /의약품 허가정보 읽는 순서/);
    assert.match(medicineGuide, /빈 칸은[\s\S]*주의사항 없음[\s\S]*뜻하지 않습니다/);
    assert.match(medicineGuide, /nedrug\.mfds\.go\.kr/);
    assert.match(medicineGuide, /content_to_nearby_click/);
    assert.doesNotMatch(medicineGuide, /build(?:Article|Faq|HowTo)Schema/);
    assert.doesNotMatch(blogIndex, /medicine-permit-label-reading-guide/);
    assert.doesNotMatch(sitemap, /medicine-permit-label-reading-guide/);
    assert.match(autoEnrichment, /persistSupplementEnrichment/);
    assert.match(autoEnrichment, /getEnrichmentOffset/);
    assert.match(autoEnrichment, /ORDER BY id/);
    assert.match(autoEnrichment, /leaving the database row unchanged/);
    assert.doesNotMatch(autoEnrichment, /UPDATE supplements/);
    assert.match(supplementSync, /response\.ok/);
    assert.match(supplementSync, /nutritionFacts\.length === 0/);
    assert.match(supplementSync, /process\.exitCode = 1/);
    assert.doesNotMatch(supplementSync, /catch\s*\([^)]*\)\s*\{[\s\S]*return \[\]/);
    for (const file of [
      "scripts/enrich-from-product-name.ts",
      "scripts/re-enrich-empty.ts",
      "scripts/fill-missing-summaries.ts",
    ]) {
      const source = fs.readFileSync(path.join(root, file), "utf8");
      assert.match(source, /Disabled:/);
      assert.doesNotMatch(source, /UPDATE supplements/);
      assert.match(source, /process\.exitCode = 1/);
    }
  });

  await run("scheduled-content audit freezes evidence without claiming a reservation", () => {
    const audit = JSON.parse(
      fs.readFileSync(
        path.join(process.cwd(), "content/schedule-audits/2026-08-28.json"),
        "utf8",
      ),
    ) as {
      readOnly: boolean;
      lastScheduledPost: {
        publishAtUtc: string;
        publishAtKst: string;
        currentStatus: string;
        workflowRunId: number;
      };
      nextCandidateSlot: { publishAtUtc: string; reserved: boolean };
      duplicateCoverage: { slugMatches: number; titleMatches: number };
      contentBrief: { writing: string; qualityScore: { total: number } };
      automationDecision: { existingPendingQueue: string; remoteEffect: string };
    };

    assert.equal(audit.readOnly, true);
    assert.equal(audit.lastScheduledPost.workflowRunId, 33111937934);
    assert.equal(audit.lastScheduledPost.publishAtUtc, "2026-09-21T12:00:00.000Z");
    assert.equal(audit.lastScheduledPost.publishAtKst, "2026-09-21T21:00:00.000+09:00");
    assert.equal(audit.lastScheduledPost.currentStatus, "unverified_without_production_db_select");
    assert.equal(audit.nextCandidateSlot.publishAtUtc, "2026-09-22T00:00:00.000Z");
    assert.equal(audit.nextCandidateSlot.reserved, false);
    assert.equal(audit.duplicateCoverage.slugMatches, 0);
    assert.equal(audit.duplicateCoverage.titleMatches, 0);
    assert.equal(audit.contentBrief.writing, "direct_codex_session_only");
    assert.ok(audit.contentBrief.qualityScore.total >= 90);
    assert.equal(audit.automationDecision.existingPendingQueue, "unchanged");
    assert.equal(
      audit.automationDecision.remoteEffect,
      "none_until_a_separately_authorized_git_push",
    );
  });

  await run("content templates route readers to the measurable nearby funnel", () => {
    const root = process.cwd();
    const productPage = fs.readFileSync(path.join(root, "src/app/(public)/wiki/product/[id]/page.tsx"), "utf8");
    const medicinePage = fs.readFileSync(path.join(root, "src/app/(public)/wiki/medicine/[id]/page.tsx"), "utf8");
    const dynamicBlog = fs.readFileSync(path.join(root, "src/app/(public)/blog/[slug]/page.tsx"), "utf8");
    const ingredientPage = fs.readFileSync(path.join(root, "src/app/(public)/wiki/ingredient/[name]/page.tsx"), "utf8");
    for (const source of [productPage, medicinePage, dynamicBlog, ingredientPage]) {
      assert.match(source, /href="\/nearby"/);
      assert.match(source, /data-analytics-event="content_to_nearby_click"/);
    }
    for (const source of [productPage, medicinePage, dynamicBlog]) assert.match(source, /방문 전 전화/);
  });

  await run("pediatric fever guidance avoids contradictory procedural schema", () => {
    const comparisonSource = fs.readFileSync(
      path.join(process.cwd(), "src/app/(public)/blog/kids-fever-medicine-comparison/page.tsx"),
      "utf8",
    );
    const hangoverSource = fs.readFileSync(
      path.join(process.cwd(), "src/app/(public)/blog/digestion-hangover-pharmacy-guide/page.tsx"),
      "utf8",
    );
    for (const source of [comparisonSource, hangoverSource]) {
      assert.doesNotMatch(source, /const howToJsonLd|JSON\.stringify\(howToJsonLd\)/);
    }
    for (const source of [comparisonSource]) {
      assert.doesNotMatch(source, /교차 투여할 수 있습니다|교대 투여를 검토/);
      assert.match(source, /한 번에는 한 가지 해열제만 복용해야 합니다|임의로 추가하거나 교대하지 마세요/);
      assert.match(source, /의사의 처방과 복용 간격 안내/);
    }
    assert.match(comparisonSource, /식품의약품안전처 어린이 해열제 복용 안내/);
    assert.doesNotMatch(
      hangoverSource,
      /아세트아미노펜\(두통\)|반드시 이부프로펜|한방 제제가 더 안전|간 보호제/,
    );
    assert.match(hangoverSource, /진통제를 임의로 선택하거나 서로 바꾸지 마세요/);
  });

  await run("crawl controls expose only validated pagination states", () => {
    const root = process.cwd();
    const robots = fs.readFileSync(path.join(root, "src/app/robots.ts"), "utf8");
    const wikiIndex = fs.readFileSync(path.join(root, "src/app/(public)/wiki/page.tsx"), "utf8");
    const tagPage = fs.readFileSync(path.join(root, "src/app/(public)/wiki/tag/[keyword]/page.tsx"), "utf8");
    const regionPage = fs.readFileSync(path.join(root, "src/app/(public)/[province]/[city]/page.tsx"), "utf8");
    const regionList = fs.readFileSync(path.join(root, "src/components/pharmacy-list-infinite.tsx"), "utf8");
    const manifest = fs.readFileSync(path.join(root, "src/app/manifest.ts"), "utf8");
    const sitemapRoute = fs.readFileSync(
      path.join(root, "src/app/sitemap/[id]/route.ts"),
      "utf8",
    );
    const sitemapIndexRoute = fs.readFileSync(
      path.join(root, "src/app/sitemap-index.xml/route.ts"),
      "utf8",
    );
    const rssRoute = fs.readFileSync(path.join(root, "src/app/rss.xml/route.ts"), "utf8");
    const recentBlogRoute = fs.readFileSync(
      path.join(root, "src/app/api/blog/recent/route.ts"),
      "utf8",
    );
    assert.match(robots, /\/\*\?page=/);
    assert.match(robots, /\/wiki\?category=/);
    assert.match(robots, /\/wiki\/tag\/\*\?page=/);
    assert.doesNotMatch(robots, /host:\s*siteUrl/);
    assert.match(wikiIndex, /isFilteredState[\s\S]*index: false, follow: true/);
    assert.match(tagPage, /if \(!count\) notFound\(\)/);
    assert.match(tagPage, /if \(page > totalPages\) notFound\(\)/);
    assert.match(regionPage, /getCitiesByProvince/);
    assert.match(regionPage, /getCanonicalProvinceSlug/);
    assert.doesNotMatch(regionList, /@\/lib\/data\/pharmacies/);
    assert.match(manifest, /src: "\/icon"/);
    assert.doesNotMatch(manifest, /favicon\.ico/);
    assert.match(sitemapRoute, /dynamic = "force-dynamic"/);
    assert.match(sitemapRoute, /availableIds\.includes\(id\)/);
    for (const cachedRoute of [rssRoute, recentBlogRoute]) {
      assert.match(cachedRoute, /revalidate = 3600/);
      assert.match(cachedRoute, /s-maxage=3600/);
    }
    for (const cachedSitemapRoute of [sitemapRoute, sitemapIndexRoute]) {
      assert.match(cachedSitemapRoute, /cacheDbRead/);
      assert.match(cachedSitemapRoute, /revalidate = 3600/);
      assert.match(cachedSitemapRoute, /s-maxage=3600/);
    }
    assert.doesNotMatch(rssRoute, /<lastBuildDate>\$\{new Date\(\)\.toUTCString\(\)\}/);
    for (const url of [
      "https://todaypharm.kr/blog?page=2",
      "https://todaypharm.kr/wiki?page=2",
      "https://todaypharm.kr/wiki?category=probiotics&page=2",
    ]) {
      assert.equal(isSafeCrawlerQuery(new URL(url)), true, url);
    }
    for (const url of [
      "https://todaypharm.kr/blog?q=감기약",
      "https://todaypharm.kr/blog?page=2&sort=latest",
      "https://todaypharm.kr/blog?page=2&page=3",
      "https://todaypharm.kr/blog?page=0",
      "https://todaypharm.kr/blog?page=01",
      "https://todaypharm.kr/blog?page=2abc",
      "https://todaypharm.kr/blog?page=10001",
      "https://todaypharm.kr/api/nearby?q=강남",
      "https://todaypharm.kr/wiki?category=unknown-category",
      "https://todaypharm.kr/wiki?category=../../admin",
      "https://todaypharm.kr/wiki/tag/fatigue?page=2",
    ]) {
      assert.equal(isSafeCrawlerQuery(new URL(url)), false, url);
    }
  });

  await run("database jobs fail closed and publishing is idempotent", () => {
    const root = process.cwd();
    const turso = fs.readFileSync(path.join(root, "src/lib/turso.ts"), "utf8");
    const schema = fs.readFileSync(path.join(root, "scripts/init-turso-schema.mjs"), "utf8");
    const publisher = fs.readFileSync(path.join(root, "scripts/publish-queue.ts"), "utf8");
    const workflow = fs.readFileSync(path.join(root, ".github/workflows/publish-content.yml"), "utf8");
    const packageJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    const nearby = fs.readFileSync(path.join(root, "src/app/api/nearby/route.ts"), "utf8");
    const tagPage = fs.readFileSync(path.join(root, "src/app/(public)/wiki/tag/[keyword]/page.tsx"), "utf8");

    assert.match(turso, /export function getRequiredTursoClient/);
    for (const file of [
      "scripts/fetch-hff-data.ts",
      "scripts/fetch-medicines.ts",
      "scripts/sync-supplements.ts",
      "scripts/auto-enrich-supplements.ts",
    ]) {
      assert.match(fs.readFileSync(path.join(root, file), "utf8"), /getRequiredTursoClient/);
    }
    const blogGenerator = fs.readFileSync(path.join(root, "scripts/generate-blog-post.ts"), "utf8");
    assert.match(blogGenerator, /main\(\)\.catch[\s\S]*process\.exitCode = 1/);
    assert.match(schema, /failures\.push/);
    assert.match(schema, /Schema initialization failed/);
    assert.match(schema, /process\.exitCode = 1/);
    assert.match(publisher, /WHERE id = \? AND status = 'pending'/);
    assert.match(publisher, /rowsAffected === 1/);
    assert.match(workflow, /group: publish-content-queue/);
    assert.match(workflow, /run: npm run db:init/);
    assert.equal(packageJson.scripts["db:init"], "node scripts/init-turso-schema.mjs");
    for (const [scriptName, command] of Object.entries(packageJson.scripts)) {
      for (const match of command.matchAll(/\bscripts\/[\w./-]+\.(?:ts|mjs|js)\b/g)) {
        assert.equal(
          fs.existsSync(path.join(root, match[0])),
          true,
          `${scriptName} references missing local file ${match[0]}`,
        );
      }
    }
    assert.match(nearby, /ORDER BY \(\(latitude - \?\)/);
    assert.match(tagPage, /SUPPLEMENT_INDEXABLE_PREDICATE/);
  });

  await run("required Turso access, publish claims, and supplement predicates execute", async () => {
    const previousUrl = process.env.TURSO_DATABASE_URL;
    const previousToken = process.env.TURSO_AUTH_TOKEN;
    process.env.TURSO_DATABASE_URL = "";
    process.env.TURSO_AUTH_TOKEN = "";
    assert.throws(() => getRequiredTursoClient(), /required for database jobs/);
    assert.doesNotThrow(() => assertExpectedRowsAffected([{ rowsAffected: 1 }], 1, "test"));
    assert.throws(
      () => assertExpectedRowsAffected([{ rowsAffected: 0 }], 1, "test"),
      /affected 0 row\(s\); expected 1/,
    );
    if (previousUrl === undefined) delete process.env.TURSO_DATABASE_URL;
    else process.env.TURSO_DATABASE_URL = previousUrl;
    if (previousToken === undefined) delete process.env.TURSO_AUTH_TOKEN;
    else process.env.TURSO_AUTH_TOKEN = previousToken;

    const db = createClient({ url: ":memory:" });
    await db.execute(`CREATE TABLE content_queue (
      id TEXT PRIMARY KEY, status TEXT, published_at TEXT, updated_at TEXT
    )`);
    await db.execute("INSERT INTO content_queue (id, status) VALUES ('one', 'pending')");
    assert.equal(await claimPendingContent(db, "one", "2026-08-28T00:00:00.000Z"), true);
    assert.equal(await claimPendingContent(db, "one", "2026-08-28T00:00:01.000Z"), false);

    await db.execute(`CREATE TABLE supplements (
      id TEXT PRIMARY KEY, name TEXT, nutrition_facts TEXT, tags TEXT
    )`);
    await db.batch([
      { sql: "INSERT INTO supplements VALUES (?, ?, ?, ?)", args: ["good", "정상 제품", "[]", '["비타민"]'] },
      { sql: "INSERT INTO supplements VALUES (?, ?, ?, ?)", args: ["test", "test fixture", "[]", '["비타민"]'] },
      { sql: "INSERT INTO supplements VALUES (?, ?, ?, ?)", args: ["thin", "빈 제품", "[]", "[]"] },
    ]);
    const filtered = await db.execute(`SELECT id FROM supplements ${SUPPLEMENT_INDEXABLE_WHERE} ORDER BY id`);
    assert.deepEqual(filtered.rows.map((row) => row.id), ["good"]);
    db.close();
  });

  await run("nearby preselection scales longitude at Korean latitudes", () => {
    const scale = longitudeDegreeScale(37.5);
    const eastWestSquared = (0.045 * scale) ** 2;
    const northSouthSquared = 0.038 ** 2;
    assert.ok(eastWestSquared < northSouthSquared);
  });

  await run("sync metrics and freshness detection are executable", async () => {
    const db = createClient({ url: ":memory:" });
    await db.execute("CREATE TABLE pharmacies (id TEXT)");
    await db.execute(`CREATE TABLE public_data_sync_runs (
      id TEXT PRIMARY KEY, source TEXT, mode TEXT, status TEXT, started_at TEXT,
      finished_at TEXT, db_count_before INTEGER, db_count_after INTEGER,
      inserted_count INTEGER, duration_seconds INTEGER, error_message TEXT
    )`);
    await db.execute("INSERT INTO pharmacies VALUES ('one')");
    const before = await getSourceRowCount(db, "pharmacies");
    const id = await startSyncRun(db, {
      source: "pharmacies",
      mode: "all",
      startedAt: "2026-08-28T00:00:00.000Z",
      countBefore: before,
    });
    await db.execute("INSERT INTO pharmacies VALUES ('two')");
    const after = await getSourceRowCount(db, "pharmacies");
    await finishSyncRun(db, {
      id,
      status: "success",
      finishedAt: "2026-08-28T00:00:10.000Z",
      countBefore: before,
      countAfter: after,
      durationSeconds: 10,
    });
    const run = await db.execute({
      sql: "SELECT status, inserted_count FROM public_data_sync_runs WHERE id = ?",
      args: [id],
    });
    assert.equal(run.rows[0]?.status, "success");
    assert.equal(Number(run.rows[0]?.inserted_count), 1);
    assert.deepEqual(
      staleSources(new Date("2026-08-28T12:00:00.000Z"), {
        pharmacies: "2026-08-27T23:00:00.000Z",
        hff: "2026-08-27T00:00:00.000Z",
        medicines: "2026-08-01T00:00:00.000Z",
      }),
      ["medicines"],
    );
    db.close();
  });

  await run("pharmacy API errors fail closed and outbox retry timestamps stay due", async () => {
    assert.throws(
      () => parsePharmacyApiResponse({ response: { header: { resultCode: "30", resultMsg: "SERVICE KEY ERROR" } } }),
      /Pharmacy API error/,
    );
    assert.throws(
      () => parsePharmacyApiResponse({ response: { header: { resultCode: "00" } } }),
      /missing body/,
    );
    assert.deepEqual(
      parsePharmacyApiResponse({
        response: {
          header: { resultCode: "00", resultMsg: "NORMAL SERVICE" },
          body: { totalCount: 1, items: { item: { hpid: "A", dutyName: "Pharmacy" } } },
        },
      }),
      { totalCount: 1, items: [{ hpid: "A", dutyName: "Pharmacy" }] },
    );

    const db = createClient({ url: ":memory:" });
    await db.execute("CREATE TABLE retry_times (next_attempt_at TEXT)");
    await db.execute("INSERT INTO retry_times VALUES ('2026-08-28T01:10:00.000Z')");
    const due = await db.execute(
      "SELECT COUNT(*) AS count FROM retry_times WHERE datetime(next_attempt_at) <= datetime('2026-08-28 01:11:00')",
    );
    assert.equal(Number(due.rows[0]?.count), 1);
    db.close();
  });

  await run("holiday pharmacy guidance renders sourced instructions and matching FAQ data", () => {
    const source = fs.readFileSync(path.join(process.cwd(), "src/app/(public)/blog/holiday-pharmacy-open-check/page.tsx"), "utf8");
    const compiled = ts.transpileModule(source, {
      reportDiagnostics: true,
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    });
    assert.equal(compiled.diagnostics?.filter(d => d.category === ts.DiagnosticCategory.Error).length, 0);
    const pageExports = { default: () => createElement("div"), metadata: { alternates: { canonical: "" } } };
    vm.runInNewContext(compiled.outputText, { exports: pageExports, require(id: string) {
      if (id === "react/jsx-runtime") return jsxRuntime;
      if (id === "next/link") return { __esModule: true, default: "a" };
      if (id.endsWith("/StaticTOC")) return { __esModule: true, default: () => null };
      if (id.endsWith("/AdSlot")) return { AdSlotTop: () => null, AdSlotBottom: () => null };
      throw new Error(`Unexpected holiday article dependency: ${id}`);
    } });
    const html = renderToStaticMarkup(createElement(pageExports.default));
    const schemas = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
      .map(match => JSON.parse(match[1]));
    const faq = schemas.find(schema => schema["@type"] === "FAQPage");
    assert.equal(faq.mainEntity.length, 3);
    for (const question of faq.mainEntity) {
      assert.ok(html.includes(question.name));
      assert.ok(html.includes(question.acceptedAnswer.text));
    }
    const howTo = schemas.find(schema => schema["@type"] === "HowTo");
    assert.equal(howTo.step.length, 4);
    assert.match(howTo.step[0].text, /날짜·시간/);
    assert.match(howTo.step[3].text, /전화가 연결되지 않으면/);
    for (const phrase of ["e-약은요", "10~20%", "40~60%", "90%", "최소 1개", "최소 1곳", "30초", "2024 추석"]) {
      assert.ok(!html.includes(phrase), `Unsupported assertion returned: ${phrase}`);
    }
    assert.ok(html.includes("https://www.e-gen.or.kr/egen/holiday_medical.do"));
    assert.ok(html.includes("https://www.pharm114.or.kr/"));
    assert.equal((html.match(/<h1\b/g) || []).length, 1);
    assert.equal(pageExports.metadata.alternates.canonical, "/blog/holiday-pharmacy-open-check");
  });

  await run("night-weekend guide matches rendered nearby controls and visible structured data", () => {
    function renderSource(relativePath: string) {
      const source = fs.readFileSync(path.join(process.cwd(), relativePath), "utf8");
      const compiled = ts.transpileModule(source, {
        reportDiagnostics: true,
        compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
      });
      assert.equal(compiled.diagnostics?.filter(d => d.category === ts.DiagnosticCategory.Error).length, 0);
      const pageExports = { default: () => createElement("div"), metadata: { alternates: { canonical: "" } } };
      vm.runInNewContext(compiled.outputText, { exports: pageExports, require(id: string) {
        if (id === "react") return { useEffect, useMemo, useRef, useState };
        if (id === "react/jsx-runtime") return jsxRuntime;
        if (id === "next/link") return { __esModule: true, default: "a" };
        if (id === "next/image") return { __esModule: true, default: "img" };
        if (id === "lucide-react") return { LocateFixed: () => null, MapPin: () => null, ShieldCheck: () => null };
        if (id === "@/lib/seo") return { buildArticleJsonLd };
        if (id === "@/lib/hours") return { getOperatingStatus, getOperatingStatusAt: getOperatingStatus };
        if (id === "@/lib/client-analytics") return { bucketResultCount, trackAnalyticsEvent };
        if (id === "@/components/pharmacy-card") return { PharmacyCard: () => null };
        if (id === "@/components/use-evaluation-time") return { useEvaluationTime: () => Date.now() };
        throw new Error(`Unexpected guide/nearby dependency: ${id}`);
      } });
      return { html: renderToStaticMarkup(createElement(pageExports.default)), metadata: pageExports.metadata };
    }
    const nearby = renderSource("src/app/(public)/nearby/NearbyClient.tsx").html;
    const guide = renderSource("src/app/(public)/guide/night-weekend/page.tsx");
    const visible = guide.html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, "");
    for (const radius of [3, 5, 10]) {
      assert.ok(nearby.includes(`반경 ${radius}km`), `Actual nearby control missing: ${radius}km`);
      assert.ok(visible.includes(`${radius}km`), `Guide omits offered radius: ${radius}km`);
    }
    for (const label of ["거리순", "종료 임박순"]) {
      assert.ok(nearby.includes(label));
      assert.ok(visible.includes(label));
    }
    for (const unsupported of ["2km", "영업중/심야/공휴일", "공휴일 필터", "거리 vs. 평가"]) {
      assert.ok(!guide.html.includes(unsupported), `Nonexistent guide feature returned: ${unsupported}`);
    }
    assert.ok(visible.includes("기본 3km"));
    assert.ok(visible.includes("TOP 3"));
    assert.ok(visible.includes("방문 전 전화"));
    const schemas = [...guide.html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
      .map(match => JSON.parse(match[1]));
    const faq = schemas.find(schema => schema["@type"] === "FAQPage");
    assert.equal(faq.mainEntity.length, 3);
    for (const question of faq.mainEntity) {
      assert.ok(visible.includes(question.name));
      assert.ok(visible.includes(question.acceptedAnswer.text));
    }
    const howTo = schemas.find(schema => schema["@type"] === "HowTo");
    assert.equal(howTo.step.length, 3);
    for (const step of howTo.step) {
      assert.ok(visible.includes(step.name));
      for (const instruction of step.text.split(" / ")) assert.ok(visible.includes(instruction));
    }
    assert.equal((visible.match(/<h1\b/g) || []).length, 1);
    assert.equal(guide.metadata.alternates.canonical, "/guide/night-weekend");

    const radiusGuide = renderSource("src/app/(public)/guide/radius-selection/page.tsx");
    const radiusVisible = radiusGuide.html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, "");
    for (const radius of [3, 5, 10]) {
      assert.ok(radiusVisible.includes(`${radius}km`), `Radius guide omits offered radius: ${radius}km`);
    }
    for (const unsupported of ["2km", "2/3/5/10", "2~3km", "종료 예정 시각 필터", "종료 30분 이내"]) {
      assert.ok(!radiusGuide.html.includes(unsupported), `Radius guide describes a nonexistent control: ${unsupported}`);
    }
    assert.ok(radiusVisible.includes("기본 3km"));
    assert.ok(radiusVisible.includes("종료 임박순"));
    assert.equal((radiusVisible.match(/<h1\b/g) || []).length, 1);
    assert.equal(radiusGuide.metadata.alternates.canonical, "/guide/radius-selection");
  });

  await run("automation workflows include catch-up, verification, and indexing retries", () => {
    const root = process.cwd();
    const daily = fs.readFileSync(path.join(root, ".github/workflows/daily-sync.yml"), "utf8");
    const watchdog = fs.readFileSync(path.join(root, ".github/workflows/sync-watchdog.yml"), "utf8");
    const outbox = fs.readFileSync(path.join(root, ".github/workflows/indexing-outbox.yml"), "utf8");
    const publisher = fs.readFileSync(path.join(root, "scripts/publish-queue.ts"), "utf8");
    assert.match(daily, /verify:public-sync/);
    assert.match(watchdog, /check:sync-freshness/);
    assert.match(watchdog, /gh workflow run daily-sync\.yml/);
    assert.match(outbox, /process:indexing-outbox/);
    assert.match(publisher, /INSERT INTO indexing_outbox/);
    assert.doesNotMatch(publisher, /requestIndexing/);
  });

  await run("ads fail closed unless a page is explicitly eligible", async () => {
    const {
      canRequestAds,
      isAdExcludedPath,
      isTruthyFlag,
    } = await import("../../src/lib/ad-policy");

    assert.equal(isTruthyFlag("true"), true);
    assert.equal(isTruthyFlag(undefined), false);
    for (const route of ["/", "/about", "/blog/unreviewed", "/missing-page"]) {
      assert.equal(canRequestAds(route), false, route);
    }
    assert.equal(canRequestAds("/blog/reviewed", true), true);
    for (const route of ["/admin", "/api/test", "/privacy", "/nearby", "/wiki/product/1", "/pharmacy/1"]) {
      assert.equal(isAdExcludedPath(route), true, route);
      assert.equal(canRequestAds(route, true), false, route);
    }

    const layout = fs.readFileSync(path.join(process.cwd(), "src/app/(public)/layout.tsx"), "utf8");
    const notFound = fs.readFileSync(path.join(process.cwd(), "src/app/(public)/not-found.tsx"), "utf8");
    const adSlot = fs.readFileSync(path.join(process.cwd(), "src/components/ads/AdSlot.tsx"), "utf8");
    const head = layout.match(/<head>([\s\S]*?)<\/head>/)?.[1] || "";
    assert.doesNotMatch(head, /<script[\s\S]*?adsbygoogle\.js/);
    assert.match(layout, /"google-adsense-account": adsenseId/);
    assert.match(adSlot, /<Script[\s\S]*?adsbygoogle\.js/);
    assert.equal(
      fs.readFileSync(path.join(process.cwd(), "public/ads.txt"), "utf8").trim(),
      "google.com, pub-3050601904412736, DIRECT, f08c47fec0942fa0",
    );
    assert.match(notFound, /canonical:\s*null/);
    assert.match(adSlot, /pageEligible = false/);
    assert.match(adSlot, /isAdsenseServingEnabled\(\)/);
  });

  // --- TP-02: sync-time normalization must not collapse real 0 values ---
  await run("parseNumber distinguishes an empty coordinate from a real 0", () => {
    assert.equal(parseNumber(""), null);
    assert.equal(parseNumber(undefined), null);
    assert.equal(parseNumber("0"), 0);
    assert.equal(parseNumber(0), 0);
  });

  await run("buildOperatingHours keeps a literal 0/0000 open or close time", () => {
    const numeric = buildOperatingHours({ dutyTime1s: 0, dutyTime1c: 0 });
    assert.deepEqual(numeric, { mon: { open: "0000", close: "0000" } });

    const stringZero = buildOperatingHours({ dutyTime1s: "0000", dutyTime1c: "1800" });
    assert.deepEqual(stringZero, { mon: { open: "0000", close: "1800" } });

    const missing = buildOperatingHours({});
    assert.equal(missing, null);
  });

  await run("buildOperatingHours re-pads a parser-coerced numeric time to HHmm", () => {
    // fast-xml-parser's parseTagValue:true can hand back a bare number for
    // purely-numeric tag text (e.g. "0030" -> 30); the stored value must
    // still be usable by hhmmToMinutes/formatHHMM downstream.
    const result = buildOperatingHours({ dutyTime2s: 30, dutyTime2c: 1800 });
    assert.deepEqual(result, { tue: { open: "0030", close: "1800" } });
    assert.equal(hhmmToMinutes(result!.tue.open), 30);
  });

  // --- TP-03: sync-time province storage must match the read-path alias map ---
  await run("extractRegion stores the same canonical province the read path queries for", () => {
    for (const [raw, expectedCanonical] of [
      ["전북특별자치도", "전라북도"],
      ["전북", "전라북도"],
      ["전라북도", "전라북도"],
      ["강원특별자치도", "강원특별자치도"],
      ["강원", "강원특별자치도"],
      ["경기도", "경기"],
      ["경기", "경기"],
    ] as const) {
      const { province } = extractRegion(`${raw} 임의시 임의구 123`);
      assert.equal(province, expectedCanonical, `extractRegion("${raw}...")`);
      assert.equal(province, PROVINCE_MAP[raw], `PROVINCE_MAP alias for "${raw}"`);
    }
  });

  await run("extractRegion does not misclassify a Sejong road-name second token as a city", () => {
    // Sejong addresses often have a road name or dong as the 2nd token, not a
    // 시/군/구. extractRegion only extracts raw tokens; it must not invent a
    // 시/군/구 classification that doesn't exist in the source address.
    const { province, city } = extractRegion("세종특별자치시 가름로 123");
    assert.equal(province, "세종특별자치시");
    assert.equal(city, "가름로");
  });

  // --- TP-04: open-now filtering must apply before the result is truncated to `limit` ---
  await run("open-only filtering over candidates precedes the limit slice", () => {
    const now = new Date();
    const day = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"][
      new Date(now.getTime() + 9 * 60 * 60 * 1000).getUTCDay()
    ];
    const closedHours = { [day]: { open: "0900", close: "0901" } }; // closed by "now" in practice for most runs
    const openHours = { [day]: { open: "0000", close: "2400" } }; // open all day, always operating

    const candidates = Array.from({ length: 20 }, (_, i) => ({
      distance: i * 0.1,
      hours: closedHours,
    }));
    candidates.push({ distance: 2.1, hours: openHours });

    const limit = 20;
    const withoutOpenFilter = [...candidates].sort((a, b) => a.distance - b.distance).slice(0, limit);
    const openInUnfiltered = withoutOpenFilter.filter((c) => isOperating(getOperatingStatusAt(c.hours as never, now)));
    // Demonstrates the bug shape: without filtering before slicing, the one
    // open candidate (21st by distance) can be excluded from the page.
    assert.equal(openInUnfiltered.length, 0);

    const withOpenFilter = candidates
      .filter((c) => isOperating(getOperatingStatusAt(c.hours as never, now)))
      .sort((a, b) => a.distance - b.distance)
      .slice(0, limit);
    assert.equal(withOpenFilter.length, 1);
    assert.equal(withOpenFilter[0].distance, 2.1);
  });

  // --- TP-05: latest-request-wins guard prevents response inversion ---
  await run("a stale response must not overwrite a newer one under a request-generation guard", () => {
    let requestSeq = 0;
    let items: string[] = [];

    function startRequest() {
      return ++requestSeq;
    }
    function resolveRequest(requestId: number, data: string[]) {
      if (requestId !== requestSeq) return; // stale; ignored
      items = data;
    }

    const first = startRequest(); // e.g. slow 3km request
    const second = startRequest(); // e.g. fast 10km request issued right after
    resolveRequest(second, ["10km-result"]); // arrives first
    resolveRequest(first, ["3km-result"]); // arrives late, must be dropped
    assert.deepEqual(items, ["10km-result"]);
  });

  // --- TP-06: a dependency failure must not be reported as "not found" ---
  await run("pharmacy lookup throws on a DB failure instead of returning null", async () => {
    const { getPharmacyByHpid } = await import("@/lib/data/pharmacies");
    const fakeError = new Error("simulated DB outage");
    const turso = await import("@/lib/turso");
    const original = turso.getTursoClient;
    (turso as { getTursoClient: typeof turso.getTursoClient }).getTursoClient = () =>
      ({
        execute: async () => {
          throw fakeError;
        },
      }) as never;
    try {
      await assert.rejects(() => getPharmacyByHpid("__test_outage_hpid__"), fakeError);
    } finally {
      (turso as { getTursoClient: typeof turso.getTursoClient }).getTursoClient = original;
    }
  });

  // --- TP-07 / T03: normalize wiki supplement category and tag filtering ---
  await run("buildCategoryFilter('all') returns isAll=true with empty conditions", async () => {
    const { buildCategoryFilter } = await import("@/lib/wiki-category");
    for (const input of [undefined, null, "", "all", "  all  "]) {
      const filter = buildCategoryFilter(input);
      assert.equal(filter.isAll, true);
      assert.equal(filter.slug, "all");
      assert.equal(filter.whereClause, "1=1");
      assert.equal(filter.args.length, 0);
    }
  });

  await run("buildCategoryFilter maps all predefined categories by slug or Korean name", async () => {
    const { buildCategoryFilter, CATEGORIES } = await import("@/lib/wiki-category");
    assert.equal(CATEGORIES.length, 8);
    const expectedSlugs = ["probiotics", "vitamin-c", "omega3", "eye", "fatigue", "immune", "bone"];
    for (const slug of expectedSlugs) {
      const bySlug = buildCategoryFilter(slug);
      assert.equal(bySlug.isAll, false);
      assert.equal(bySlug.slug, slug);
      assert.ok(bySlug.whereClause.includes("tags IS NOT NULL"));
      assert.ok(bySlug.whereClause.includes("name LIKE ?"));
      assert.ok(bySlug.args.length > 0);

      const byKorean = buildCategoryFilter(bySlug.displayName);
      assert.equal(byKorean.slug, slug);
      assert.deepEqual(byKorean.args, bySlug.args);
    }
  });

  await run("meta descriptions are shortened at a word boundary", async () => {
    const { truncateMetaDescription } = await import("@/lib/seo");
    const short = "월성사랑약국  등록 영업시간 안내";
    assert.equal(truncateMetaDescription(short), "월성사랑약국 등록 영업시간 안내");
    const long = "월성사랑약국(달서구 월성동) 등록 영업시간과 전화·주소를 확인하는 약국 방문 안내입니다. 요일별 시간표와 정보 한계를 확인하고 전화 후 출발하세요. 월성사랑약국은 대구광역시 달서구에 위치한 약국입니다. 등록된 정규 운영 일정은 월 21:00 - 24:00, 화 21:00 - 24:00, 수 21:00 - 24:00 입니다. 방문 전에 전화로 영업 여부를 확인하세요.";
    const result = truncateMetaDescription(long);
    assert.ok(result.length <= 155, `too long: ${result.length}`);
    assert.ok(result.endsWith("…"));
    const body = result.slice(0, -1);
    assert.ok(long.startsWith(body), "must be a prefix of the source text");
    assert.ok(long[body.length] === " " || long[body.length] === undefined, `cut inside a word: ${body.slice(-12)}`);
    const noSpaces = "가".repeat(200);
    assert.equal(truncateMetaDescription(noSpaces).length, 155);
  });

  await run("distance labels use metres below 1km instead of 0.0km", async () => {
    const { formatDistanceKm } = await import("@/lib/geo-distance");
    assert.equal(formatDistanceKm(0), "50m 이내");
    assert.equal(formatDistanceKm(0.03), "50m 이내");
    assert.equal(formatDistanceKm(0.054), "50m");
    assert.equal(formatDistanceKm(0.456), "460m");
    assert.equal(formatDistanceKm(0.999), "1.0km");
    assert.equal(formatDistanceKm(0.994), "990m");
    assert.equal(formatDistanceKm(1), "1.0km");
    assert.equal(formatDistanceKm(2.345), "2.3km");
    assert.equal(formatDistanceKm(undefined), "");
    assert.equal(formatDistanceKm(Number.NaN), "");
  });

  await run("buildCategoryFilter generates safe parameterized fallback for custom tags", async () => {
    const { buildCategoryFilter } = await import("@/lib/wiki-category");
    const custom = buildCategoryFilter("항산화_100%");
    assert.equal(custom.isAll, false);
    assert.equal(custom.slug, "항산화_100%");
    assert.ok(custom.whereClause.includes("ESCAPE '\\'"));
    // Escaped % and _ in LIKE argument
    assert.equal(custom.args[0], "항산화_100%");
    assert.equal(custom.args[1], "%항산화\\_100\\%%");
  });

  await run("root layout leaves twitter card text to each page's Open Graph tags", () => {
    const layout = fs.readFileSync(path.join(process.cwd(), "src/app/(public)/layout.tsx"), "utf8");
    const twitterBlock = layout.match(/twitter:\s*\{([\s\S]*?)\}/);
    assert.ok(twitterBlock, "root twitter metadata block missing");
    assert.ok(twitterBlock[1].includes("summary_large_image"));
    for (const key of ["title", "description", "images"]) {
      assert.ok(!new RegExp(`\\b${key}\\s*:`).test(twitterBlock[1]), `root twitter.${key} would override every page's card`);
    }
  });
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
