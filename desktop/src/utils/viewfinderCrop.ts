/**
 * Shared viewfinder crop: 3:2 camera frame, then the dimmed side bars
 * that match the selected template cell. Used by still capture, strip
 * video compose, and anything else that must agree with the live preview.
 */

import {
  resolveTemplatePaper,
  type TemplateLayoutSpec,
} from "./printLayout";
import { cellCaptureIndex, templateShotCount } from "./photoLayoutFile";

/** 3:2 — the photobooth capture / live-view box. */
export const VIEW_ASPECT = 3 / 2;
/** Same 3:2 as a 3600×2400 still. */
export const PHOTO_ASPECT = 3600 / 2400;

export function highlightedViewRect(
  srcW: number,
  srcH: number,
  cropBarPct: number,
  cropBarVerticalPct = 0,
): { sx: number; sy: number; sw: number; sh: number } {
  let sx = 0;
  let sy = 0;
  let sw = srcW;
  let sh = srcH;
  const srcAspect = srcW / srcH;
  if (srcAspect > VIEW_ASPECT + 0.001) {
    sw = srcH * VIEW_ASPECT;
    sx = (srcW - sw) / 2;
  } else if (srcAspect < VIEW_ASPECT - 0.001) {
    sh = srcW / VIEW_ASPECT;
    sy = (srcH - sh) / 2;
  }
  const bar = Math.max(0, Math.min(0.45, cropBarPct / 100));
  if (bar > 0) {
    sx += sw * bar;
    sw *= 1 - 2 * bar;
  }
  const vBar = Math.max(0, Math.min(0.45, cropBarVerticalPct / 100));
  if (vBar > 0) {
    sy += sh * vBar;
    sh *= 1 - 2 * vBar;
  }
  sx = Math.max(0, Math.round(sx));
  sy = Math.max(0, Math.round(sy));
  sw = Math.max(1, Math.min(srcW - sx, Math.round(sw)));
  sh = Math.max(1, Math.min(srcH - sy, Math.round(sh)));
  return { sx, sy, sw, sh };
}

/** Same crop CameraView bakes into `dataUrl` before the print composite. */
export function cropDataUrlToHighlightedView(
  dataUrl: string,
  cropBarPct: number,
  cropBarVerticalPct = 0,
): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const srcW = img.naturalWidth;
      const srcH = img.naturalHeight;
      if (srcW < 2 || srcH < 2) {
        resolve(dataUrl);
        return;
      }
      const r = highlightedViewRect(srcW, srcH, cropBarPct, cropBarVerticalPct);
      if (r.sw >= srcW && r.sh >= srcH) {
        resolve(dataUrl);
        return;
      }
      const canvas = document.createElement("canvas");
      canvas.width = r.sw;
      canvas.height = r.sh;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        resolve(dataUrl);
        return;
      }
      ctx.drawImage(img, r.sx, r.sy, r.sw, r.sh, 0, 0, r.sw, r.sh);
      resolve(canvas.toDataURL("image/jpeg", 0.92));
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

/** How the current shot is framed: cell shape, plus that slot's zoom and pan. */
export interface ShotFraming {
  /** Side-bar width, percent of the 3:2 view. Aspect only — zoom is separate. */
  cropBarPercent: number;
  /** Top/bottom bar height, percent of the 3:2 view, when the cell is wider than 3:2. */
  cropBarVerticalPercent: number;
  zoom: number;
  offsetX: number;
  offsetY: number;
}

type FramingCell = {
  w: number;
  h: number;
  shot?: number;
  zoom?: number;
  offsetX?: number;
  offsetY?: number;
};

/**
 * Framing for one capture. The side bars match that shot's cell shape.
 * Zoom, across, and down are the same values the print composite applies
 * inside the cell, so the guest poses in the picture that will print.
 */
export function shotFramingForTemplate(
  t:
    | (TemplateLayoutSpec & {
        cellOffsetX?: number;
        cellOffsetY?: number;
        cells?: FramingCell[] | null;
      })
    | null
    | undefined,
  shotIndex = 0,
): ShotFraming {
  const neutral: ShotFraming = {
    cropBarPercent: 16.6667,
    cropBarVerticalPercent: 0,
    zoom: 1,
    offsetX: 0,
    offsetY: 0,
  };
  if (!t) return neutral;

  const sheet = resolveTemplatePaper(t);
  const cells = t.cells ?? [];
  const shots = templateShotCount(t);
  const shot = Math.max(0, shotIndex);
  const cell =
    cells.find((c, i) => cellCaptureIndex(c, i, shots) === shot % Math.max(1, shots)) ??
    cells[shot];

  let cellW: number;
  let cellH: number;
  if (cell && cell.w > 0 && cell.h > 0) {
    cellW = cell.w * sheet.width;
    cellH = cell.h * sheet.height;
  } else {
    const cols = Math.max(1, t.frameCols ?? 1);
    const rows = Math.max(1, t.frameRows ?? 1);
    const margin = t.cellMargin ?? 24;
    const gap = t.cellGap ?? 24;
    cellW = (sheet.width - margin * 2 - gap * (cols - 1)) / cols;
    cellH = (sheet.height - margin * 2 - gap * (rows - 1)) / rows;
  }
  const ownZoom = cell?.zoom;
  const zoom =
    typeof ownZoom === "number" && ownZoom > 0
      ? ownZoom
      : Math.max(0.1, t.cellZoom ?? 1);
  const offsetX =
    typeof cell?.offsetX === "number" ? cell.offsetX : (t.cellOffsetX ?? 0);
  const offsetY =
    typeof cell?.offsetY === "number" ? cell.offsetY : (t.cellOffsetY ?? 0);

  let cropBarPercent = neutral.cropBarPercent;
  let cropBarVerticalPercent = 0;
  if (cellW > 0 && cellH > 0) {
    const cellAspect = cellW / cellH;
    if (cellAspect < PHOTO_ASPECT) {
      const visibleW = cellAspect / PHOTO_ASPECT;
      cropBarPercent = Math.max(0, (1 - visibleW) / 2) * 100;
      cropBarVerticalPercent = 0;
    } else {
      cropBarPercent = 0;
      const visibleH = PHOTO_ASPECT / cellAspect;
      cropBarVerticalPercent = Math.max(0, (1 - visibleH) / 2) * 100;
    }
  }
  return { cropBarPercent, cropBarVerticalPercent, zoom, offsetX, offsetY };
}

/** Percent cropped off each side of the 3:2 view for this template. */
export function cropBarPercentForTemplate(
  t: TemplateLayoutSpec | null | undefined,
  shotIndex = 0,
): number {
  return shotFramingForTemplate(t, shotIndex).cropBarPercent;
}
