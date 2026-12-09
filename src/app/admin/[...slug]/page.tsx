import type { Metadata } from "next";
import { notFound } from "next/navigation";

export const metadata: Metadata = {
  title: "페이지를 찾을 수 없습니다 | 관리자",
  alternates: { canonical: null },
  robots: { index: false, follow: false },
};

export default function AdminNotFound() {
  notFound();
}
