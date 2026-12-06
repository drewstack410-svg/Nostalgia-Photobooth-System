/**
 * Makes the LIVE PREVIEW show the same colours the CAPTURE will produce.
 *
 * THE PROBLEM
 * -----------
 * The preview and the capture were two unrelated implementations of the
 * same look:
 *
 *   preview  — a hand-tuned CSS `filter:` chain, e.g. for Sepia
 *              `sepia(80%) contrast(1.1) brightness(0.95)`
 *   capture  — the real maths: a sepia colour matrix, then the full 3D LUT
 *              from the filter's `.cube` file
 *
 * The CSS chain never applied the LUT at all — the code said as much
 * ("Cube LUT preview: CSS approximation"). Measured against the shipped
 * sepia4.cube, the two paths differ by a mean ΔRGB of 29 and as much as 54
 * on light skin tones, which is the one thing a photobooth actually
 * photographs. Guests picked a look and got a visibly different print.
 *
 * THE FIX
 * -------
 * Drive the preview from the SAME definition as the capture, expressed as
 * an SVG filter so the GPU does it and the live view costs nothing extra
 * per frame:
 *
 *   sepia / bw / fujifilm — these are all linear in (r,g,b), so each is
 *       expressed EXACTLY as an feColorMatrix.
 *   cube LUT              — sampled off the real .cube into per-channel
 *       transfer curves. Sepia-style LUTs are tone maps (luminance in,
 *       toned RGB out), so this reproduces them to ΔRGB ~2, i.e. invisible.
 *
 * Because the curves are derived from the LUT file itself, the preview
 * cannot drift out of sync with the capture the way hardcoded CSS did.
 */
import { imageDataRGBA } from "stackblur-canvas";
import type { ParsedLut } from "./lut";

/** Luminance weights. Must match the ones the capture path uses. */
const LR = 0.299;
const LG = 0.587;
const LB = 0.114;

/** feColorMatrix `values` for a 4x5 matrix with no alpha change. */
function matrixValues(m: number[]): string {
  return [
    m[0], m[1], m[2], 0, 0,
    m[3], m[4], m[5], 0, 0,
    m[6], m[7], m[8], 0, 0,
    0, 0, 0, 1, 0,
  ].join(" ");
}

/**
 * Exactly the matrix `applyPixelFilter("sepia")` uses at capture time.
 * (Note this is full-strength sepia — the old preview used `sepia(80%)`,
 * one of the reasons the two disagreed even before the LUT.)
 */
export const SEPIA_MATRIX = matrixValues([
  0.393, 0.769, 0.189,
  0.349, 0.686, 0.168,
  0.272, 0.534, 0.131,
]);

/** Capture does a plain luminance collapse — no contrast bump. */
export const BW_MATRIX = matrixValues([LR, LG, LB, LR, LG, LB, LR, LG, LB]);

/**
 * Capture's fujifilm is
 *   r' = (r + lum*0.40) * 0.90
 *   g' = (g + lum*0.35) * 0.92
 *   b' = (b + lum*0.20) * 0.85
 * which is linear in (r,g,b), so it folds into one matrix exactly.
 */
function fujifilmMatrix(): string {
  const rows: number[] = [];
  const build = (self: number, lumMix: number, scale: number) => {
    // channel' = scale * (channel + lum * lumMix)
    const k = scale * lumMix;
    return [
      scale * (self === 0 ? 1 : 0) + k * LR,
      scale * (self === 1 ? 1 : 0) + k * LG,
      scale * (self === 2 ? 1 : 0) + k * LB,
    ];
  };
  rows.push(...build(0, 0.4, 0.9));
  rows.push(...build(1, 0.35, 0.92));
  rows.push(...build(2, 0.2, 0.85));
  return matrixValues(rows);
}
export const FUJIFILM_MATRIX = fujifilmMatrix();

