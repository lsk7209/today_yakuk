import Link from "next/link";

export default function AdminNotFound() {
  return (
    <div className="py-16 text-center">
      <h1 className="text-2xl font-bold">페이지를 찾을 수 없습니다</h1>
      <p className="mt-4 text-gray-600">관리자 페이지 주소를 확인해 주세요.</p>
      <Link href="/admin" className="mt-6 inline-block text-blue-700 underline">대시보드로 돌아가기</Link>
    </div>
  );
}
