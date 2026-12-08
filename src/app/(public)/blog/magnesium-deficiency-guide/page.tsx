import type { Metadata } from "next";
import ConsultationGuide from "@/components/blog/ConsultationGuide";

const title = "마그네슘 제품 상담 전 확인할 것";
const intro = "현재 증상과 복용 중인 제품의 성분표를 정리해 약사·의료진에게 확인할 질문을 안내합니다.";

export const metadata: Metadata = {
  title,
  description: intro,
  alternates: { canonical: "/blog/magnesium-deficiency-guide" },
  openGraph: { title, description: intro, url: "/blog/magnesium-deficiency-guide", type: "article" },
};

export default function Page() {
  return (
    <ConsultationGuide
      title={title}
      intro={intro}
      correction="원문을 확인하지 않은 형태별 흡수율, 효과가 나타나는 기간, 일률적인 초기·유지 복용량과 복용 시간 추천을 삭제했습니다. 이전 안내의 복용 범위와 상한 수치도 서로 맞지 않아 철회했습니다. 눈떨림·경련·피로 등의 증상만으로 마그네슘 결핍을 판단하거나 제품을 고르지 마세요."
      checklist={[
        "증상이 시작된 시점과 반복되는 양상, 현재 진료·치료 중인 내용을 메모하세요.",
        "약·영양제·변비약 등 복용 중인 모든 제품의 포장과 성분표, 실제 복용량·시각을 준비하세요.",
        "마그네슘이 포함된 제품마다 성분명, 1회·1일 섭취 기준, 표시 함량과 단위를 구분해 적어두세요.",
        "검사를 받았다면 검사명·결과 수치·단위·검사일을 함께 가져가세요. 기존 처방을 임의로 바꾸지 말고 담당 의료진에게 확인하세요.",
      ]}
      faqs={[
        {
          question: "눈떨림이나 경련이 있으면 마그네슘을 먼저 먹어야 하나요?",
          answer: "이 글은 증상의 원인을 판단하지 않습니다. 증상이 시작된 시점과 동반 증상을 의료진에게 설명하고, 진료가 필요한지부터 확인하세요. 검색한 증상과 비슷하다는 이유로 결핍을 단정하지 마세요.",
        },
        {
          question: "제품마다 적힌 마그네슘 함량을 어떻게 비교하나요?",
          answer: "같은 섭취 기준과 단위로 표시된 수치인지 먼저 확인해야 합니다. 성분명과 함량 표시 전체를 약사에게 보여주고, 표시가 화합물의 양인지 마그네슘 성분의 양인지 구분해 달라고 요청하세요.",
        },
        {
          question: "여러 제품이나 변비약에 마그네슘이 겹치면 어떻게 하나요?",
          answer: "제품 이름만으로 중복 여부를 판단하지 말고 성분표와 실제 사용 기록을 모두 보여주세요. 각 제품의 사용 목적과 기존 처방을 함께 확인한 뒤 추가 사용 여부를 약사·의료진과 상담하세요.",
        },
        {
          question: "복용량이나 복용 시간을 바꾸기 전에 무엇을 알려야 하나요?",
          answer: "치료 중인 질환, 복용 중인 약·영양제, 검사 결과와 현재 불편한 증상을 함께 전달하세요. 이 글은 공통 복용량이나 간격을 제시하지 않으며, 개인 상황에 맞는 사용 여부는 담당 전문가에게 확인해야 합니다.",
        },
      ]}
      sources={[
        { label: "의약품안전나라 — 의약품의 제품별 허가사항 확인", url: "https://nedrug.mfds.go.kr/" },
        { label: "식품안전나라 — 건강기능식품 신고정보 확인", url: "https://www.foodsafetykorea.go.kr/" },
      ]}
    />
  );
}