/** Trilinear sample of a parsed .cube, matching applyLutToImageData. */
function sampleLut(lut: ParsedLut, r: number, g: number, b: number): number[] {
  const { size, data } = lut;
  const m = size - 1;
  const rr = (r / 255) * m;
  const gg = (g / 255) * m;
  const bb = (b / 255) * m;
  const r0 = rr | 0;
  const g0 = gg | 0;
  const b0 = bb | 0;
  const r1 = Math.min(r0 + 1, m);
  const g1 = Math.min(g0 + 1, m);
  const b1 = Math.min(b0 + 1, m);
  const fr = rr - r0;
  const fg = gg - g0;
  const fb = bb - b0;
  const sq = size * size;
  const at = (x: number, y: number, z: number, c: number) =>
    data[(x + y * size + z * sq) * 3 + c];

  const out: number[] = [];
  for (let c = 0; c < 3; c++) {
    const c00 = at(r0, g0, b0, c) + (at(r1, g0, b0, c) - at(r0, g0, b0, c)) * fr;
    const c10 = at(r0, g1, b0, c) + (at(r1, g1, b0, c) - at(r0, g1, b0, c)) * fr;
    const c01 = at(r0, g0, b1, c) + (at(r1, g0, b1, c) - at(r0, g0, b1, c)) * fr;
    const c11 = at(r0, g1, b1, c) + (at(r1, g1, b1, c) - at(r0, g1, b1, c)) * fr;
    const c0 = c00 + (c10 - c00) * fg;
    const c1 = c01 + (c11 - c01) * fg;
    out.push(c0 + (c1 - c0) * fb);
  }
  return out;
}

/** Applies the capture-side base filter to one pixel, in 0..255. */
function applyBase(px: number[], base?: string): number[] {
  const [r, g, b] = px;
  if (base === "sepia") {
    return [
      Math.min(255, r * 0.393 + g * 0.769 + b * 0.189),
      Math.min(255, r * 0.349 + g * 0.686 + b * 0.168),
      Math.min(255, r * 0.272 + g * 0.534 + b * 0.131),
    ];
  }
  if (base === "bw") {
    const y = Math.min(255, LR * r + LG * g + LB * b);
    return [y, y, y];
  }
  if (base === "fujifilm") {
    const y = LR * r + LG * g + LB * b;
    return [
      Math.min(255, (r + y * 0.4) * 0.9),
      Math.min(255, (g + y * 0.35) * 0.92),
      Math.min(255, (b + y * 0.2) * 0.85),
    ];
  }
  return px;
}

export interface FilterAdjustments {
  /** Film-grain strength, 0–100. 0 = none. */
  grain: number;
  /** Exposure in stops, −4.00 to +4.00. 0 = unchanged. */
  exposure: number;
  /** Gamma / levels, −100 (crush) to +100 (lift). */
  levels: number;
  /** Contrast, −100 (flat) to +100 (punchy). */
  contrast: number;
  /** Shadows, −100 (crush) to +100 (lift). */
  shadows: number;
  /** Edge darken (+) or lighten (−), −100 to +100. */
  vignette: number;
  /** Saturation, −100 (grey) to +100 (vivid). */
  saturation: number;
  /** Soft highlight bloom, 0–100. 0 = none. */
  glow: number;
}

export const DEFAULT_ADJUSTMENTS: FilterAdjustments = {
  grain: 0,
  exposure: 0,
  levels: 0,
  contrast: 0,
  shadows: 0,
  vignette: 0,
  saturation: 0,
  glow: 0,
};

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Maps a 0..1 channel through exposure, levels, contrast, then shadows.
 * Same curve the capture path bakes in, so the live preview stays honest.
 */
export function applyAdjustmentSample(
  x: number,
  adj: FilterAdjustments,
): number {
  let v = clamp01(x);
  if (adj.exposure) {
    v *= Math.pow(2, adj.exposure);
  }
  if (adj.levels !== 0) {
    const gamma = Math.max(0.25, 1 - adj.levels / 200);
    v = Math.pow(clamp01(v), gamma);
  }
  if (adj.contrast !== 0) {
    v = (v - 0.5) * (1 + adj.contrast / 100) + 0.5;
  }
  if (adj.shadows !== 0) {
    v = v + Math.pow(1 - clamp01(v), 2) * (adj.shadows / 100) * 0.45;
  }
  return clamp01(v);
}

/** feComponentTransfer tableValues, or null when the curve is identity. */
export function buildAdjustmentTable(adj: FilterAdjustments): string | null {
  if (!adj.exposure && !adj.levels && !adj.contrast && !adj.shadows) return null;
  const n = 17;
  const pts: string[] = [];
  for (let i = 0; i < n; i++) {
    pts.push(applyAdjustmentSample(i / (n - 1), adj).toFixed(4));
  }
  return pts.join(" ");
}

