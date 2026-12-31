import polaroidFrameLandscape from "@/assets/Polaroid frame landscape.png";
import polaroidFramePortrait from "@/assets/Polaroid frame portrait.png";
import type { Template } from "@/stores/photobooth";
import { resolveTemplatePaper } from "@/utils/printLayout";

export function isPolaroidTemplate(
  t: Pick<Template, "boothModes"> | null | undefined,
): boolean {
  return Boolean(t?.boothModes?.includes("polaroid"));
}

/**
 * Fixed Polaroid frame (portrait or landscape) based on template orientation/paper size.
 * Returns null for non-Polaroid templates.
 */
export function fixedPolaroidFrameUrl(
  t:
    | Pick<
        Template,
        "boothModes" | "layout" | "paperSize" | "paperWidthIn" | "paperHeightIn"
      >
    | null
    | undefined,
): string | null {
  if (!isPolaroidTemplate(t)) return null;
  const paper = resolveTemplatePaper(t);
  if (paper.w > paper.h) return polaroidFrameLandscape;
  if (paper.h > paper.w) return polaroidFramePortrait;
  if (t?.layout === "horizontal") return polaroidFrameLandscape;
  return polaroidFramePortrait;
}

/**
 * Resolves the effective frame image URL: uses the template's uploaded frame
 * if present, otherwise defaults to the fixed Polaroid frame (landscape or portrait).
 */
export function effectiveTemplateFrameUrl(
  t:
    | Pick<
        Template,
        | "boothModes"
        | "layout"
        | "paperSize"
        | "paperWidthIn"
        | "paperHeightIn"
        | "frameImageUrl"
      >
    | null
    | undefined,
): string {
  return t?.frameImageUrl || fixedPolaroidFrameUrl(t) || "";
}
