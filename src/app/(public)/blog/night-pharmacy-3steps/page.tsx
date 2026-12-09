import type { Metadata } from "next";
import Link from "next/link";
import { JsonLd, buildFAQSchema, buildBreadcrumbSchema } from "@/components/seo/json-ld";
import { buildArticleJsonLd } from "@/lib/seo";
import { getSiteUrl } from "@/lib/site-url";

const TITLE = "야간 약국 찾는 법: 심야에 문 연 약국 찾기 3단계";
const DESCRIPTION = "등록 시간표로 약국 후보를 찾고, 전화로 실제 운영과 재고를 확인한 뒤 길찾기와 대체 약국을 준비하는 방법을 안내합니다.";
const CANONICAL = "/blog/night-pharmacy-3steps";
export const metadata: Metadata = {
  title: TITLE, description: DESCRIPTION,
  alternates: { canonical: CANONICAL },
  openGraph: { title: TITLE, description: DESCRIPTION, url: CANONICAL, type: "article", images: ["/og-image.svg"] },
};
const faqItems = [
  { question: "등록 시간표에 영업 중이라고 나오면 바로 출발해도 되나요?", answer: "시간표는 현장 확인 결과가 아닙니다. 전화로 오늘 운영 여부, 조제 접수 마감과 필요한 약의 재고를 확인한 뒤 출발하세요." },
  { question: "위치 권한을 허용하지 않아도 약국을 찾을 수 있나요?", answer: "홈에서 지역명 또는 약국명으로 검색하거나 지역별 목록으로 이동할 수 있습니다. 위치 권한은 현재 위치 검색을 선택할 때 사용합니다." },
  { question: "전화 연결이 안 되거나 주변에 후보가 없으면 어떻게 하나요?", answer: "운영 여부를 확인하지 못한 것으로 보고 다른 후보와 더 넓은 반경을 확인하세요. 응급의료포털이나 휴일지킴이약국에서도 후보를 찾아 전화로 확인할 수 있습니다. 응급상황이 의심되면 약국 검색을 기다리지 말고 119에 도움을 요청하세요." },
];