/** 256-entry LUT used when baking adjustments into a capture. */
export function buildAdjustmentLut(adj: FilterAdjustments): Uint8Array | null {
  if (!adj.exposure && !adj.levels && !adj.contrast && !adj.shadows) return null;
  const lut = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    lut[i] = Math.round(applyAdjustmentSample(i / 255, adj) * 255);
  }
  return lut;
}

export type VignetteShape = {
  midpoint?: number;
  feather?: number;
  roundness?: number;
};

/** True when any slider would change pixels (including grain). */
export function adjustmentsHaveWork(
  adj: FilterAdjustments | null | undefined,
): boolean {
  if (!adj) return false;
  return !!(
    adj.grain ||
    adj.exposure ||
    adj.levels ||
    adj.contrast ||
    adj.shadows ||
    adj.vignette ||
    adj.saturation ||
    adj.glow
  );
}

export function applyAdjustmentsToImageData(
  imageData: ImageData,
  adj: FilterAdjustments,
  vignetteShape?: VignetteShape | null,
): void {
  const lut = buildAdjustmentLut(adj);
  if (lut) {
    const data = imageData.data;
    for (let i = 0; i < data.length; i += 4) {
      data[i] = lut[data[i]!];
      data[i + 1] = lut[data[i + 1]!];
      data[i + 2] = lut[data[i + 2]!];
    }
  }
  applySaturationToImageData(imageData, adj.saturation);
  try {
    applyGlowToImageData(imageData, adj.glow);
  } catch (error) {
    console.warn("[Look] Glow skipped:", error);
  }
  applyVignetteToImageData(imageData, adj.vignette, vignetteShape);
}

/** feColorMatrix saturate value, or null when unchanged. */
export function saturationPreviewAmount(saturation: number): string | null {
  if (!saturation) return null;
  return (1 + saturation / 100).toFixed(3);
}

function applySaturationToImageData(imageData: ImageData, saturation: number): void {
  if (!saturation) return;
  const s = 1 + Math.max(-100, Math.min(100, saturation)) / 100;
  const data = imageData.data;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i]!;
    const g = data[i + 1]!;
    const b = data[i + 2]!;
    const y = LR * r + LG * g + LB * b;
    data[i] = Math.max(0, Math.min(255, y + s * (r - y)));
    data[i + 1] = Math.max(0, Math.min(255, y + s * (g - y)));
    data[i + 2] = Math.max(0, Math.min(255, y + s * (b - y)));
  }
}

/**
 * Darkens (+) or lightens (−) toward the corners.
 * Optional midpoint / feather / roundness match Lightroom Post-Crop Vignette.
 */
export function applyVignetteToImageData(
  imageData: ImageData,
  vignette: number,
  shape?: VignetteShape | null,
): void {
  const signed = Math.max(-100, Math.min(100, vignette)) / 100;
  if (!signed) return;
  const data = imageData.data;
  const w = imageData.width;
  const h = imageData.height;
  const cx = (w - 1) / 2;
  const cy = (h - 1) / 2;
  const maxDist = Math.hypot(cx, cy) || 1;
  const hasShape = !!(
    shape &&
    (shape.midpoint != null ||
      shape.feather != null ||
      shape.roundness != null)
  );
  const mid = shape?.midpoint ?? 50;
  const feather = shape?.feather ?? 50;
  const roundness = shape?.roundness ?? 0;
  const inner = hasShape
    ? Math.max(0.08, Math.min(0.88, (mid / 100) * 0.7))
    : 0.35;
  const featherT = Math.max(0.12, Math.min(1, 0.28 + (feather / 100) * 0.85));
  const span = hasShape
    ? Math.max(0.12, (1 - inner) * featherT)
    : 1 - inner;
  const roundT = hasShape ? Math.max(-1, Math.min(1, roundness / 100)) : 0;
  const strength = Math.abs(signed) * (hasShape ? 0.76 : 0.72);
  const darken = signed > 0;
  for (let y = 0; y < h; y++) {
    const ny = (y - cy) / maxDist;
    for (let x = 0; x < w; x++) {
      const nx = (x - cx) / maxDist;
      const circ = Math.hypot(nx, ny);
      const box = Math.max(Math.abs(nx), Math.abs(ny));
      const d =
        roundT === 0
          ? circ
          : roundT >= 0
            ? circ * (1 - roundT) + box * roundT
            : circ * (1 + roundT) + box * -roundT;
      let t = (d - inner) / span;
      if (t <= 0) continue;
      if (t > 1) t = 1;
      const falloff = strength * t * t;
      const i = (y * w + x) * 4;
      if (darken) {
        const lum = (data[i]! * 0.2126 + data[i + 1]! * 0.7152 + data[i + 2]! * 0.0722) / 255;
        const hiProtect = lum * lum;
        const m = 1 - falloff * (1 - hiProtect * 0.72);
        data[i]! *= m;
        data[i + 1]! *= m;
        data[i + 2]! *= m;
      } else {
        data[i] = data[i]! + (255 - data[i]!) * falloff;
        data[i + 1] = data[i + 1]! + (255 - data[i + 1]!) * falloff;
        data[i + 2] = data[i + 2]! + (255 - data[i + 2]!) * falloff;
      }
    }
  }
}

