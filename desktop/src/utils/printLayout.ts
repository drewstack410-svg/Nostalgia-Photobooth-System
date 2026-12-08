export interface Size {
  width: number;
  height: number;
}

export interface Rect extends Size {
  x: number;
  y: number;
}

export interface Grid {
  rows: number;
  cols: number;
}

export interface ImageDataLike extends Size {
  data: ArrayLike<number>;
}

export type PrintCutMode = "standard" | "dnp-2-inch-cut";

// ─────────────────────────────────────────────────────────────────────
// PAPER SIZES (300 DPI native print area)
// ─────────────────────────────────────────────────────────────────────
// Every template declares which paper size it was DESIGNED for, and
// the print canvas is sized to those exact pixel dimensions. This is
// the convention every established photobooth app follows
// (LumaBooth, dslrBooth, Darkroom Booth, Sparkbooth): render at
// native, don't stretch a landscape composite onto portrait paper
// and pray the driver does the right thing.
//
// Dimensions come from the DNP DS-RX1's documented Print Area table
// (DNP-DS-RX1_DS-RX1HS_Manual_English.pdf, p.22) — these are the
// REAL printable areas, not the nominal "1800×1200" everyone reaches
// for. Matching them eliminates the ~22 px scale the driver
// otherwise applies, which is the source of "white gutter on one
// edge" complaints in DNP forum threads.
export type PaperSize =
  | "4x6-landscape" // (4x6) — 6×4 native landscape, the default
  | "4x6-portrait" //  (4x6) printed portrait
  | "2x6-portrait" //  PR(4x6) cut to 2×6 strip, or designed-for-strip
  | "6x8-portrait" //  6×8 native portrait (DS620-class media)
  | "6x8-landscape" // 6×8 printed landscape (8×6)
  | "8x4-portrait" //  4×8 tall (8×4 media, portrait)
  | "8x4-landscape" // 8×4 wide
  | "3.96x2.64-portrait"
  | "3.96x2.64-landscape"
  | "a3-portrait" //   A3 (297×420 mm) — newspaper sheets on an A3 printer
  | "a3-landscape"
  | "custom";

/** Preset families shown in the template size picker (not orientation). */
export type PaperFamily =
  | "4x6"
  | "6x8"
  | "8x4"
  | "3.96x2.64"
  | "2x6"
  | "a3"
  | "custom";

export type PaperOrientation = "portrait" | "landscape";

export interface PaperSizeSpec extends Size {
  /** Logical inch dimensions for diagnostics / driver paper-size mapping. */
  inchesWide: number;
  inchesTall: number;
  /** Friendly label for UI. */
  label: string;
  /**
   * Which `paperLayout` to pass the printer driver. The driver flips
   * `PageSettings.Landscape` based on this — if the canvas is
   * portrait but Landscape is left true, the driver rotates the
   * image 90° and we get a sideways print.
   */
  driverLayout: "landscape" | "portrait";
}

/** Nominal design DPI for sizes without a measured DNP imageable area. */
export const PAPER_DESIGN_DPI = 300;

function inchesToPxSpec(
  inchesWide: number,
  inchesTall: number,
  label: string,
): PaperSizeSpec {
  const w = Math.max(0.5, Math.min(24, inchesWide));
  const h = Math.max(0.5, Math.min(24, inchesTall));
  return {
    width: Math.round(w * PAPER_DESIGN_DPI),
    height: Math.round(h * PAPER_DESIGN_DPI),
    inchesWide: w,
    inchesTall: h,
    label,
    driverLayout: w >= h ? "landscape" : "portrait",
  };
}

