<script setup lang="ts">
/**
 * TemplateLivePreview — renders the ACTUAL selected template: real
 * paper aspect, real cell grid, real frame artwork, with the captured
 * photos filling their own print cells as they are taken (slot 1 after
 * shot 1, and so on) and numbered placeholders for pending slots.
 *
 * Cell geometry comes from `getTemplateCellRects`, the same math
 * PrintingView.vue composites with, so the shooting screen shows what
 * actually comes out of the printer. Sibling to TemplatePreview.vue,
 * which renders the picker/admin *representations* (thumbnail art,
 * frame art, empty placeholder strip) and has no photo layer.
 */
import { computed, ref, watch } from "vue";
import type { FilterMediaOverlay, Template } from "@/stores/photobooth";
import { usePhotoboothStore } from "@/stores/photobooth";
import { resolveTemplatePaper, getTemplateCellRects, occupancyFill } from "@/utils/printLayout";
import { getFrameWindows } from "@/utils/frameWindows";
import type { WindowRect } from "@/utils/frameWindows";
import { prepareFrameDataUrl } from "@/utils/pngAlpha";
import { effectiveTemplateFrameUrl } from "@/utils/polaroidFrame";
import { cellCaptureIndex, cellShotNumber, templateShotCount } from "@/utils/photoLayoutFile";
import FilterOverlayLayers from "@/components/FilterOverlayLayers.vue";
import type { StackedMedia } from "@/components/FilterOverlayLayers.vue";

const store = usePhotoboothStore();

function overlaySrc(layer: FilterMediaOverlay): string {
  return (
    layer.src ||
    store.overlayMediaFor(store.layoutOverlayOwner(props.template.id), layer.id)
      ?.url ||
    ""
  );
}

function overlayStyle(layer: FilterMediaOverlay): Record<string, string> {
  return {
    mixBlendMode: layer.blendMode,
    opacity: String(layer.opacity),
  };
}

const props = withDefaults(
  defineProps<{
    template: Template;
    /**
     * Captured photo data URLs in capture order; shorter than the cell
     * count while the session is still shooting.
     */
    photos?: string[];
    /** Cell being shot right now (gold ring). Out of range hides it. */
    activeIndex?: number;
    /** Box the real sheet is contain-fit into, in px. Ignored when `fluid`. */
    maxWidth?: number;
    maxHeight?: number;
    /**
     * Contain-fit into the parent (which must be a CSS size container)
     * instead of a fixed pixel box, so the sheet scales with the layout.
     */
    fluid?: boolean;
    /** Webcam stream drawn in the slot that is about to be shot. */
    liveStream?: MediaStream | null;
    /** Canon live view: frames are painted onto `.js-canon-evf` images. */
    liveCanon?: boolean;
    /** Match the guest mirror toggle. */
    mirror?: boolean;
    /** CSS filter for the live slot only (frame art stays untouched). */
    liveFilter?: string;
    liveOverlayStyle?: Record<string, string> | null;
    liveMedias?: StackedMedia[] | null;
    liveVignetteStyle?: Record<string, string> | null;
    liveGrainStyle?: Record<string, string> | null;
    /** Capture index to flash white. -1 flashes nothing. */
    flashShot?: number;
    /** Seconds left in the pose countdown. Shown inside the blinking slot. */
    countdown?: number;
    /** Thumbnail look: empty windows are plain, without shot numbers. */
    blank?: boolean;
  }>(),
  {
    photos: () => [],
    activeIndex: -1,
    maxWidth: 420,
    maxHeight: 620,
    fluid: false,
    liveStream: null,
    liveCanon: false,
    mirror: false,
    liveFilter: "none",
    liveOverlayStyle: null,
    liveMedias: null,
    liveVignetteStyle: null,
    liveGrainStyle: null,
    flashShot: -1,
    countdown: 0,
    blank: false,
  },
);

const sheet = computed(() => resolveTemplatePaper(props.template));

// Contain-fit the native sheet into the allowed box so every paper size
// keeps its true aspect instead of being forced into one hardcoded
// ratio (the flaw in the old 4:3 placeholder frames). Fluid mode uses
// container query units against the parent instead of a px box.
const boxStyle = computed(() => {
  const s = sheet.value;
  if (props.fluid) {
    return { "--sheet-ar": String(s.width / s.height) };
  }
  const scale = Math.min(props.maxWidth / s.width, props.maxHeight / s.height);
  return {
    width: `${Math.round(s.width * scale)}px`,
    height: `${Math.round(s.height * scale)}px`,
  };
});

