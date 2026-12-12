"use client";

import Link from "next/link";
import Image from "next/image";
import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, LocateFixed, Map as MapIcon, Search } from "lucide-react";

import SearchResults, { type HomePharmacy, type SearchMode } from "@/components/home/search-results";
import { JsonLd, buildFAQSchema } from "@/components/seo/json-ld";
import { HomeTrustSections, HOME_FAQ_ITEMS } from "@/components/home/home-trust-sections";
import RecentBlogPosts from "@/components/home/recent-blog-posts";
import DesktopSidebar from "@/components/home/desktop-sidebar";
import { bucketResultCount, trackAnalyticsEvent } from "@/lib/client-analytics";

const provinces = [
  "서울",
  "경기",
  "인천",
  "부산",
  "대구",
  "광주",
  "대전",
  "울산",
  "세종",
  "강원",
  "충북",
  "충남",
  "전북",
  "전남",
  "경북",
  "경남",
  "제주",
];

type NearbyResponse = { items: HomePharmacy[]; hasMore?: boolean; coverageLimited?: boolean };
const radiusKm = 3;

async function loadResults(params: URLSearchParams): Promise<NearbyResponse> {
  params.set("limit", "20");
  const response = await fetch(`/api/nearby?${params}`);
  if (!response.ok) throw new Error("Search unavailable");
  const data = await response.json();
  if (!Array.isArray(data?.items)) throw new Error("Invalid search response");
  return data;
}

const homeFaqSchema = buildFAQSchema(HOME_FAQ_ITEMS);

