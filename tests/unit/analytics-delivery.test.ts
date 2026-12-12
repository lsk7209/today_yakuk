import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { trackAnalyticsEvent, trackPageView } from "@/lib/client-analytics";

// No Google script is fetched. Execute only the root layout's local bootstrap.
const layout = readFileSync("src/app/(public)/layout.tsx", "utf8");
const bootstrap = layout.match(/<Script id="google-analytics-init" strategy="beforeInteractive">\s*\{(`[\s\S]*?`)\}/);
assert.ok(bootstrap, "the local GA queue must be ready before hydration");
assert.match(layout, /googletagmanager\.com\/gtag\/js[^\n]+\n\s*strategy="afterInteractive"/);
const gaId = "G-TEST";
const source = runInNewContext(bootstrap[1], { gaId });
const origin = "https://todaypharm.kr";
const browser = {
  location: { origin, pathname: "/nearby", search: "?q=private", hash: "#private" },
  document: { referrer: "https://example.com/private?q=private" },
  dataLayer: [] as IArguments[],
  URL,
};
const context = { ...browser, window: browser };
const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
const staging = process.env.NEXT_PUBLIC_MIGRATION_STAGING;
try {
  delete process.env.NEXT_PUBLIC_MIGRATION_STAGING;
  Object.defineProperty(globalThis, "window", { configurable: true, value: browser });
  runInNewContext(source, context);
  trackPageView("/nearby?q=private#private", browser.document.referrer);
  trackAnalyticsEvent("pharmacy_search_submitted", { search_mode: "gps", lat: 37, query: "private" });
  const calls = browser.dataLayer.map((args) => Array.from(args));
  assert.deepEqual(calls.map((args) => args[0]), ["js", "config", "event", "event"]);
  assert.equal(calls[1][1], gaId);
  assert.equal(calls[1][2].send_page_view, false);
  assert.deepEqual(calls[2], ["event", "page_view", {
    page_location: origin + "/nearby", page_referrer: "https://example.com",
  }]);
  assert.deepEqual(calls[3], ["event", "pharmacy_search_submitted", { search_mode: "gps" }]);
  assert.ok(!JSON.stringify(calls).includes("private"));
  trackPageView("/wiki", "invalid url");
  assert.equal(browser.dataLayer[4][2].page_referrer, "");
  process.env.NEXT_PUBLIC_MIGRATION_STAGING = "1";
  trackPageView("/", "");
  trackAnalyticsEvent("pharmacy_search_submitted", { search_mode: "gps" });
  assert.equal(browser.dataLayer.length, 5);
  console.log("PASS delayed GA loading, explicit page views, privacy and staging");
} finally {
  if (staging === undefined) delete process.env.NEXT_PUBLIC_MIGRATION_STAGING;
  else process.env.NEXT_PUBLIC_MIGRATION_STAGING = staging;
  if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
  else Reflect.deleteProperty(globalThis, "window");
}

// Replay the same effect and then navigate away and back with a persistent ref.
const tracker = ts.transpileModule(readFileSync("src/components/analytics/AnalyticsTracker.tsx", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const pages: string[] = [];
const apiPages: string[] = [];
const ref = { current: null };
let pathname = "/";
let stagingMode = true;
const modules: Record<string, unknown> = {
  react: {
    useRef: () => ref,
    useEffect: (effect: () => void, dependencies: unknown[]) => {
      if (dependencies.length === 2) { effect(); effect(); }
    },
  },
  "next/navigation": { usePathname: () => pathname },
  "@/components/staging/StagingProvider": { useMigrationStaging: () => stagingMode },
  "@/lib/client-analytics": {
    trackPageView: (path: string) => pages.push(path),
    normalizeAnalyticsReferrer: () => null,
  },
};
const render = runInNewContext(tracker + "\nexports.default", {
  exports: {},
  process: { env: { NODE_ENV: "production" } },
  document: { referrer: "" },
  require: (id: string) => modules[id],
  fetch: async (_url: string, request: { body: string }) => apiPages.push(JSON.parse(request.body).page),
});
render();
assert.deepEqual(pages, []);
assert.deepEqual(apiPages, []);
stagingMode = false;
for (pathname of ["/", "/", "/nearby", "/"]) render();
assert.deepEqual(pages, ["/", "/nearby", "/"]);
assert.deepEqual(apiPages, pages);
console.log("PASS repeated effects count one GA and one first-party view per navigation");