export const PAPER_SIZES: Record<Exclude<PaperSize, "custom">, PaperSizeSpec> = {
  // Dimensions are the DS-RX1's TRUE imageable area: 1844×1240 for a
  // 4×6 at 300 DPI (confirmed against both the DNP Print Area table
  // and the upstream PhotoboothProject pipeline, which renders to the
  // exact driver imageable area to avoid the residual fit-to-page
  // scale that causes one-edge white gutters on dye-subs). NOT the
  // nominal 1800×1200.
  "4x6-landscape": {
    width: 1844,
    height: 1240,
    inchesWide: 6,
    inchesTall: 4,
    label: "4×6 landscape",
    driverLayout: "landscape",
  },
  "4x6-portrait": {
    width: 1240,
    height: 1844,
    inchesWide: 4,
    inchesTall: 6,
    label: "4×6 portrait",
    driverLayout: "portrait",
  },
  "2x6-portrait": {
    // Single-strip DESIGN size — one half of a 4×6 portrait sheet
    // (1240 ÷ 2 = 620 wide) at full height. The 2-inch cut slices the
    // 1240×1844 sheet at x = 620, so each physical strip is 620×1844
    // ≈ 2.07" × 6.15". The print composite renders on the full 4×6
    // portrait sheet and duplicates this strip into both halves.
    width: 620,
    height: 1844,
    inchesWide: 2,
    inchesTall: 6,
    label: "2×6 strip",
    driverLayout: "portrait",
  },
  // 6×8 media (DNP DS620-class). Nominal 300 DPI area — 1800×2400
  // portrait / 2400×1800 landscape. The operator must load 6×8 media
  // and set the driver's paper size to 6×8 for these to print at the
  // right size (same operator step as the DNP 2-inch cut).
  "6x8-portrait": {
    width: 1800,
    height: 2400,
    inchesWide: 6,
    inchesTall: 8,
    label: "6×8 portrait",
    driverLayout: "portrait",
  },
  "6x8-landscape": {
    width: 2400,
    height: 1800,
    inchesWide: 8,
    inchesTall: 6,
    label: "8×6 landscape",
    driverLayout: "landscape",
  },
  "8x4-portrait": inchesToPxSpec(4, 8, "4×8 portrait"),
  "8x4-landscape": inchesToPxSpec(8, 4, "8×4 landscape"),
  "3.96x2.64-portrait": inchesToPxSpec(2.64, 3.96, "2.64×3.96 portrait"),
  "3.96x2.64-landscape": inchesToPxSpec(3.96, 2.64, "3.96×2.64 landscape"),
  // 297 × 420 mm at 300 DPI.
  "a3-portrait": {
    width: 3508,
    height: 4961,
    inchesWide: 11.69,
    inchesTall: 16.54,
    label: "A3 portrait",
    driverLayout: "portrait",
  },
  "a3-landscape": {
    width: 4961,
    height: 3508,
    inchesWide: 16.54,
    inchesTall: 11.69,
    label: "A3 landscape",
    driverLayout: "landscape",
  },
};

/** Sheet newspaper-booth templates are printed on. */
export const NEWSPAPER_PAPER_SIZE: PaperSize = "a3-portrait";

/** UI chips for the template size editor. */
export const PAPER_FAMILY_OPTIONS: Array<{
  value: PaperFamily;
  label: string;
  /** Short hint under the chip. */
  hint?: string;
}> = [
  { value: "4x6", label: "4×6" },
  { value: "6x8", label: "6×8" },
  { value: "8x4", label: "8×4" },
  { value: "3.96x2.64", label: "3.96×2.64" },
  { value: "2x6", label: "2×6", hint: "Strip" },
  { value: "a3", label: "A3", hint: "Newspaper" },
  { value: "custom", label: "Custom" },
];

export function paperSizeFromFamily(
  family: PaperFamily,
  orientation: PaperOrientation,
): PaperSize {
  if (family === "custom") return "custom";
  if (family === "2x6") return "2x6-portrait";
  return `${family}-${orientation}` as PaperSize;
}

