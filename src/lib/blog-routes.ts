export const STATIC_BLOG_SLUGS = [
  "holiday-pharmacy-open-check",
  "pharmacy-visit-checklist-3",
  "prescription-holiday-guide",
  "night-pharmacy-3steps",
  "kids-fever-medicine-comparison",
  "pharmacy-faq-top10",
  "hypertension-diabetes-holiday-tips",
  "lost-prescription-action-guide",
  "prescription-prep-tips",
  "digestion-hangover-pharmacy-guide",
  "pregnancy-pharmacy-guide",
  "skin-trouble-first-aid-kit",
  "summer-first-aid-kit",
  "omega3-selection-guide",
  "probiotics-selection-guide",
  "vitamin-d-deficiency-guide",
  "lutein-astaxanthin-guide",
  "magnesium-deficiency-guide",
];

// Static pages and legacy redirects take precedence over /blog/[slug].
// A DB article with the same slug has its own page only under /hub.
const reservedSlugs = new Set([
  ...STATIC_BLOG_SLUGS,
  "data-update-2026-08",
  "medicine-permit-label-reading-guide",
  "supplement-additives-label-guide",
  "supplement-label-reading-guide",
  "night-pharmacy-checklist",
  "night-radius-tips",
  "holiday-open-pharmacy-tips",
  "kids-fever-meds-check",
]);

// Legacy content_queue rows may have a NULL slug.
export function hasPostSlug(post: { slug: unknown }): boolean {
  const slug = post?.slug;
  return typeof slug === "string" && slug.trim() !== "" && slug !== "." && slug !== "..";
}

export function publishedPostPath(slug: string): string {
  const section = reservedSlugs.has(slug.toLowerCase()) ? "hub" : "blog";
  return `/${section}/${encodeURIComponent(slug)}`;
}
