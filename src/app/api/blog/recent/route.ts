import { connection, NextResponse } from "next/server";
import { getTursoClient, parseJson } from "@/lib/turso";

export const revalidate = 3600;

export async function GET() {
  if (!process.env.TURSO_DATABASE_URL) await connection();
  try {
    const db = getTursoClient();
    const result = await db.execute({
      sql: `SELECT slug, title, ai_summary, published_at, image_url FROM content_queue
            WHERE status = 'published'
            ORDER BY CASE WHEN published_at IS NULL THEN 1 ELSE 0 END, published_at DESC
            LIMIT 4`,
      args: [],
    });

    const posts = result.rows.map((r) => ({
      slug: r.slug as string,
      title: r.title as string,
      ai_summary: r.ai_summary as string | null,
      published_at: r.published_at as string | null,
      image_url: parseJson(r.image_url, r.image_url as string | null),
    }));

    return NextResponse.json(posts, {
      headers: { "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=3600" },
    });
  } catch {
    console.error("recent_blog_query_failed");
    return NextResponse.json({ message: "최근 글을 불러올 수 없습니다." }, {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }
}