// The frame's REAL photo windows, read off its alpha channel. Same
// source of truth the print composite uses, so the guest sees exactly
// what comes out of the printer. Null until loaded / when unavailable.
const frameWindows = ref<WindowRect[] | null>(null);
const frameSize = ref<{ w: number; h: number } | null>(null);
const displayFrameUrl = ref("");

watch(
  () => effectiveTemplateFrameUrl(props.template),
  async (url) => {
    frameWindows.value = null;
    frameSize.value = null;
    displayFrameUrl.value = url || "";
    if (!url) return;
    const expected =
      Math.max(1, props.template.frameRows ?? 0) *
      Math.max(1, props.template.frameCols ?? 0);
    const found = await getFrameWindows(url, expected > 1 ? expected : undefined);
    try {
      displayFrameUrl.value = await prepareFrameDataUrl(url);
    } catch {
      /* keep the original src */
    }
    if (!found) return;
    // Window rects are in the frame's pixel space; record its size so
    // they can be expressed as percentages of the sheet below.
    const img = new Image();
    img.onload = () => {
      frameSize.value = { w: img.naturalWidth, h: img.naturalHeight };
      frameWindows.value = found;
    };
    img.src = url;
  },
  { immediate: true },
);

// Cell rects -> percentages of the sheet, so the layout is
// resolution-independent and the box above can be any size.
const cells = computed(() => {
  const s = sheet.value;
  const fw = frameWindows.value;
  const fs = frameSize.value;
  // Hand-placed slots from the layout editor outrank everything —
  // same precedence as PrintingView's composite, so what the guest
  // sees while shooting is what prints. Rotating the CELL (not just
  // the photo) rotates its overflow clip too, matching the canvas
  // rotating its clip path.
  const placed = props.template.cells;
  if (placed?.length) {
    return placed.map((c) => ({
      left: `${c.x * 100}%`,
      top: `${c.y * 100}%`,
      width: `${c.w * 100}%`,
      height: `${c.h * 100}%`,
      transform: c.rotation ? `rotate(${c.rotation}deg)` : undefined,
    }));
  }
  if (fw && fs) {
    return fw.map((r) => ({
      left: `${(r.x / fs.w) * 100}%`,
      top: `${(r.y / fs.h) * 100}%`,
      width: `${(r.width / fs.w) * 100}%`,
      height: `${(r.height / fs.h) * 100}%`,
    }));
  }
  return getTemplateCellRects(props.template).map((r) => ({
    left: `${(r.x / s.width) * 100}%`,
    top: `${(r.y / s.height) * 100}%`,
    width: `${(r.width / s.width) * 100}%`,
    height: `${(r.height / s.height) * 100}%`,
  }));
});

// Fill the occupancy canvas (layout-editor slots, or detected windows)
// edge-to-edge. Cover-fit, never shrink — cellZoom < 1 was leaving a
// white/cream margin inside every film window.
function photoStyleFor(i: number) {
  const t = props.template;
  const hasSlots =
    (t.cells?.length ?? 0) > 0 || !!(frameWindows.value && frameSize.value);
  const inherited = occupancyFill(t, hasSlots);
  const perSlot = t.cells?.[i]?.zoom;
  const zoom =
    typeof perSlot === "number" && perSlot > 0 ? perSlot : inherited.zoom;
  const slot = t.cells?.[i];
  const ox = typeof slot?.offsetX === "number" ? slot.offsetX : (t.cellOffsetX ?? 0);
  const oy = typeof slot?.offsetY === "number" ? slot.offsetY : (t.cellOffsetY ?? 0);
  return {
    transform: `translate(${ox}%, ${oy}%) scale(${zoom})`,
    objectFit: inherited.fitMode,
    transformOrigin: "center center",
  };
}

// Shots the guest takes. A sheet may hold MORE cells than shots, in
// which case the captures repeat across it ("4 shots, 3 copies") —
// mirroring PrintingView's `loadedImages[i % count]`.
const shots = computed(() => templateShotCount(props.template));

