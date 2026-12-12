import type { Metadata } from "next";
import { getPublishedContentBySlug } from "@/lib/data/content";
import { getBlogFeaturedImage } from "@/lib/blog-image";
import { publishedPostPath } from "@/lib/blog-routes";
import { getSiteUrl } from "@/lib/site-url";

const siteUrl = getSiteUrl();

export async function generatePostMetadata(slug: string): Promise<Metadata> {
  const post = await getPublishedContentBySlug(slug);

  if (!post) {
    return {
      title: "페이지를 찾을 수 없습니다",
      alternates: { canonical: null },
      robots: { index: false, follow: false },
      openGraph: null,
      twitter: null,
    };
  }

  // 로컬 featured 이미지 확인 (절대 경로 URL이 필요하므로 도메인 붙임)
  const featuredImagePath = getBlogFeaturedImage(
    post.slug,
    post.title,
    post.image_url,
  );
  const absoluteFeaturedImage = featuredImagePath.startsWith("http")
    ? featuredImagePath
    : `${siteUrl}${featuredImagePath}`;

  const ogImages = [];
  if (absoluteFeaturedImage) {
    ogImages.push({
      url: absoluteFeaturedImage,
      width: 1200,
      height: 630,
      alt: post.title,
    });
  }

  const canonical = publishedPostPath(post.slug);
  const description =
    post.ai_summary && post.ai_summary.length > 160
      ? post.ai_summary.substring(0, 157) + "..."
      : post.ai_summary || "약국오늘 블로그에서 건강 정보를 확인하세요.";

  return {
    title: post.title,
    description,
    alternates: {
      canonical,
    },
    openGraph: {
      title: post.title,
      description,
      type: "article",
      url: canonical,
      images: ogImages,
    },
    twitter: {
      card: "summary_large_image",
      title: post.title,
      description,
      images: [absoluteFeaturedImage],
    },
  };
}
