export const LENS_DRAG_MIME = "application/x-simpleflow-lens";

export type LensCategory = "architecture" | "review" | "testing" | "verification" | "default";

export function getLensCategory(lens?: { tags: string[] }): LensCategory {
  if (!lens) return "default";
  const tags = lens.tags.map((t) => t.toLowerCase());
  if (tags.includes("architecture") || tags.includes("probe") || tags.includes("refactor")) {
    return "architecture";
  }
  if (tags.includes("testing")) return "testing";
  if (tags.includes("verification")) return "verification";
  if (tags.includes("review") || tags.includes("maintainability")) return "review";
  return "default";
}