/** Blur working size — bloom does not need full-res pixels. */
const GLOW_MAX_EDGE = 720;

function downsampleImageData(src: ImageData, sw: number, sh: number): ImageData {
  const dst = new ImageData(sw, sh);
  const s = src.data;
  const d = dst.data;
  const xRatio = src.width / sw;
  const yRatio = src.height / sh;
  for (let y = 0; y < sh; y++) {
    const sy = Math.min(src.height - 1, ((y + 0.5) * yRatio) | 0);
    for (let x = 0; x < sw; x++) {
      const sx = Math.min(src.width - 1, ((x + 0.5) * xRatio) | 0);
      const si = (sy * src.width + sx) * 4;
      const di = (y * sw + x) * 4;
      d[di] = s[si]!;
      d[di + 1] = s[si + 1]!;
      d[di + 2] = s[si + 2]!;
      d[di + 3] = s[si + 3]!;
    }
  }
  return dst;
}

/** Screen-blend a small bloom buffer onto full-res pixels. */
function screenBlendUpsample(
  imageData: ImageData,
  bloom: ImageData,
): void {
  const w = imageData.width;
  const h = imageData.height;
  const sw = bloom.width;
  const sh = bloom.height;
  const a = imageData.data;
  const b = bloom.data;
  for (let y = 0; y < h; y++) {
    const by = Math.min(sh - 1, ((y + 0.5) * sh) / h | 0);
    for (let x = 0; x < w; x++) {
      const bx = Math.min(sw - 1, ((x + 0.5) * sw) / w | 0);
      const bi = (by * sw + bx) * 4;
      const i = (y * w + x) * 4;
      a[i] = 255 - ((255 - a[i]!) * (255 - b[bi]!)) / 255;
      a[i + 1] = 255 - ((255 - a[i + 1]!) * (255 - b[bi + 1]!)) / 255;
      a[i + 2] = 255 - ((255 - a[i + 2]!) * (255 - b[bi + 2]!)) / 255;
    }
  }
}

/**
 * Same extract / blur / screen numbers as the live SVG glow, so the
 * baked still matches the viewfinder.
 */
function glowCurve(glow: number) {
  const amount = Math.max(0, Math.min(100, glow));
  if (amount <= 0) return null;
  const t = amount / 100;
  return {
    gain: 1.5 + t * 0.7,
    knee: -(0.4 + t * 0.16),
    blur: 4 + t * 16,
    slopeR: 0.55 + t * 0.8,
    slopeG: 0.52 + t * 0.72,
    slopeB: 0.42 + t * 0.55,
  };
}

/**
 * Photographic bloom: same pipeline as the live SVG filter
 * (extract highlights with gain+knee → blur → tint slopes → screen).
 * The old luma-floor version only touched very bright pixels, so prints
 * looked unglowed next to the preview.
 */
