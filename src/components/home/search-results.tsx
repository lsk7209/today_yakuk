import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, MapPin, Phone } from "lucide-react";
import { useEvaluationTime } from "@/components/use-evaluation-time";
import { getOperatingStatusAt } from "@/lib/hours";
import { hasValidPhone } from "@/lib/pharmacy-indexability";
import type { Pharmacy } from "@/types/pharmacy";

export type HomePharmacy = Pick<Pharmacy, "hpid" | "name" | "tel" | "operating_hours"> & {
  address: string | null;
  distanceKm?: number;
};
export type SearchMode = "keyword" | "gps";

const PAGE_SIZE = 8;

export default function SearchResults({ items, mode, hasMore, radiusKm }: {
  items: HomePharmacy[];
  mode: SearchMode;
  hasMore: boolean;
  radiusKm: number;
}) {
  const time = useEvaluationTime();
  const [closingFirst, setClosingFirst] = useState(false);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const firstNewLink = useRef<HTMLAnchorElement>(null);
  const gps = mode === "gps";
  const sorted = useMemo(() => {
    const now = new Date(time ?? Number.NaN);
    const rows = items.map(pharmacy => ({
      pharmacy,
      status: getOperatingStatusAt(pharmacy.operating_hours, now),
    }));
    if (closingFirst) {
      rows.sort((a, b) => (a.status.minutesUntilClose ?? Infinity) - (b.status.minutesUntilClose ?? Infinity));
    } else if (gps) {
      rows.sort((a, b) => (a.pharmacy.distanceKm ?? Infinity) - (b.pharmacy.distanceKm ?? Infinity));
    }
    // For keywords the server already ranked the matches before applying LIMIT.
    return rows;
  }, [items, gps, time, closingFirst]);

  useEffect(() => {
    if (visibleCount > PAGE_SIZE) firstNewLink.current?.focus();
  }, [visibleCount]);

  const visible = sorted.slice(0, visibleCount);
  return (
    <section className="city-home-results" aria-labelledby="home-results-title">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b-2 border-[var(--ink)] pb-3">
        <h2 id="home-results-title" className="text-xl font-black tracking-tight sm:text-2xl">
          {gps ? `반경 ${radiusKm}km 약국` : "검색한 약국"}
          <span className="ml-2 text-[var(--coral-text)]">{items.length}곳</span>
        </h2>
        <div role="group" aria-label="결과 정렬" className="flex gap-2">
          {[gps ? "거리순" : "관련도순", "종료 임박"].map((label, index) => (
            <button type="button" key={label} aria-pressed={closingFirst === (index === 1)}
              onClick={() => setClosingFirst(index === 1)}
              className="city-pill font-bold aria-pressed:bg-[var(--lime)]">
              {label}
            </button>
          ))}
        </div>
      </div>
      {hasMore && (
        <p className="mt-3 text-sm text-[var(--muted)]">
          {gps ? `가까운 ${items.length}곳만 불러왔습니다.`
            : `관련도순 상위 ${items.length}곳만 불러왔습니다. 지역명이나 약국명을 더 구체적으로 입력해 보세요.`}
        </p>
      )}
      <div id="home-pharmacy-list">
        {visible.map(({ pharmacy: p, status }, index) => {
          const phone = hasValidPhone(p.tel) ? p.tel : null;
          const href = `/pharmacy/${p.hpid}`;
          return (
            <article
              key={p.hpid}
              className="city-directory-item border-b border-[#9baa9d] py-5 lg:grid lg:grid-cols-[1fr_auto] lg:items-center lg:gap-x-6"
              data-pharmacy-id={p.hpid}
              data-source-surface="home_results"
              data-opening-status={status.label}
              data-result-rank={index + 1}
            >
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="break-all text-lg font-black sm:text-2xl">
                  <Link href={href} className="hover:underline"
                    ref={index === visibleCount - PAGE_SIZE ? firstNewLink : null}>
                    {p.name}
                  </Link>
                </h3>
                <span className={`city-status border px-2 py-1 text-xs font-black ${status.label === "영업 중"
                  ? "border-[#7bba92] bg-[#e1fae9] text-[#155c3c]"
                  : status.label === "곧 종료"
                    ? "border-[#deb078] bg-[#fff0dc] text-[#6b4819]"
                    : "border-[#a9a39a] bg-[#f3eddf] text-[#685d4b]"}`}>
                  {status.label} · 시간표 기준
                </span>
                {gps && typeof p.distanceKm === "number" && (
                  <span className="ml-auto text-sm font-black">{Math.round(p.distanceKm * 1000)}m</span>
                )}
              </div>
              <p className="mt-2 flex items-start gap-1 break-all text-sm text-[var(--muted)]">
                <MapPin className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                {p.address || "주소 미등록"}
              </p>
              <div className="mt-4 flex flex-wrap items-center gap-2 lg:col-start-2 lg:row-start-1 lg:row-span-2 lg:mt-0 lg:w-80 lg:justify-end">
                {phone && (
                  <a href={`tel:${phone}`} className="city-button text-sm" aria-label={`${p.name}에 전화하기`}>
                    <Phone className="h-4 w-4" aria-hidden="true" /> 전화 확인
                  </a>
                )}
                <Link href={href} className="city-button city-button-secondary text-sm">
                  상세·길찾기 <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
                <p className="basis-full text-xs text-[var(--muted)] lg:text-right">
                  {phone ? "영업 여부와 재고는 방문 전 전화로 확인해 주세요." : "등록된 전화번호가 없습니다."}
                </p>
              </div>
            </article>
          );
        })}
      </div>
      {visibleCount < sorted.length && (
        <button type="button" aria-controls="home-pharmacy-list" onClick={() => setVisibleCount(visibleCount + PAGE_SIZE)}
          className="city-button city-button-secondary mt-4 w-full">
          {Math.min(PAGE_SIZE, sorted.length - visibleCount)}곳 더 보기 ({visibleCount}/{sorted.length})
        </button>
      )}
    </section>
  );
}
