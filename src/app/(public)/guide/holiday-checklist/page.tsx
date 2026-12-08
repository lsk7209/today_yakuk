import Link from "next/link";
import type { Metadata } from "next";
import { buildArticleJsonLd } from "@/lib/seo";

const metaTitle = "공휴일에 문 여는 약국 찾는 법: 공식 조회와 전화 확인";
const metaDescription =
  "공휴일에는 E-GEN 또는 대한약사회 휴일지킴이약국에서 방문 날짜와 시간에 맞는 후보를 찾고, 출발 전에 약국에 전화해 도착 예정 시각에도 운영하는지 확인하세요.";

export const metadata: Metadata = {
  title: metaTitle,
  description: metaDescription,
  alternates: { canonical: "/guide/holiday-checklist" },
  openGraph: {
    title: metaTitle,
    description: metaDescription,
    url: "/guide/holiday-checklist",
    images: ["/og-image.svg"],
  },
};

const checklist = [
  "공식 검색에서 방문 날짜와 시간에 맞는 후보 찾기",
  "길찾기로 도착 예정 시각 확인",
  "출발 전 전화로 도착 시각의 운영 여부와 필요한 약의 재고 확인",
  "통화가 안 되거나 운영을 확인하지 못하면 다른 후보 찾기",
];

const steps = [
  {
    title: "1) 공식 검색에서 공휴일 약국 후보 찾기",
    detail:
      "E-GEN 또는 대한약사회 휴일지킴이약국에서 지역과 방문 날짜·시간을 확인하세요. 연휴라면 날짜마다 운영시간이 다를 수 있습니다.",
  },
  {
    title: "2) 길찾기로 도착 시각 검증",
    detail:
      "전화하기 전에 지도에서 예상 도착 시각을 확인하세요. 처방전을 가져가고 마감에 가까우면 조제 접수가 가능한지도 함께 물어보세요.",
  },
  {
    title: "3) 전화로 영업·재고 재확인",
    detail:
      "공휴일에는 조기 마감이나 임시 휴업이 있을 수 있습니다. 출발 전에 전화해 도착 예정 시각에도 운영하는지와 필요한 약의 재고를 확인하세요.",
  },
  {
    title: "4) 반경 확장 및 대체 약국 확보",
    detail:
      "전화가 연결되지 않거나 운영을 확인하지 못하면 영업 중이라고 단정하지 말고 이동 가능한 다른 후보를 확인하세요.",
  },
];

const faqs = [
  {
    q: "약국오늘에 표시된 시간만 보고 방문해도 되나요?",
    a: "약국오늘의 등록 시간표는 참고용입니다. 당일에 갱신되거나 실제로 영업 중임을 보장하지 않습니다. 출발 전에 해당 약국에 전화해 확인하세요.",
  },
  {
    q: "거리 정보는 어떻게 계산되나요?",
    a: "브라우저 위치 기반 직선거리를 표시합니다. 실제 이동 시간은 길찾기로 확인하세요.",
  },
  {
    q: "위치 권한 없이도 찾을 수 있나요?",
    a: "네. 권한을 주면 거리/반경 검색이 가능하고, 거부 시에는 지역 리스트(예: 서울 전체 목록)로 바로 탐색할 수 있습니다.",
  },
];