function photoFor(i: number): string | undefined {
  const s = shots.value;
  if (s <= 0) return undefined;
  return props.photos[cellCaptureIndex(props.template.cells?.[i], i, s)];
}

/** The slot about to be taken, while a live camera is connected. */
function flashingCell(i: number): boolean {
  if (props.flashShot < 0) return false;
  const s = shots.value;
  if (s <= 0) return false;
  return cellCaptureIndex(props.template.cells?.[i], i, s) === props.flashShot;
}

function showLive(i: number): boolean {
  if (photoFor(i)) return false;
  if (!props.liveStream && !props.liveCanon) return false;
  const s = shots.value;
  if (s <= 0) return false;
  const shot = cellCaptureIndex(props.template.cells?.[i], i, s);
  const active = props.activeIndex < 0 ? 0 : props.activeIndex;
  return shot === active;
}

function liveStyle(i: number) {
  const base = photoStyleFor(i);
  const transform = props.mirror ? `${base.transform} scaleX(-1)` : base.transform;
  const filter = props.liveFilter;
  if (!filter || filter === "none") return { ...base, transform };
  return { ...base, transform, filter };
}

const liveVideos: HTMLVideoElement[] = [];

function attachLive(video: HTMLVideoElement) {
  const media = props.liveStream;
  if (!media) return;
  if (video.srcObject !== media) {
    video.srcObject = media;
    video.muted = true;
    void video.play().catch(() => {});
  }
}

function bindLiveVideo(el: unknown) {
  const video = el as HTMLVideoElement | null;
  if (!video) return;
  if (!liveVideos.includes(video)) liveVideos.push(video);
  attachLive(video);
}

const BLANK_FRAME =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

function bindCanonFrame(el: unknown) {
  const img = el as HTMLImageElement | null;
  if (!img || img.getAttribute("src")) return;
  img.src = BLANK_FRAME;
}

watch(
  () => props.liveStream,
  () => {
    for (const video of liveVideos) attachLive(video);
  },
);

// The next shot lands in EVERY cell that maps to it, so on a
// multi-copy sheet all of its copies pulse together.
const activeCells = computed(() => {
  const s = shots.value;
  if (props.activeIndex < 0 || props.activeIndex >= s) return [];
  return cells.value.filter(
    (_, i) =>
      cellCaptureIndex(props.template.cells?.[i], i, s) === props.activeIndex,
  );
});
</script>

<template>
  <div
    class="tlp"
    :class="{ 'tlp--fluid': fluid, 'tlp--blank': blank }"
    :style="boxStyle"
  >
    <img
      v-if="template.sheetBackgroundUrl"
      class="tlp-sheet"
      :src="template.sheetBackgroundUrl"
      alt=""
      aria-hidden="true"
    />
    <!-- 1. One layer per print cell: the capture, or a numbered slot. -->
    <div
      v-for="(cell, i) in cells"
      :key="i"
      class="tlp-cell"
      :class="{ 'tlp-cell--empty': !photoFor(i), 'is-flash': flashingCell(i) }"
      :style="cell"
    >
      <video
        v-if="showLive(i) && liveStream"
        class="tlp-photo tlp-live"
        :ref="bindLiveVideo"
        :style="liveStyle(i)"
        autoplay
        muted
        playsinline
      />
      <img
        v-else-if="showLive(i) && liveCanon"
        class="tlp-photo tlp-live js-canon-evf"
        :ref="bindCanonFrame"
        :style="liveStyle(i)"
        alt=""
      />
      <FilterOverlayLayers
        v-if="showLive(i) && (liveStream || liveCanon)"
        :overlay-style="liveOverlayStyle"
        :medias="liveMedias"
        :vignette-style="liveVignetteStyle"
        :grain-style="liveGrainStyle"
      />
      <img
        v-else-if="photoFor(i)"
        class="tlp-photo"
        :src="photoFor(i)"
        :style="photoStyleFor(i)"
        alt=""
      />
      <span v-else-if="!blank" class="tlp-slot-num">{{
        cellShotNumber(template.cells?.[i], i, shots)
      }}</span>
    </div>

    <!-- 2. Frame artwork on top — skipped when the sheet art is a background. -->
    <img
      v-if="displayFrameUrl && !template.sheetBackgroundUrl"
      class="tlp-frame"
      :src="displayFrameUrl"
      alt=""
      aria-hidden="true"
    />

    <template v-for="layer in template.mediaOverlays" :key="layer.id">
      <video
        v-if="layer.mediaType === 'video' && overlaySrc(layer)"
        class="tlp-media"
        :src="overlaySrc(layer)"
        :style="overlayStyle(layer)"
        muted
        loop
        autoplay
        playsinline
        aria-hidden="true"
      />
      <img
        v-else-if="overlaySrc(layer)"
        class="tlp-media"
        :src="overlaySrc(layer)"
        :style="overlayStyle(layer)"
        alt=""
        aria-hidden="true"
      />
    </template>

    <!-- 3. "Next shot lands here" ring, ABOVE the frame so an opaque
            frame border can't swallow it. -->
    <div
      v-for="(cell, i) in activeCells"
      :key="'active-' + i"
      class="tlp-active"
      :style="cell"
      aria-hidden="true"
    >
      <span v-if="countdown > 0" class="tlp-countdown">{{ countdown }}</span>
    </div>
  </div>