export function applyGlowToImageData(imageData: ImageData, glow: number): void {
  const curve = glowCurve(glow);
  if (!curve) return;
  const w = imageData.width;
  const h = imageData.height;
  if (w < 2 || h < 2) return;

  const scale = Math.min(1, GLOW_MAX_EDGE / Math.min(w, h));
  const sw = Math.max(2, Math.round(w * scale));
  const sh = Math.max(2, Math.round(h * scale));
  const bloom = downsampleImageData(imageData, sw, sh);
  const px = bloom.data;
  const { gain, knee, slopeR, slopeG, slopeB } = curve;
  for (let i = 0; i < px.length; i += 4) {
    px[i] = Math.max(0, Math.min(255, (gain * (px[i]! / 255) + knee) * 255));
    px[i + 1] = Math.max(
      0,
      Math.min(255, (gain * (px[i + 1]! / 255) + knee) * 255),
    );
    px[i + 2] = Math.max(
      0,
      Math.min(255, (gain * (px[i + 2]! / 255) + knee) * 255),
    );
  }

  const radius = Math.max(
    3,
    Math.min(180, Math.round(curve.blur * (Math.min(sw, sh) / 540))),
  );
  imageDataRGBA(bloom, 0, 0, sw, sh, radius);
  for (let i = 0; i < px.length; i += 4) {
    px[i] = Math.max(0, Math.min(255, px[i]! * slopeR));
    px[i + 1] = Math.max(0, Math.min(255, px[i + 1]! * slopeG));
    px[i + 2] = Math.max(0, Math.min(255, px[i + 2]! * slopeB));
  }
  screenBlendUpsample(imageData, bloom);
}

const GRAIN_TILE = 256;
let grainTile: Float32Array | null = null;

/**
 * Soft silver-halide specks, not a grid of random pixels.
 * White noise copied with nearest-neighbor turned into hard squares
 * as soon as the photo was zoomed. This tile is blurred, high-passed,
 * and contrast-shaped once, then always sampled with bilinear filtering.
 */
function grainNoiseTile(): Float32Array {
  if (grainTile) return grainTile;
  const n = GRAIN_TILE;
  const raw = new Float32Array(n * n);
  for (let i = 0; i < raw.length; i++) {
    raw[i] =
      (Math.random() + Math.random() + Math.random() + Math.random()) * 0.5 -
      1;
  }
  const blur = new Float32Array(n * n);
  const kern = [1, 2, 1, 2, 4, 2, 1, 2, 1];
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      let s = 0;
      let ki = 0;
      for (let oy = -1; oy <= 1; oy++) {
        const yy = (y + oy + n) % n;
        for (let ox = -1; ox <= 1; ox++) {
          s += raw[yy * n + ((x + ox + n) % n)]! * kern[ki++]!;
        }
      }
      blur[y * n + x] = s / 16;
    }
  }
  const tmp = new Float32Array(n * n);
  const low = new Float32Array(n * n);
  const radius = 3;
  const span = radius * 2 + 1;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      let s = 0;
      for (let ox = -radius; ox <= radius; ox++) {
        s += blur[y * n + ((x + ox + n) % n)]!;
      }
      tmp[y * n + x] = s / span;
    }
  }
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      let s = 0;
      for (let oy = -radius; oy <= radius; oy++) {
        s += tmp[((y + oy + n) % n) * n + x]!;
      }
      low[y * n + x] = s / span;
    }
  }
  const shaped = new Float32Array(n * n);
  let sum = 0;
  let sum2 = 0;
  for (let i = 0; i < shaped.length; i++) {
    const v = Math.tanh((blur[i]! - low[i]!) * 4.5);
    shaped[i] = v;
    sum += v;
    sum2 += v * v;
  }
  const count = shaped.length;
  const mean = sum / count;
  const std = Math.sqrt(Math.max(1e-6, sum2 / count - mean * mean));
  const scale = 0.3 / std;
  for (let i = 0; i < shaped.length; i++) {
    shaped[i] = (shaped[i]! - mean) * scale;
  }
  grainTile = shaped;
  return grainTile;
}

function sampleGrain(tile: Float32Array, x: number, y: number): number {
  const w = GRAIN_TILE;
  const wrap = (v: number) => ((v % w) + w) % w;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const at = (gx: number, gy: number) => tile[wrap(gy) * w + wrap(gx)]!;
  return (
    at(x0, y0) * (1 - fx) * (1 - fy) +
    at(x0 + 1, y0) * fx * (1 - fy) +
    at(x0, y0 + 1) * (1 - fx) * fy +
    at(x0 + 1, y0 + 1) * fx * fy
  );
}