export function paperFamilyOf(paperSize?: PaperSize): PaperFamily {
  if (!paperSize || paperSize === "custom") return paperSize === "custom" ? "custom" : "4x6";
  if (paperSize.startsWith("4x6")) return "4x6";
  if (paperSize.startsWith("6x8")) return "6x8";
  if (paperSize.startsWith("8x4")) return "8x4";
  if (paperSize.startsWith("3.96x2.64")) return "3.96x2.64";
  if (paperSize.startsWith("2x6")) return "2x6";
  if (paperSize.startsWith("a3")) return "a3";
  return "4x6";
}

export function paperOrientationOf(
  paperSize?: PaperSize,
  widthIn?: number,
  heightIn?: number,
): PaperOrientation {
  if (paperSize === "custom") {
    const w = widthIn ?? 4;
    const h = heightIn ?? 6;
    return w >= h ? "landscape" : "portrait";
  }
  if (!paperSize) return "portrait";
  return paperSize.includes("landscape") ? "landscape" : "portrait";
}

export interface PaperSource {
  paperSize?: PaperSize;
  /** Custom sheet width in inches (used when paperSize is `"custom"`). */
  paperWidthIn?: number;
  /** Custom sheet height in inches (used when paperSize is `"custom"`). */
  paperHeightIn?: number;
}

/**
 * Look up a paper size's pixel canvas. Returns 4×6-landscape as a
 * safe default if the spec is missing — same behaviour as the old
 * `getPrintCanvasSize()` it replaces.
 */
export function getPaperSizePx(
  paperSize?: PaperSize,
  customInches?: { widthIn?: number; heightIn?: number },
): PaperSizeSpec {
  if (paperSize === "custom") {
    return inchesToPxSpec(
      customInches?.widthIn ?? 4,
      customInches?.heightIn ?? 6,
      "Custom",
    );
  }
  return (
    PAPER_SIZES[(paperSize ?? "4x6-landscape") as Exclude<PaperSize, "custom">] ??
    PAPER_SIZES["4x6-landscape"]
  );
}

/** Resolve sheet pixels from a template (or draft) that may be custom-sized. */
export function resolveTemplatePaper(t?: PaperSource | null): PaperSizeSpec {
  return getPaperSizePx(t?.paperSize, {
    widthIn: t?.paperWidthIn,
    heightIn: t?.paperHeightIn,
  });
}

export function isPaperSize(value: unknown): value is PaperSize {
  if (typeof value !== "string") return false;
  if (value === "custom") return true;
  return value in PAPER_SIZES;
}

/**
 * Deprecated — kept so any old call sites still compile. New code
 * should consult the template's `paperSize` and call
 * `getPaperSizePx()` instead. Returns just `{ width, height }` to
 * preserve the original contract (its older callers destructured
 * those two fields).
 *
 * @deprecated Use `getPaperSizePx(template.paperSize)`.
 */
export function getPrintCanvasSize(_mode: PrintCutMode): Size {
  const spec = getPaperSizePx("4x6-landscape");
  return { width: spec.width, height: spec.height };
}

/**
 * Minimal structural shape of a Template needed to lay its cells out.
 * Declared here rather than importing the store's `Template` so this
 * module stays dependency-free (the store already type-imports
 * `PaperSize` from here). `Template` is structurally assignable.
 */
export interface TemplateLayoutSpec {
  paperSize?: PaperSize;
  paperWidthIn?: number;
  paperHeightIn?: number;
  photoCount?: number;
  frameRows?: number;
  frameCols?: number;
  cellMargin?: number;
  cellGap?: number;
  cellZoom?: number;
  fitMode?: "cover" | "contain";
  /** Hand-placed occupancy slots from the admin layout editor. */
  cells?: Array<{ x: number; y: number; w: number; h: number; rotation?: number }> | null;
  frameImageUrl?: string;
}

/**
 * How a capture sits inside an occupancy slot (layout-editor canvas or
 * a detected frame window). Those rectangles ARE the photo box — fill
 * them cover-fit and never shrink. `cellZoom` below 1 used to inset
 * every photo and leave white/cream around it inside the film window.
 */