</template>

<style scoped>
.tlp {
  position: relative;
  /* White paper so knocked-out window gutters still read as paper,
     while remaining white ink (logos, type, borders) stays visible. */
  background: #fff;
  overflow: hidden;
  box-shadow: var(--shadow-medium);
}

/* Largest size that fits the parent while keeping the real sheet aspect. */
.tlp--fluid {
  margin: auto;
  width: min(100cqw, calc(100cqh * var(--sheet-ar)));
  height: min(100cqh, calc(100cqw / var(--sheet-ar)));
  /* If container queries haven't resolved yet, still occupy the parent
     so the Kodak frame preview doesn't collapse to 0×0. */
  min-width: 8rem;
  min-height: 12rem;
}

.tlp-sheet {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  pointer-events: none;
  z-index: 0;
}

.tlp-cell {
  position: absolute;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1;
  isolation: isolate;
}

/* Pending slot: cream so it reads as an empty frame window. */
.tlp-cell--empty {
  background: var(--color-cream);
}

.tlp--blank .tlp-cell--empty {
  background: #d9d9d9;
}

/* Occupancy canvas: photo fills the slot edge-to-edge (cover). */
.tlp-photo {
  width: 100%;
  height: 100%;
  min-width: 100%;
  min-height: 100%;
  object-position: center;
  display: block;
  flex-shrink: 0;
  will-change: transform;
}

.tlp-live {
  background: #1a1a1a;
}

.tlp-slot-num {
  font-family: var(--font-display);
  font-size: 1.6rem;
  color: var(--color-brown-light);
}

.tlp-frame,
.tlp-media {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
  pointer-events: none;
  z-index: 2;
}

.tlp-frame {
  object-fit: fill;
}

.tlp-media {
  object-fit: cover;
}

.tlp-active {
  position: absolute;
  z-index: 5;
  pointer-events: none;
  display: flex;
  align-items: center;
  justify-content: center;
  container-type: size;
}

.tlp-active::before {
  content: "";
  position: absolute;
  inset: 0;
  box-shadow:
    0 0 0 3px var(--color-gold),
    0 0 14px rgba(201, 162, 39, 0.7);
  animation: tlpPulse 1.4s ease-in-out infinite;
}

.tlp-active:has(.tlp-countdown) {
  background: rgba(0, 0, 0, 0.45);
}

.tlp-cell.is-flash::after {
  content: "";
  position: absolute;
  inset: 0;
  z-index: 6;
  background: #fff;
  pointer-events: none;
}

.tlp-countdown {
  font-family: var(--font-display);
  font-size: 46cqmin;
  font-weight: 700;
  line-height: 1;
  color: #fff;
  text-shadow: 0 0 24px rgba(201, 162, 39, 0.8);
  animation: tlpCountPulse 1s ease-in-out infinite;
}

@keyframes tlpCountPulse {
  0%,
  100% {
    transform: scale(1);
    opacity: 1;
  }
  50% {
    transform: scale(1.1);
    opacity: 0.8;
  }
}

@keyframes tlpPulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.45;
  }
}
</style>