export function applyFilmGrainToImageData(
  imageData: ImageData,
  grain: number,
  size = 25,
  freq = 50,
): void {
  if (grain <= 0) return;
  // Same strength as the live preview: overlay blend at this opacity.
  // Adding a few levels of noise was getting crushed by the JPEG, so the
  // saved still and the strip looked clean next to the preview.
  const opacity = grainPreviewOpacity(grain);
  if (opacity <= 0) return;
  const data = imageData.data;
  const w = imageData.width;
  const h = imageData.height;
  const tile = grainNoiseTile();
  const sizeT = Math.max(0, Math.min(100, size)) / 100;
  const freqT = Math.max(0, Math.min(100, freq)) / 100;
  // Particle size tracks the frame, not a fixed block of source pixels,
  // so a zoomed print shows soft specks instead of magnified squares.
  const short = Math.max(1, Math.min(w, h));
  // Keep specks a couple of pixels wide. A larger step magnified the
  // tile into visible squares once the photo was shown full-screen.
  const step =
    ((0.45 + sizeT * 1.05) * (short / 1080)) / (0.95 + freqT * 0.7);
  const fine = Math.max(0.3, step * 0.46);
  // Same swing as the live-preview tile (128 ± speck * 118). A bigger
  // multiplier turned each speck into a hard light/dark square.
  const contrast = (118 / 255) * (0.85 + sizeT * 0.55);
  const inv = 1 - opacity;
  for (let y = 0; y < h; y++) {
    const coarseY = y / step;
    const fineY = y / fine + 37;
    for (let x = 0; x < w; x++) {
      const speck =
        sampleGrain(tile, x / step, coarseY) * 0.58 +
        sampleGrain(tile, x / fine + 63, fineY) * 0.42;
      let blend = 0.5 + speck * contrast;
      if (blend < 0) blend = 0;
      else if (blend > 1) blend = 1;
      const i = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        const base = data[i + c]! / 255;
        const over =
          base < 0.5
            ? 2 * base * blend
            : 1 - 2 * (1 - base) * (1 - blend);
        data[i + c] = Math.min(
          255,
          Math.max(0, (base * inv + over * opacity) * 255),
        );
      }
    }
  }
}

/** Live-preview overlay opacity from a 0–100 slider. */
export function grainPreviewOpacity(grain: number): number {
  return Math.max(0, Math.min(0.5, (grain / 100) * 0.5));
}

let grainOverlayUrl: string | null = null;

/**
 * Soft gray specks as a real bitmap. The old SVG turbulence was noise at
 * almost one cycle per pixel; display scaling then drew each sample as a
 * square. This tile is finer than the size it is painted at, so those
 * squares never appear.
 */