export function occupancyFill(
  template: Pick<TemplateLayoutSpec, "cellZoom" | "fitMode" | "cells">,
  hasSlotRects: boolean,
): { zoom: number; fitMode: "cover" | "contain" } {
  const hasOccupancy =
    hasSlotRects || (template.cells?.length ?? 0) > 0;
  return {
    zoom: Math.max(0.1, template.cellZoom ?? 1),
    fitMode: template.fitMode ?? (hasOccupancy ? "cover" : "contain"),
  };
}

/**
 * Fallback grid for legacy templates that never got explicit
 * rows/cols. Mirrors PrintingView.vue's `bestLandscapeGrid` so a
 * template with no grid previews exactly the way it prints.
 */
function bestLandscapeGrid(n: number): Grid {
  if (n <= 1) return { cols: 1, rows: 1 };
  if (n === 2) return { cols: 2, rows: 1 };
  if (n === 3) return { cols: 3, rows: 1 };
  if (n <= 4) return { cols: 2, rows: 2 };
  if (n <= 6) return { cols: 3, rows: 2 };
  return { cols: 4, rows: 2 };
}

/** Explicit frameRows/frameCols win; otherwise derive from photoCount. */
export function getTemplateGrid(t: TemplateLayoutSpec): Grid {
  const hasGrid =
    t.frameRows != null &&
    t.frameCols != null &&
    t.frameRows > 0 &&
    t.frameCols > 0;
  return hasGrid
    ? { rows: t.frameRows as number, cols: t.frameCols as number }
    : bestLandscapeGrid(Math.max(1, t.photoCount ?? 1));
}

/**
 * Photo-cell rectangles for ONE print area of a template, in the paper
 * size's native pixels, row-major (cell i holds capture i).
 *
 * Mirrors PrintingView.vue's composite math — including the default
 * margin/gap split, which differs by path: the frame-PNG branch
 * defaults to 24 while the frameless branch defaults to 0.
 *
 * Deliberately models ONE print area, not the 2x6 cut sheet's
 * duplicated halves — a preview should show the single strip the
 * customer walks away with.
 */
export function getTemplateCellRects(t: TemplateLayoutSpec): Rect[] {
  const sheet = resolveTemplatePaper(t);
  const { rows, cols } = getTemplateGrid(t);
  const dflt = t.frameImageUrl ? 24 : 0;
  const margin = t.cellMargin ?? dflt;
  const gap = t.cellGap ?? dflt;
  const innerW = sheet.width - margin * 2 - gap * (cols - 1);
  const innerH = sheet.height - margin * 2 - gap * (rows - 1);
  if (innerW <= 0 || innerH <= 0) return [];
  const cellW = innerW / cols;
  const cellH = innerH / rows;
  const rects: Rect[] = [];
  for (let i = 0; i < rows * cols; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    rects.push({
      x: margin + col * (cellW + gap),
      y: margin + row * (cellH + gap),
      width: cellW,
      height: cellH,
    });
  }
  return rects;
}

/**
 * Pull neighboring photo slots apart until there is at least `gap`
 * pixels of the sheet between them. Slots that are already farther
 * apart are left alone, so a frame that has its own gutters is not
 * inset a second time. Flush detected windows pick up the template
 * Gap this way.
 */
