"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { trackAnalyticsEvent } from "@/lib/client-analytics";

const offers = [
  {
    id: "powerbank",
    title: "길찾기 중 배터리가 걱정된다면",
    description: "휴대하기 편한 10,000mAh 보조배터리 옵션을 비교해 보세요.",
    action: "쿠팡에서 보조배터리 비교",
    href: "https://link.coupang.com/a/jwsVxdoZcy",
  },
  {
    id: "shopping_bag",
    title: "가방에 넣어 두는 접이식 장바구니",
    description: "외출 중 짐이 늘어났을 때 펼쳐 쓰기 좋은 크기를 찾아보세요.",
    action: "쿠팡에서 접이식 장바구니 비교",
    href: "https://link.coupang.com/a/jwtBK6Jjcy",
  },
  {
    id: "pouch",
    title: "가방 속 소지품을 한곳에",
    description: "충전 케이블과 작은 소지품을 따로 담을 지퍼 파우치를 비교해 보세요.",
    action: "쿠팡에서 휴대용 파우치 비교",
    href: "https://link.coupang.com/a/jwtCU0lZRI",
  },
] as const;

// Monday, December 14 at 00:00 Korea Standard Time.
const firstWeek = Date.UTC(2026, 11, 13, 15);
const weekMilliseconds = 7 * 24 * 60 * 60 * 1000;

function currentOfferIndex() {
  return Math.max(0, Math.floor((Date.now() - firstWeek) / weekMilliseconds)) % offers.length;
}

function subscribeToWeek(onChange: () => void) {
  const timer = window.setInterval(onChange, 60_000);
  return () => window.clearInterval(timer);
}

export default function GuideAffiliateOffer() {
  const index = useSyncExternalStore(subscribeToWeek, currentOfferIndex, () => null);
  const card = useRef<HTMLElement>(null);
  const offer = index === null ? null : offers[index];

  useEffect(() => {
    if (!offer || !card.current || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting || entry.intersectionRatio < 0.5) return;
      trackAnalyticsEvent(`guide_affiliate_view_${offer.id}`, {});
      observer.disconnect();
    }, { threshold: 0.5 });
    observer.observe(card.current);
    return () => observer.disconnect();
  }, [offer]);

  if (!offer || process.env.NEXT_PUBLIC_MIGRATION_STAGING === "1") return null;

  return (
    <aside ref={card} className="city-panel space-y-3" aria-labelledby="guide-affiliate-title">
      <p className="text-sm text-gray-700">
        이 게시물은 쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다.
      </p>
      <h2 id="guide-affiliate-title" className="text-xl font-black text-gray-900">{offer.title}</h2>
      <p className="text-sm text-gray-700">{offer.description}</p>
      <a
        className="city-button city-button-secondary"
        href={offer.href}
        rel="sponsored nofollow noopener noreferrer"
        target="_blank"
        onClick={() => trackAnalyticsEvent(`guide_affiliate_click_${offer.id}`, {})}
      >
        {offer.action}
      </a>
    </aside>
  );
}