export default function Page() {
  const siteUrl = getSiteUrl();
  return <article className="city-page city-route-article max-w-3xl py-12 space-y-8">
    <JsonLd id="article-schema" data={buildArticleJsonLd({title: TITLE, description: DESCRIPTION, slug: CANONICAL})} />
    <JsonLd id="faq-schema" data={buildFAQSchema(faqItems)} />
    <JsonLd id="breadcrumb-schema" data={buildBreadcrumbSchema([{name:"홈",url:siteUrl},{name:"블로그",url:`${siteUrl}/blog`},{name:TITLE,url:`${siteUrl}${CANONICAL}`}])} />
    <header className="space-y-4">
      <p className="city-eyebrow">약국 방문 · 야간 탐색</p>
      <h1 className="text-3xl sm:text-4xl font-black leading-tight">{TITLE}</h1>
      <p>{DESCRIPTION}</p>
      <Link href="/nearby" className="city-button inline-flex px-5 py-3" data-analytics-event="content_to_nearby_click" data-source-surface="night_guide" data-cta-placement="article_top">내 주변 야간약국 바로 찾기</Link>
    </header>
    <section className="city-card border p-5 space-y-2">
      <h2 className="text-xl font-bold">숫자보다 출발할 약국의 상태를 확인하세요</h2>
      <p>이전 안내에 있던 전국·지역별 야간 운영 약국 수와 비율, 수요 증가 수치는 집계 원문과 기준을 확인하지 못해 삭제했습니다. 공공심야약국 지정 여부, 등록 시간표의 야간 운영, 오늘 실제 운영은 서로 다른 정보입니다.</p>
      <p>이 글에는 현장 확인이나 약사 검수 완료를 표시하지 않습니다. 후보를 찾는 절차와 방문 전 확인할 질문을 제공합니다.</p>
    </section>
    <section className="space-y-3">
      <h2 className="text-2xl font-bold">1. 위치 또는 지역명으로 후보 찾기</h2>
      <p>현재 위치를 사용할 수 있다면 내 주변 약국 찾기에서 위치 검색을 선택하세요. 위치를 허용하지 않거나 조회가 실패하면 홈에서 지역명·약국명으로 검색하거나 지역별 목록을 이용할 수 있습니다.</p>
      <p>근처 결과가 부족하면 탐색 반경을 넓히고 거리순으로 비교하세요. 표시된 거리는 좌표 사이의 직선거리이며 실제 도로·도보 이동거리와 다릅니다.</p>
      <Link href="/" className="underline font-bold">지역명·약국명으로 검색하기</Link>
    </section>
    <section className="space-y-3">
      <h2 className="text-2xl font-bold">2. 등록 시간표와 당일 운영을 구분하기</h2>
      <p>후보의 상세 페이지에서 오늘뿐 아니라 요일별 시간표와 정보가 없는 항목을 확인하세요. 미등록 시간은 휴무를 뜻하지 않습니다. 공휴일·임시휴무·휴게시간과 실제 접수 마감은 등록 시간표만으로 확정할 수 없습니다.</p>
      <p>자정을 넘는 일정은 전날 시작한 영업일 수 있습니다. 오늘 저녁에 시작하는 시간표와 현재 적용 중인 전날 심야 시간표를 구분하고, 이동 도중 마감될 가능성도 전화로 확인하세요.</p>
      <p>내 주변 화면의 종료 임박순은 등록 시간표를 비교하는 기능입니다. 현장 실시간 확인이나 운영 보장이 아닙니다.</p>
    </section>
    <section className="space-y-3">
      <h2 className="text-2xl font-bold">3. 전화 확인 후 길찾기와 대체 후보 준비하기</h2>
      <ul className="list-disc pl-5 space-y-2">
        <li>“지금 방문해도 되나요? 오늘 몇 시까지 접수하나요?”라고 실제 운영과 접수 마감을 물어보세요.</li>
        <li>필요한 제품명이나 처방전의 약 이름을 전달하고 취급·재고와 준비할 서류를 확인하세요. 재고가 있다는 것과 본인에게 적합하다는 것은 별개의 판단입니다.</li>
        <li>안내받은 약국명·주소를 다시 확인하고 길찾기를 실행하세요. 건물 출입구·주차·휠체어 접근이 필요하면 함께 문의하세요.</li>
        <li>연결이 안 되면 운영 여부 미확인 상태입니다. 다른 후보를 찾아 확인하고, 응급상황이 의심되면 119에 도움을 요청하세요.</li>
      </ul>
      <Link href="/guide/call-scripts" className="underline font-bold">전화로 확인할 질문 보기</Link>
    </section>
    <section className="space-y-4">
      <h2 className="text-2xl font-bold">자주 묻는 질문</h2>
      {faqItems.map(faq => <div key={faq.question} className="city-card border p-5 space-y-2"><h3 className="font-bold">{faq.question}</h3><p>{faq.answer}</p></div>)}
    </section>
    <section className="space-y-3">
      <h2 className="text-xl font-bold">다른 탐색 경로와 정보의 한계</h2>
      <p>아래는 다른 후보를 확인할 수 있는 경로입니다. 기관 홈페이지 링크 자체를 특정 통계나 오늘 운영의 검증 근거로 사용하지 않습니다.</p>
      <ul className="list-disc pl-5 space-y-2"><li><a className="underline" href="https://www.e-gen.or.kr/" target="_blank" rel="noopener noreferrer">응급의료포털</a></li><li><a className="underline" href="https://www.pharm114.or.kr/" target="_blank" rel="noopener noreferrer">휴일지킴이약국</a></li></ul>
      <Link href="/guide/night-weekend" className="underline font-bold">야간·주말 방문 확인 가이드</Link>
    </section>
  </article>;
}