export default function GuideHolidayChecklistPage() {
  const articleJsonLd = buildArticleJsonLd({
    title: metaTitle,
    description: metaDescription,
    slug: "/guide/holiday-checklist",
    type: "Article",
  });
  const breadcrumbJsonLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "홈", item: "https://todaypharm.kr/" },
      { "@type": "ListItem", position: 2, name: "가이드", item: "https://todaypharm.kr/guide" },
      { "@type": "ListItem", position: 3, name: "공휴일 약국 체크리스트", item: "https://todaypharm.kr/guide/holiday-checklist" },
    ],
  };
  const howToJsonLd = {
    "@context": "https://schema.org",
    "@type": "HowTo",
    name: metaTitle,
    description: metaDescription,
    url: "https://todaypharm.kr/guide/holiday-checklist",
    step: steps.map((s, i) => ({
      "@type": "HowToStep",
      position: i + 1,
      name: s.title,
      text: s.detail,
    })),
  };

  const faqJsonLd = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faqs.map((faq) => ({
      "@type": "Question",
      name: faq.q,
      acceptedAnswer: {
        "@type": "Answer",
        text: faq.a,
      },
    })),
  };

  return (
    <div className="city-page city-route-article py-10 sm:py-14 space-y-10">
      <header className="space-y-3">
        <p className="text-sm font-semibold text-brand-700">가이드 · 공휴일</p>
        <p className="city-eyebrow">FIELD GUIDE / PHARMACY</p>
        <h1 className="text-3xl font-bold leading-tight">{metaTitle}</h1>
        <p className="text-base text-[var(--muted)] leading-relaxed">{metaDescription}</p>
        <div className="flex flex-wrap gap-2" role="group" aria-label="공식 공휴일 약국 검색">
          <a
            href="https://www.e-gen.or.kr/egen/holiday_medical.do"
            className="inline-flex items-center rounded-full bg-brand-600 px-4 py-2 text-sm font-semibold text-white shadow hover:bg-brand-700"
          >
            E-GEN에서 약국 찾기
          </a>
          <a
            href="https://www.pharm114.or.kr/"
            className="inline-flex items-center rounded-full border border-[var(--border)] bg-white px-4 py-2 text-sm font-semibold text-[var(--foreground)] hover:border-brand-200"
          >
            대한약사회 휴일지킴이약국에서 찾기
          </a>
        </div>
      </header>

      <section aria-labelledby="holiday-in-practice" className="city-card border border-[var(--border)] bg-white p-6 space-y-4">
        <h2 id="holiday-in-practice" className="text-xl font-semibold">검색 결과를 보고 어디로 갈지 정하는 법</h2>
        <dl className="space-y-3 text-[var(--muted)]">
          <div>
            <dt className="font-semibold text-[var(--foreground)]">평소 영업시간만 보일 때</dt>
            <dd>평일 시간표로 공휴일 운영을 판단하지 마세요. 방문할 날짜의 운영 안내를 찾아보고, 확인되지 않으면 출발 전에 전화하세요.</dd>
          </div>
          <div>
            <dt className="font-semibold text-[var(--foreground)]">검색 결과가 서로 다르거나 후보가 없을 때</dt>
            <dd>약국 이름뿐 아니라 주소가 같은지 먼저 확인하세요. 전화로 확인되지 않으면 가까운 인접 지역까지 넓혀 새 후보를 찾으세요. 검색 결과가 없다는 것이 주변 약국이 모두 쉰다는 뜻은 아닙니다.</dd>
          </div>
          <div>
            <dt className="font-semibold text-[var(--foreground)]">마감에 가까운 경우</dt>
            <dd>예를 들어 화면에 오후 6시 마감으로 나오고 오후 5시 50분 도착 예정이라면, “5시 50분쯤 도착하는데 그때도 방문 가능한가요?”라고 물어보세요. 처방전을 가져간다면 조제 접수가 가능한지도 확인하세요.</dd>
          </div>
        </dl>
        <Link href="/guide/call-scripts" className="inline-block font-semibold text-brand-700 underline underline-offset-4">약국에 전화할 때 쓸 문장 더 보기</Link>
      </section>

      <section className="city-card border bg-emerald-50 p-6 space-y-3">
        <h2 className="text-xl font-semibold text-brand-800">빠른 체크리스트</h2>
        <ul className="list-disc list-inside space-y-1 text-emerald-900">
          {checklist.map((item) => (
            <li key={item} className="leading-relaxed">
              {item}
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-4">
        {steps.map((step) => (
          <div
            key={step.title}
            className="city-card border border-[var(--border)] bg-white p-6 space-y-2"
          >
            <h2 className="text-xl font-semibold">{step.title}</h2>
            <p className="text-[var(--muted)] leading-relaxed">{step.detail}</p>
          </div>
        ))}
      </section>

      <section className="space-y-4">
        <h2 className="text-xl font-semibold">자주 묻는 질문</h2>
        <div className="space-y-3">
          {faqs.map((faq) => (
            <div
              key={faq.q}
              className="city-card border border-[var(--border)] bg-white p-4"
            >
              <h3 className="font-semibold text-[var(--foreground)] mb-1">{faq.q}</h3>
              <p className="text-sm text-[var(--muted)] leading-relaxed">{faq.a}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="city-card border border-[var(--border)] bg-white p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-xl font-semibold">다음 단계</h2>
            <p className="text-sm text-[var(--muted)]">
              약국오늘의 주변·지역 검색은 후보 위치를 확인하는 데 활용하세요. 공휴일 운영 여부는 공식 검색과 전화로 다시 확인하세요.
            </p>
          </div>
          <div className="flex gap-2">
            <Link
              href="/nearby"
              className="inline-flex items-center rounded-full bg-brand-600 px-4 py-2 text-sm font-semibold text-white shadow hover:bg-brand-700"
            >
              내 주변 찾기
            </Link>
            <Link
              href="/서울/전체"
              className="inline-flex items-center rounded-full border border-[var(--border)] bg-white px-4 py-2 text-sm font-semibold text-[var(--foreground)] hover:border-brand-200"
            >
              서울 리스트
            </Link>
          </div>
        </div>
      </section>

      <section className="city-card border bg-brand-50/40 p-6 space-y-3">
        <h2 className="text-lg font-bold text-gray-900">관련 블로그</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <Link href="/blog/holiday-pharmacy-open-check" className="city-card border border-white bg-white p-4 hover:border-brand-200 transition-all">
            <p className="text-sm font-bold text-gray-900 hover:text-brand-700">공휴일에 약국이 열려 있나요? 빠른 확인 방법</p>
            <p className="text-xs text-gray-500 mt-1">E-GEN·대한약사회 검색과 출발 전 전화 확인</p>
          </Link>
          <Link href="/blog/pharmacy-visit-checklist-3" className="city-card border border-white bg-white p-4 hover:border-brand-200 transition-all">
            <p className="text-sm font-bold text-gray-900 hover:text-brand-700">약국 방문 전 확인 3가지</p>
            <p className="text-xs text-gray-500 mt-1">영업·재고·처방전 유효기간 점검</p>
          </Link>
        </div>
      </section>

      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(howToJsonLd) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(articleJsonLd) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(faqJsonLd) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbJsonLd) }}
      />
    </div>
  );
}