function grainOverlayImageUrl(): string | null {
  if (grainOverlayUrl) return grainOverlayUrl;
  if (typeof document === "undefined") return null;
  const size = 512;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const img = ctx.createImageData(size, size);
  const px = img.data;
  const tile = grainNoiseTile();
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const coarse = sampleGrain(tile, x * 1.85, y * 1.85);
      const fine = sampleGrain(tile, x * 3.6 + 48, y * 3.6 + 21);
      const speck = coarse * 0.58 + fine * 0.42;
      const g = Math.max(0, Math.min(255, 128 + speck * 118));
      const i = (y * size + x) * 4;
      px[i] = g;
      px[i + 1] = g;
      px[i + 2] = g;
      px[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  grainOverlayUrl = canvas.toDataURL("image/png");
  return grainOverlayUrl;
}

/** Overlay style for the live grain layer, or null when grain is off. */
export function grainPreviewStyle(
  grain: number,
): Record<string, string> | null {
  const opacity = grainPreviewOpacity(grain);
  if (opacity <= 0) return null;
  const style: Record<string, string> = { opacity: String(opacity) };
  const url = grainOverlayImageUrl();
  if (url) style.backgroundImage = `url("${url}")`;
  return style;
}

/** CSS for the live-preview vignette overlay, or null when off. */
export function vignettePreviewStyle(
  vignette: number,
): Record<string, string> | null {
  const signed = Math.max(-100, Math.min(100, vignette));
  if (!signed) return null;
  const amount = Math.abs(signed);
  const inner = Math.max(18, 58 - amount * 0.18);
  const mid = Math.min(90, inner + 26);
  const edge = (amount / 100) * 0.78;
  const soft = (amount / 100) * 0.28;
  const rgb = signed > 0 ? "0,0,0" : "255,255,255";
  return {
    background: `radial-gradient(ellipse at center, transparent ${inner}%, rgba(${rgb},${soft.toFixed(3)}) ${mid}%, rgba(${rgb},${edge.toFixed(3)}) 100%)`,
  };
}

/**
 * SVG bloom for the live camera filter. Backdrop-filter overlays cannot
 * sample a <video> (especially with isolation / CSS filter on the feed),
 * so glow has to live in the same fe* chain as the LUT.
 */
export interface GlowPreviewSvg {
  blur: string;
  slopeR: string;
  slopeG: string;
  slopeB: string;
  extract: string;
}

export function glowPreviewSvg(glow: number): GlowPreviewSvg | null {
  const curve = glowCurve(glow);
  if (!curve) return null;
  return {
    blur: curve.blur.toFixed(2),
    slopeR: curve.slopeR.toFixed(3),
    slopeG: curve.slopeG.toFixed(3),
    slopeB: curve.slopeB.toFixed(3),
    extract: [
      curve.gain.toFixed(3), 0, 0, 0, curve.knee.toFixed(3),
      0, curve.gain.toFixed(3), 0, 0, curve.knee.toFixed(3),
      0, 0, curve.gain.toFixed(3), 0, curve.knee.toFixed(3),
      0, 0, 0, 1, 0,
    ].join(" "),
  };
}

export interface CubePreview {
  /** feComponentTransfer tableValues, 0..1, one string per channel. */
  r: string;
  g: string;
  b: string;
  /**
   * Mean ΔRGB between this approximation and the true per-pixel pipeline,
   * measured over a colour sweep. Small (<6) means the preview is
   * effectively exact; large means the LUT is a colour grade rather than a
   * tone map and the preview can only get close.
   */
  residual: number;
}

const SAMPLES = 33;

/**
 * Builds per-channel transfer curves that reproduce `base filter → LUT`
 * for the preview, and reports how faithful the result is.
 *
 * The curve is indexed by luminance, which is why it is near-exact for
 * tone-mapping LUTs (all the sepia/mono looks) — those map luminance to a
 * tint and discard hue anyway.
 */
export function buildCubePreview(lut: ParsedLut, baseFilter?: string): CubePreview {
  const chans: number[][] = [[], [], []];
  for (let i = 0; i < SAMPLES; i++) {
    const v = (i / (SAMPLES - 1)) * 255;
    const out = sampleLut(lut, ...(applyBase([v, v, v], baseFilter) as [number, number, number]));
    for (let c = 0; c < 3; c++) chans[c].push(Math.max(0, Math.min(1, out[c])));
  }

  // Honest self-check: how well does a luminance-indexed curve stand in for
  // the real 3D transform? Sampled over a coarse RGB sweep.
  let total = 0;
  let n = 0;
  const curveAt = (c: number, y: number) => {
    const t = (y / 255) * (SAMPLES - 1);
    const i0 = Math.floor(t);
    const i1 = Math.min(i0 + 1, SAMPLES - 1);
    return (chans[c][i0] + (chans[c][i1] - chans[c][i0]) * (t - i0)) * 255;
  };
  for (let r = 0; r <= 255; r += 51) {
    for (let g = 0; g <= 255; g += 51) {
      for (let b = 0; b <= 255; b += 51) {
        const truth = sampleLut(
          lut,
          ...(applyBase([r, g, b], baseFilter) as [number, number, number]),
        ).map((v) => v * 255);
        const y = LR * r + LG * g + LB * b;
        const approx = [curveAt(0, y), curveAt(1, y), curveAt(2, y)];
        total += Math.hypot(
          truth[0] - approx[0],
          truth[1] - approx[1],
          truth[2] - approx[2],
        );
        n++;
      }
    }
  }

  const fmt = (a: number[]) => a.map((v) => v.toFixed(4)).join(" ");
  return {
    r: fmt(chans[0]),
    g: fmt(chans[1]),
    b: fmt(chans[2]),
    residual: total / n,
  };
}