export function enforceMinGap(
  slots: Array<{ x: number; y: number; width: number; height: number }>,
  gap: number,
): void {
  if (!(gap > 0) || slots.length < 2) return;
  const overlaps = (a0: number, a1: number, b0: number, b1: number) =>
    Math.min(a1, b1) - Math.max(a0, b0) >
    Math.min(a1 - a0, b1 - b0) * 0.35;

  const pull = (
    ordered: typeof slots,
    horizontal: boolean,
  ) => {
    for (let i = 0; i < ordered.length; i++) {
      const a = ordered[i];
      for (let j = i + 1; j < ordered.length; j++) {
        const b = ordered[j];
        if (horizontal) {
          if (b.x >= a.x + a.width + gap) continue;
          if (!overlaps(a.y, a.y + a.height, b.y, b.y + b.height)) continue;
          const space = b.x - (a.x + a.width);
          if (space >= gap) continue;
          const half = (gap - space) / 2;
          a.width = Math.max(1, a.width - half);
          b.x += half;
          b.width = Math.max(1, b.width - half);
        } else {
          if (b.y >= a.y + a.height + gap) continue;
          if (!overlaps(a.x, a.x + a.width, b.x, b.x + b.width)) continue;
          const space = b.y - (a.y + a.height);
          if (space >= gap) continue;
          const half = (gap - space) / 2;
          a.height = Math.max(1, a.height - half);
          b.y += half;
          b.height = Math.max(1, b.height - half);
        }
      }
    }
  };

  pull(
    [...slots].sort((a, b) => a.x - b.x || a.y - b.y),
    true,
  );
  pull(
    [...slots].sort((a, b) => a.y - b.y || a.x - b.x),
    false,
  );
}

export function getDnpTwoInchCutPanelRects(canvas: Size): Rect[] {
  // Two strip panels SIDE-BY-SIDE (left and right), each 900×1200 px.
  // The DNP cutter slices VERTICALLY at x = canvas.width / 2 so the
  // left half becomes one physical strip and the right half becomes the
  // other. Each panel is portrait-oriented (900×1200 = 3:4), so photos
  // can be drawn stacked top-to-bottom in the natural reading order —
  // no post-blit rotation is required. The user then views each cut
  // strip in its native portrait orientation with subjects heads-up.
  const panelWidth = canvas.width / 2;
  return [
    { x: 0, y: 0, width: panelWidth, height: canvas.height },
    { x: panelWidth, y: 0, width: panelWidth, height: canvas.height },
  ];
}

export function fitRectContain(source: Size, container: Rect): Rect {
  if (
    source.width <= 0 ||
    source.height <= 0 ||
    container.width <= 0 ||
    container.height <= 0
  ) {
    return { x: container.x, y: container.y, width: 0, height: 0 };
  }

  const scale = Math.min(
    container.width / source.width,
    container.height / source.height,
  );
  const width = source.width * scale;
  const height = source.height * scale;

  return {
    x: container.x + (container.width - width) / 2,
    y: container.y + (container.height - height) / 2,
    width,
    height,
  };
}

export function fitImageContain(image: Size, slot: Rect): Rect {
  return fitRectContain(image, slot);
}

export function mapRectToTarget(
  rect: Rect,
  source: Size,
  target: Rect,
): Rect {
  const scaleX = target.width / source.width;
  const scaleY = target.height / source.height;
  return {
    x: target.x + rect.x * scaleX,
    y: target.y + rect.y * scaleY,
    width: rect.width * scaleX,
    height: rect.height * scaleY,
  };
}

export function mapRectsToTarget(
  rects: Rect[],
  source: Size,
  target: Rect,
): Rect[] {
  return rects.map((rect) => mapRectToTarget(rect, source, target));
}

export function insetRect(rect: Rect, inset: number): Rect {
  const xInset = Math.min(Math.max(inset, 0), rect.width / 2);
  const yInset = Math.min(Math.max(inset, 0), rect.height / 2);
  return {
    x: rect.x + xInset,
    y: rect.y + yInset,
    width: rect.width - xInset * 2,
    height: rect.height - yInset * 2,
  };
}

