import { Pharmacy, PharmacyIntelligenceReport } from "@/types/pharmacy";
import {
  DAY_KEYS,
  formatHHMM, hasRegisteredHours,
  getOperatingStatus,
  getSeoulNow,
} from "./hours";
import { getSiteUrl } from "./site-url";
import { hasValidPhone } from "./pharmacy-indexability";

const siteUrl = getSiteUrl();

const DAY_TO_SCHEMA: Record<string, string> = {
  mon: "https://schema.org/Monday",
  tue: "https://schema.org/Tuesday",
  wed: "https://schema.org/Wednesday",
  thu: "https://schema.org/Thursday",
  fri: "https://schema.org/Friday",
  sat: "https://schema.org/Saturday",
  sun: "https://schema.org/Sunday",
  holiday: "https://schema.org/PublicHolidays",
};

export function dynamicTitle(pharmacy: Pharmacy) {
  const now = getSeoulNow();
  const day = now.getDay();
  const hour = now.getHours();
  const region =
    pharmacy.city ||
    pharmacy.province ||
    (pharmacy.address ? pharmacy.address.split(" ")[0] : "추천");

  if (hour >= 20) {
    return `${pharmacy.name} - ${region} 심야·야간 약국`;
  }
  if (day === 0 || day === 6) {
    return `${pharmacy.name} - ${region} 휴일지킴이 문 여는 약국`;
  }
  return `${pharmacy.name} - ${region} 약국`;
}

export function dynamicDescription(pharmacy: Pharmacy) {
  return `${pharmacy.name}은 ${
    pharmacy.address || `${pharmacy.province ?? ""} ${pharmacy.city ?? ""}`
  }에 위치해 있습니다. 등록된 요일별 영업시간을 확인하고, 공휴일·임시휴무·실제 운영 여부는 방문 전 전화로 확인하세요.`;
}

export function generateDescription(pharmacy: Pharmacy) {
  const status = getOperatingStatus(pharmacy.operating_hours);
  const now = getSeoulNow();
  const dayLabel = ["일", "월", "화", "수", "목", "금", "토"][now.getDay()];
  const todayKey = DAY_KEYS[now.getDay()];
  const closeText = formatHHMM(pharmacy.operating_hours?.[todayKey]?.close ?? "");
  const openText = formatHHMM(pharmacy.operating_hours?.[todayKey]?.open ?? "");
  const region = pharmacy.province && pharmacy.city
    ? `${pharmacy.province} ${pharmacy.city}`
    : pharmacy.address;

  return [
    `${pharmacy.name}은 ${region}에 위치한 지역 약국으로, ${dayLabel}요일 영업시간은 ${openText || "미등록"} ~ ${closeText || "미등록"}입니다.`,
    `현재 상태는 '${status.label}'이며, 전화(${pharmacy.tel ?? "번호 미등록"}) 또는 지도 안내를 통해 빠르게 방문하실 수 있습니다.`,
    `야간·주말 운영 여부는 등록된 영업시간을 기준으로 계산하며 실제 현장과 다를 수 있습니다.`,
    `방문 전 전화로 실제 운영 여부와 필요한 의약품의 재고를 확인해 주세요.`,
  ];
}

export function buildOpeningHoursSpecification(pharmacy: Pharmacy) {
  const hours = pharmacy.operating_hours;
  if (!hours) return [];
  return Object.entries(hours)
    .filter(([day, slot]) => Boolean(DAY_TO_SCHEMA[day]) && hasRegisteredHours(slot))
    .map(([day, slot]) => ({
      "@type": "OpeningHoursSpecification",
      dayOfWeek: DAY_TO_SCHEMA[day] ?? day,
      opens: formatHHMM(slot?.open),
      closes: formatHHMM(slot?.close),
    }));
}

export function buildPharmacyJsonLd(
  pharmacy: Pharmacy,
  intelligence?: PharmacyIntelligenceReport | null,
) {
  const openingHoursSpecification = buildOpeningHoursSpecification(pharmacy);

  void intelligence;

  return {
    "@context": "https://schema.org",
    "@type": ["Pharmacy", "LocalBusiness"],
    name: pharmacy.name,
    description: dynamicDescription(pharmacy),
    telephone: hasValidPhone(pharmacy.tel) ? pharmacy.tel : undefined,
    address: {
      "@type": "PostalAddress",
      streetAddress: pharmacy.address,
      addressCountry: "KR",
      addressRegion: pharmacy.province,
      addressLocality: pharmacy.city,
    },
    geo:
      pharmacy.latitude && pharmacy.longitude
        ? {
            "@type": "GeoCoordinates",
            latitude: pharmacy.latitude,
            longitude: pharmacy.longitude,
          }
        : undefined,
    url: `${siteUrl}/pharmacy/${pharmacy.hpid}`,
    openingHoursSpecification,
  };
}

export function buildArticleJsonLd(params: {
  title: string;
  description: string;
  slug: string;
  type?: "Article" | "BlogPosting";
  datePublished?: string | null;
  dateModified?: string;
}) {
  const { title, description, slug, type = "BlogPosting", datePublished, dateModified } = params;
  const url = `${siteUrl}${slug.startsWith("/") ? slug : `/${slug}`}`;
  return {
    "@context": "https://schema.org",
    "@type": type,
    headline: title,
    description,
    ...(datePublished && { datePublished }),
    ...(dateModified && { dateModified }),
    mainEntityOfPage: url,
    url,
    inLanguage: "ko-KR",
    author: {
      "@type": "Organization",
      name: "약국오늘",
      url: siteUrl,
    },
    publisher: {
      "@type": "Organization",
      name: "약국오늘",
      url: siteUrl,
      logo: {
        "@type": "ImageObject",
        url: `${siteUrl}/icon`,
      },
    },
  };
}


/**
 * Shortens a meta description without cutting a word, time or phone number
 * in half (for example "월 21:00 - 2..."). Cuts at the last space before the
 * limit and appends an ellipsis; text already within the limit is returned
 * with whitespace collapsed.
 */
export function truncateMetaDescription(input: string, maxLength = 155): string {
  const text = input.replace(/\s+/g, " ").trim();
  if (text.length <= maxLength) return text;
  const room = maxLength - 1;
  const head = text.slice(0, room + 1);
  const lastSpace = head.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor(room * 0.6) ? head.slice(0, lastSpace) : text.slice(0, room);
  return `${cut.replace(/[\s,·:;\-–—(]+$/u, "")}…`;
}