export default function Home() {
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<{ mode: SearchMode; data: NearbyResponse } | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [geoAvailable, setGeoAvailable] = useState(true);
  // Guards against response inversion: only the most recently issued request
  // is allowed to update the results and status message when its response arrives.
  const requestSeqRef = useRef(0);

  async function fetchNearby() {
    const requestId = ++requestSeqRef.current;
    setResult(null);
    trackAnalyticsEvent("pharmacy_search_submitted", {
      search_mode: "gps",
      source_surface: "home",
    });
    if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
      setGeoAvailable(false);
      setMessage("GPS를 지원하지 않습니다. 대신 지역별 찾기를 이용해 주세요.");
      return;
    }

    setMessage("현재 위치를 확인하고 있습니다...");
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        // The geolocation callback can resolve after a newer search has
        // already started; abandon this stale request instead of clobbering
        // the latest state.
        if (requestId !== requestSeqRef.current) return;
        try {
          const data = await loadResults(new URLSearchParams({
            lat: String(pos.coords.latitude),
            lon: String(pos.coords.longitude),
            radiusKm: String(radiusKm),
          }));
          if (requestId !== requestSeqRef.current) return;
          const list = data.items;
          setResult({ mode: "gps", data });
          if (data.coverageLimited === true) {
            setMessage(list.length
              ? "일부 약국만 확인했습니다. 검색 결과에 없는 약국도 있을 수 있으니 지역·약국명으로 찾아보세요."
              : "검색 범위의 일부만 확인해 약국이 없다고 판단할 수 없습니다. 지역·약국명으로 다시 찾아보세요.");
          } else {
            setMessage(list.length ? null : `반경 ${radiusKm}km 내 약국을 찾지 못했습니다.`);
          }
          trackAnalyticsEvent("pharmacy_results_loaded", {
            search_mode: "gps",
            source_surface: "home",
            result_count_bucket: bucketResultCount(list.length),
            radius_km: radiusKm,
          });
        } catch {
          if (requestId !== requestSeqRef.current) return;
          setMessage("데이터를 불러오는 중 오류가 발생했습니다. 다시 시도해 주세요.");
        }
      },
      (err) => {
        if (requestId !== requestSeqRef.current) return;
        if (err.code === err.PERMISSION_DENIED) {
          setMessage("위치 권한이 거부되었습니다. 지역별 찾기를 이용해 주세요.");
        } else {
          setMessage("위치를 확인할 수 없습니다. 잠시 후 다시 시도해 주세요.");
        }
      },
      { enableHighAccuracy: true, timeout: 8000 },
    );
  }

  async function searchByKeyword(term: string) {
    const requestId = ++requestSeqRef.current;
    setResult(null);
    trackAnalyticsEvent("pharmacy_search_submitted", {
      search_mode: "keyword",
      source_surface: "home",
    });
    setMessage("검색어로 약국을 찾고 있습니다...");
    try {
      const data = await loadResults(new URLSearchParams({ q: term }));
      if (requestId !== requestSeqRef.current) return;
      const list = data.items;
      setResult({ mode: "keyword", data });
      setMessage(list.length ? null : `"${term}" 검색 결과가 없습니다. 현재 위치로 다시 찾아보세요.`);
      trackAnalyticsEvent("pharmacy_results_loaded", {
        search_mode: "keyword",
        source_surface: "home",
        result_count_bucket: bucketResultCount(list.length),
      });
    } catch {
      if (requestId !== requestSeqRef.current) return;
      setMessage("검색 중 오류가 발생했습니다. 현재 위치로 다시 시도해 주세요.");
    }
  }

  useEffect(() => {
    setGeoAvailable(typeof navigator !== "undefined" && "geolocation" in navigator);
  }, []);

  const searching = result !== null || message !== null;
  useEffect(() => {
    // Compact the header once, without moving focus when a slow response arrives.
    if (searching) formRef.current?.scrollIntoView({ block: "start" });
  }, [searching]);

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const term = query.trim();
    if (term.length >= 2) {
      e.currentTarget.querySelector<HTMLButtonElement>('button[type="submit"]')?.focus({ preventScroll: true });
      void searchByKeyword(term);
      return;
    }
    // Invalid input supersedes any pending keyword or location request.
    requestSeqRef.current += 1;
    setResult(null);
    // Keyword search must never silently request device location.
    setMessage("검색어는 2글자 이상 입력해주세요.");
  }

  const regionGrid = useMemo(
    () => (
      <div className="city-region-grid grid grid-cols-2 gap-2 sm:grid-cols-4">
        {provinces.map((name) => (
          <Link
            key={name}
            href={`/${encodeURIComponent(name)}/전체`}
            className="city-region-link border-2 border-[var(--ink)] bg-[var(--paper)] px-4 py-4 text-center text-sm font-black text-[var(--ink)] transition-colors hover:bg-[var(--lime)]"
          >
            {name}
          </Link>
        ))}
      </div>
    ),
    [],
  );

  return (
    <div className="city-home min-h-screen bg-[var(--paper)] text-[var(--ink)]">
      <div className="container py-8 sm:py-12">
        <JsonLd id="home-faq-schema" data={homeFaqSchema} />
        <div className="city-home-layout">
          <div className={searching ? "min-w-0 flex-1 space-y-5" : "min-w-0 flex-1 space-y-12"}>
            <section className={searching ? "city-search-active" : "city-home-hero"} aria-labelledby="city-home-title">
              <div className={searching ? "" : "city-home-copy flex flex-col justify-between gap-8 bg-[var(--paper)]"}>
                <div className={searching ? "sr-only" : ""}>
                  <p className="city-eyebrow mb-5 text-xs font-black tracking-[0.15em]">01 / FIND YOUR PHARMACY</p>
                  <h1 id="city-home-title" className="city-display break-keep text-[clamp(2.25rem,5vw,5rem)] font-black leading-[1.08] tracking-[-0.075em]">
                    우리 동네<br /><span className="whitespace-nowrap">약국이 필요한</span><br /><span className="text-[var(--coral-text)]">바로 지금.</span>
                  </h1>
                  <p className="mt-6 max-w-lg text-base leading-relaxed sm:text-lg">
                    지역명이나 약국명으로 찾고 등록된 영업시간과 연락처를 확인하세요. 실제 운영과 재고는 달라질 수 있으니 방문 전 전화 확인을 권장합니다.
                  </p>
                </div>
                <div>
                  <form onSubmit={onSubmit} ref={formRef} role="search"
                    className="city-home-search flex flex-col scroll-mt-4 border-2 border-[var(--ink)] bg-white focus-within:ring-2 focus-within:ring-[var(--coral-text)] sm:flex-row">
                    <label htmlFor="city-home-query" className="sr-only">지역명 또는 약국명</label>
                    <div className="flex min-w-0 flex-1 items-center gap-3 px-4">
                      <Search className="h-5 w-5 shrink-0" aria-hidden="true" />
                      <input id="city-home-query" value={query} onChange={(e) => setQuery(e.target.value)}
                        placeholder="지역 또는 약국명 검색" autoComplete="off"
                        className="min-h-14 w-full min-w-0 bg-transparent text-base font-bold outline-none placeholder:text-[#69806e]" />
                    </div>
                    <button type="submit" className="city-button shrink-0 text-sm font-black">
                      검색하기 <ArrowRight className="ml-1 inline h-4 w-4" />
                    </button>
                  </form>
                  <div className="city-home-quick-links mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-sm font-black">
                    <button type="button" onClick={() => void fetchNearby()} disabled={!geoAvailable} className="inline-flex min-h-11 items-center gap-1 underline underline-offset-4 disabled:opacity-50"><LocateFixed className="h-4 w-4" /> 현재 위치로 찾기</button>
                    {searching ? (
                      <>
                        <a href="#home-regions" className="inline-flex min-h-11 items-center underline underline-offset-4">지역별 목록</a>
                        <Link href="/nearby" className="hidden min-h-11 items-center underline underline-offset-4 sm:inline-flex">내 주변 전체 보기 ↗</Link>
                      </>
                    ) : (
                      <>
                        <Link href="/guide/night-weekend" className="underline underline-offset-4">야간·주말 안내 ↗</Link>
                        <Link href="/guide/holiday-checklist" className="underline underline-offset-4">공휴일 체크 ↗</Link>
                        <Link href="/nearby" className="underline underline-offset-4">내 주변 전체 보기 ↗</Link>
                      </>
                    )}
                  </div>
                  <p className="mt-2 text-xs leading-relaxed text-[var(--muted)]">
                    현재 위치로 찾을 때만 위치를 서버에 전송합니다. 지역·약국명 검색은 위치 권한 없이 이용할 수 있습니다.
                  </p>
                </div>
                <div role="status" aria-atomic="true" className={searching ? "" : "sr-only"}>
                  {message && (
                    <p className="mt-4 break-all border-l-4 border-[var(--coral)] bg-[var(--fog)] p-4 text-sm font-bold">
                      {message}
                    </p>
                  )}
                  {result && result.data.items.length > 0 && (
                    <span className="sr-only">약국 {result.data.items.length}곳을 불러왔습니다.</span>
                  )}
                </div>
              </div>
              {!searching && (
                <div className="city-home-art min-h-[320px]">
                  <span className="city-eyebrow text-xs font-black tracking-[0.12em]">CITY / PHARMACY WAYFINDING SYSTEM</span>
                  <Image loading="eager" src="/city-signal/metro-map.svg" alt="가상의 도시 노선도에서 약국 위치를 강조한 일러스트" width={640} height={500} className="mx-auto max-h-[430px] w-full object-contain" />
                  <div className="flex justify-between gap-2 border-t border-[var(--ink)] pt-3 text-[10px] font-black sm:text-xs"><span>● LOCATION</span><span>● HOURS</span><span>● CALL FIRST</span></div>
                </div>
              )}
            </section>

            {result && result.data.items.length > 0 && (
              <SearchResults mode={result.mode} radiusKm={radiusKm} items={result.data.items} hasMore={!!result.data.hasMore} />
            )}

            {!searching && (
              <>
                <div className="city-home-ticker -mt-12 flex justify-around gap-2 bg-[var(--ink)] px-4 py-4 text-[10px] font-black tracking-widest text-[var(--lime)] sm:text-xs">
                  <span>FIND THE PLACE</span><span>↗</span><span>CHECK THE HOURS</span><span>↗</span><span>CALL BEFORE YOU GO</span>
                </div>

                <section className="city-home-steps" aria-labelledby="city-steps-title">
                  <div className="mb-5 flex flex-wrap items-end justify-between gap-3"><div><p className="city-eyebrow text-xs font-black tracking-widest">WAYFINDING / HOW IT WORKS</p><h2 id="city-steps-title" className="mt-2 text-3xl font-black tracking-tight sm:text-4xl">찾는 방법도, <span className="text-[var(--coral-text)]">명확하게.</span></h2></div><span className="text-xs font-black tracking-widest">3 STEPS / ZERO GUESSWORK</span></div>
                  <div className="grid gap-2 sm:grid-cols-3">
                    <Link href="#home-regions" className="city-step flex min-h-40 flex-col justify-between border-2 border-[var(--ink)] bg-[var(--fog)] p-5 hover:bg-[var(--lime)]"><span className="text-xs font-black tracking-widest">01 / LOCATION</span><strong className="text-2xl leading-tight">어디서<br />찾으세요?</strong><span className="border-t border-[var(--ink)] pt-2 text-xs font-black">지역별 목록 ↗</span></Link>
                    <Link href="/nearby" className="city-step flex min-h-40 flex-col justify-between border-2 border-[var(--ink)] bg-[var(--lime)] p-5 hover:bg-[var(--lime)]"><span className="text-xs font-black tracking-widest">02 / HOURS</span><strong className="text-2xl leading-tight">언제<br />필요하세요?</strong><span className="border-t border-[var(--ink)] pt-2 text-xs font-black">현재 위치·등록 시간표 ↗</span></Link>
                    <Link href="/guide/holiday-checklist" className="city-step city-step-dark flex min-h-40 flex-col justify-between border-2 border-[var(--ink)] bg-[var(--ink)] p-5 text-[var(--paper)] hover:bg-[var(--ink)]"><span className="text-xs font-black tracking-widest">03 / CONFIRM</span><strong className="text-2xl leading-tight">가기 전에<br />전화부터.</strong><span className="border-t border-[var(--paper)] pt-2 text-xs font-black">영업·재고 직접 확인 ↗</span></Link>
                  </div>
                </section>
              </>
            )}

            <section id="home-regions" tabIndex={-1} aria-labelledby="home-regions-title"
              className="city-home-regions scroll-mt-4 space-y-4 border-2 border-[var(--ink)] bg-[var(--fog)] p-6 sm:p-8">
              <h2 id="home-regions-title" className="text-2xl font-black text-[var(--ink)]">지역별 바로 찾기</h2>
              {regionGrid}
            </section>

            <RecentBlogPosts />

            <HomeTrustSections />
          </div>{/* end main content */}

          <DesktopSidebar />
        </div>{/* end flex row */}
      </div>

      {!searching && (
        <Link
          href="/nearby"
          className="city-home-fab fixed bottom-7 right-8 z-40 hidden items-center gap-2 border-2 border-[var(--ink)] bg-[var(--lime)] px-5 py-3 text-sm font-black text-[var(--ink)] shadow-[5px_5px_0_var(--ink)] transition-colors hover:bg-[var(--lime)] lg:inline-flex"
        >
          <MapIcon className="h-5 w-5" />
          내 주변 약국 찾기
        </Link>
      )}
    </div>
  );
}