export function gridSlotRects(
  frameRect: Rect,
  grid: Grid,
  options: {
    outerInsetRatio?: number;
    gapRatio?: number;
  } = {},
): Rect[] {
  const rows = Math.max(1, Math.floor(grid.rows));
  const cols = Math.max(1, Math.floor(grid.cols));
  const outerInsetRatio = options.outerInsetRatio ?? 0.08;
  const gapRatio = options.gapRatio ?? 0.045;
  const insetX = frameRect.width * outerInsetRatio;
  const insetY = frameRect.height * outerInsetRatio;
  const gapX = frameRect.width * gapRatio;
  const gapY = frameRect.height * gapRatio;
  const contentX = frameRect.x + insetX;
  const contentY = frameRect.y + insetY;
  const contentW = Math.max(0, frameRect.width - insetX * 2);
  const contentH = Math.max(0, frameRect.height - insetY * 2);
  const slotW = Math.max(0, (contentW - gapX * (cols - 1)) / cols);
  const slotH = Math.max(0, (contentH - gapY * (rows - 1)) / rows);
  const rects: Rect[] = [];

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      rects.push({
        x: contentX + col * (slotW + gapX),
        y: contentY + row * (slotH + gapY),
        width: slotW,
        height: slotH,
      });
    }
  }

  return rects;
}

export function findLightSlotRects(
  imageData: ImageDataLike,
  grid: Grid,
  options: {
    threshold?: number;
    minAreaRatio?: number;
  } = {},
): Rect[] {
  const { width, height, data } = imageData;
  // Default threshold is 215 (was 242) so common cream/eggshell slot
  // placeholders register as "light". Real frames often use warm cream
  // like #FBF2DE (251,242,222) — a 242 cutoff fails on the 222 blue
  // channel, so the probe returned 0 slots and the photo got fitted to a
  // slightly-too-small grid rect, leaving a thin white halo around each
  // image. 215 still rejects typical tan/beige borders (e.g. #BFB49D =
  // 191,180,157) because every channel must be ≥ threshold.
  const threshold = options.threshold ?? 215;
  const minArea = width * height * (options.minAreaRatio ?? 0.01);
  const expectedCount = Math.max(1, Math.floor(grid.rows) * Math.floor(grid.cols));
  const visited = new Uint8Array(width * height);
  const components: Array<Rect & { area: number; touchesEdge: boolean }> = [];

  const isLight = (pixelIndex: number) => {
    const i = pixelIndex * 4;
    const alpha = data[i + 3] ?? 255;
    return (
      alpha > 180 &&
      (data[i] ?? 0) >= threshold &&
      (data[i + 1] ?? 0) >= threshold &&
      (data[i + 2] ?? 0) >= threshold
    );
  };

  for (let start = 0; start < width * height; start++) {
    if (visited[start] || !isLight(start)) continue;

    let minX = width;
    let minY = height;
    let maxX = 0;
    let maxY = 0;
    let area = 0;
    let touchesEdge = false;
    const queue = [start];
    visited[start] = 1;

    for (let q = 0; q < queue.length; q++) {
      const idx = queue[q];
      const x = idx % width;
      const y = Math.floor(idx / width);
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
      area++;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
        touchesEdge = true;
      }

      const neighbors = [
        x > 0 ? idx - 1 : -1,
        x < width - 1 ? idx + 1 : -1,
        y > 0 ? idx - width : -1,
        y < height - 1 ? idx + width : -1,
      ];

      for (const next of neighbors) {
        if (next < 0 || visited[next] || !isLight(next)) continue;
        visited[next] = 1;
        queue.push(next);
      }
    }

    if (!touchesEdge && area >= minArea) {
      components.push({
        x: minX,
        y: minY,
        width: maxX - minX + 1,
        height: maxY - minY + 1,
        area,
        touchesEdge,
      });
    }
  }

  return components
    .sort((a, b) => b.area - a.area)
    .slice(0, expectedCount)
    .sort((a, b) => (a.y === b.y ? a.x - b.x : a.y - b.y))
    .map(({ x, y, width, height }) => ({ x, y, width, height }));
}
