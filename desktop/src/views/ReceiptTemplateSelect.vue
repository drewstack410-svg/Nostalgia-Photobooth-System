<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import type { Template } from "@/stores/photobooth";
import {
  filterFitsBoothMode,
  filterMediaOverlays,
  preferredFilterId,
  usePhotoboothStore,
} from "@/stores/photobooth";
import { applyCaptureLook } from "@/utils/applyCaptureLook";
import {
  BW_MATRIX,
  buildAdjustmentTable,
  glowPreviewSvg,
  grainPreviewStyle,
  saturationPreviewAmount,
  vignettePreviewStyle,
} from "@/utils/filterPreview";
import { usePaymentStore } from "@/stores/payment";
import GuestEmailField from "@/components/GuestEmailField.vue";
import { useDashboardStore } from "@/stores/dashboard";
import { useVoucherStore, voucherLabel } from "@/stores/vouchers";
import { createBillAcceptorAdapter, type BillAcceptorAdapter } from "@/services/billAcceptor";
/* import TemplatePreview from "@/components/TemplatePreview.vue"; */
import TemplateLivePreview from "@/components/TemplateLivePreview.vue";
import PrintingView from "@/views/PrintingView.vue";
import QRScanView from "@/views/QRScanView.vue";
import { screenOrientation } from "@/lib/boothConfig";
import { resolveTemplatePaper } from "@/utils/printLayout";
import {
  highlightedViewRect,
  shotFramingForTemplate,
} from "@/utils/viewfinderCrop";
import { useKioskScreen } from "@/composables/useKioskScreen";
import { onCanonLiveViewFrames, paintCanonEvfImages } from "@/utils/liveViewFrames";
import { openVideoStream, stopWebcamTracks } from "@/utils/openCamera";
import { mediaUrlToBytes, revokeMediaUrl } from "@/utils/mediaBytes";
import { isPlayableMp4, remuxToGuestMp4 } from "@/utils/guestMp4";
import {
  HIGHLIGHT_LEAD_MS,
  abortHighlightCapture,
  freezeHighlightCapture,
  isHighlightFinalizing,
  isHighlightRecording,
  startHighlightCapture,
  stopHighlightCapture,
  waitForHighlightLead,
} from "@/utils/highlightRecorder";

const props = defineProps<{
  templates: Template[];
  modelValue: number;
  mirror: boolean;
  /** Start the live slot. Stays off while the parent may skip this screen. */
  live: boolean;
}>();

const emit = defineEmits<{
  "update:modelValue": [index: number];
  shoot: [];
}>();

const router = useRouter();
const store = usePhotoboothStore();
const {
  laidOut,
  boxStyle,
  textOf,
  textStyle,
  buttonLabel,
  buttonLook,
  carouselAnimation,
} = useKioskScreen("templates");
const carouselMotion = computed(() => carouselAnimation("fade"));
const heroShift = ref(0);
const paymentStore = usePaymentStore();
const dashboardStore = useDashboardStore();
const voucherStore = useVoucherStore();
const portrait = computed(() => screenOrientation.value === "portrait");

/** Receipt starts on B&W, same as newspaper. */
const paperFilter = computed(() => {
  const filters = store.activeFilters.filter((f) =>
    filterFitsBoothMode(f, "receipt"),
  );
  const id = preferredFilterId(filters, "receipt");
  return filters.find((f) => f.id === id);
});
const paperAdjustments = computed(() =>
  paperFilter.value
    ? store.resolvedAdjustments(paperFilter.value)
    : store.DEFAULT_ADJUSTMENTS,
);
const paperPreviewMatrix = computed(() =>
  paperFilter.value?.effectType === "bw" ? BW_MATRIX : null,
);
const paperAdjustmentTable = computed(() =>
  buildAdjustmentTable(paperAdjustments.value),
);
const paperGlow = computed(() => glowPreviewSvg(paperAdjustments.value.glow));
const paperSaturation = computed(() =>
  saturationPreviewAmount(paperAdjustments.value.saturation),
);
const paperHasLook = computed(
  () =>
    !!paperPreviewMatrix.value ||
    !!paperAdjustmentTable.value ||
    !!paperSaturation.value ||
    !!paperGlow.value,
);
const paperLiveFilter = computed(() =>
  paperHasLook.value ? "url(#portrait-paper-bw)" : "none",
);
const paperOverlayStyle = computed(() => {
  const overlay = paperFilter.value?.overlay;
  if (!overlay || overlay.opacity <= 0) return null;
  return {
    backgroundColor: overlay.color,
    mixBlendMode: overlay.blendMode,
    opacity: String(overlay.opacity),
  };
});
const paperMediaLayers = computed(() => {
  const filter = paperFilter.value;
  if (!filter) return [];
  return filterMediaOverlays(filter).flatMap((layer) => {
    const runtime = store.overlayMediaFor(filter.id, layer.id);
    if (!runtime || layer.opacity <= 0) return [];
    return [
      {
        id: layer.id,
        url: runtime.url,
        kind: runtime.type,
        style: {
          mixBlendMode: layer.blendMode,
          opacity: String(layer.opacity),
        },
      },
    ];
  });
});
const paperVignetteStyle = computed(() =>
  vignettePreviewStyle(paperAdjustments.value.vignette),
);
const paperGrainStyle = computed(() =>
  grainPreviewStyle(paperAdjustments.value.grain),
);
const current = computed(() => props.templates[props.modelValue]);

const previewTemplate = computed(() => {
  const base = store.sessionTemplate ?? current.value;
  return base ?? current.value;
});

const previewPhotos = computed(() =>
  store.capturedPhotos.map((photo) => photo.dataUrl),
);

function cellFraming(index: number) {
  const saved = store.sessionFraming[index];
  const cell = previewTemplate.value?.cells?.[index];
  return {
    zoom: saved?.zoom ?? cell?.zoom ?? previewTemplate.value?.cellZoom ?? 1,
    offsetX: saved?.offsetX ?? cell?.offsetX ?? previewTemplate.value?.cellOffsetX ?? 0,
    offsetY: saved?.offsetY ?? cell?.offsetY ?? previewTemplate.value?.cellOffsetY ?? 0,
  };
}

/** How far a zoomed photo can slide before an edge of the cell shows. */
function slideLimit(zoom: number) {
  return Math.max(0, (Math.max(1, zoom) - 1) * 50);
}

function clampSlide(value: number, zoom: number) {
  const limit = slideLimit(zoom);
  const next = Number.isFinite(value) ? value : 0;
  return Math.max(-limit, Math.min(limit, next));
}

const selectedZoomPercent = computed(() =>
  Math.round(Math.max(1, cellFraming(selectedCell.value).zoom) * 100),
);

function confirmReceiptPreview() {
  previewWait?.();
}

function setShotZoom(percent: number) {
  const i = selectedCell.value;
  const cur = cellFraming(i);
  const zoom = Math.max(1, Math.min(2.8, percent / 100));
  store.setSessionCellFraming(i, {
    zoom,
    offsetX: clampSlide(cur.offsetX, zoom),
    offsetY: clampSlide(cur.offsetY, zoom),
  });
}

function onZoomSlider(e: Event) {
  const value = Number((e.target as HTMLInputElement).value);
  if (!Number.isFinite(value)) return;
  setShotZoom(value);
}

function onPreviewPointerDown(e: PointerEvent) {
  const target = e.target as HTMLElement | null;
  const cell = target?.closest?.(".tlp-cell");
  if (!(cell instanceof HTMLElement)) return;
  const cells = [...cell.parentElement!.querySelectorAll(".tlp-cell")];
  const index = cells.indexOf(cell);
  if (index < 0) return;
  selectedCell.value = index;
  const cur = cellFraming(index);
  const rect = cell.getBoundingClientRect();
  previewDrag = {
    x: e.clientX,
    y: e.clientY,
    ox: cur.offsetX,
    oy: cur.offsetY,
    w: rect.width,
    h: rect.height,
  };
  cell.setPointerCapture?.(e.pointerId);
  e.preventDefault();
}

let dragFrame = 0;
let dragPoint: { x: number; y: number } | null = null;

function applyPreviewDrag() {
  dragFrame = 0;
  if (!previewDrag || !dragPoint) return;
  const zoom = cellFraming(selectedCell.value).zoom;
  const dx = ((dragPoint.x - previewDrag.x) / Math.max(1, previewDrag.w)) * 100;
  const dy = ((dragPoint.y - previewDrag.y) / Math.max(1, previewDrag.h)) * 100;
  store.setSessionCellFraming(selectedCell.value, {
    offsetX: clampSlide(previewDrag.ox + dx, zoom),
    offsetY: clampSlide(previewDrag.oy + dy, zoom),
  });
}

function onPreviewPointerMove(e: PointerEvent) {
  if (!previewDrag) return;
  dragPoint = { x: e.clientX, y: e.clientY };
  if (dragFrame) return;
  dragFrame = requestAnimationFrame(applyPreviewDrag);
}

function onPreviewPointerUp() {
  if (dragFrame) {
    cancelAnimationFrame(dragFrame);
    applyPreviewDrag();
  }
  previewDrag = null;
  dragPoint = null;
}

const liveCamEnlarged = computed(
  () =>
    shooting.value ||
    reviewing.value ||
    wrappingUp.value ||
    countdownValue.value > 0,
);

/** Same cell highlight bars as the enclose CameraView. */
const shotFraming = computed(() =>
  shotFramingForTemplate(current.value ?? store.selectedTemplate, store.capturedPhotos.length),
);
const cropBarPercent = computed(() => shotFraming.value.cropBarPercent);
const shotFrameStyle = computed(() => {
  const f = shotFraming.value;
  const cellW = Math.max(0.05, 1 - (2 * f.cropBarPercent) / 100);
  return {
    "--shot-x": `${f.offsetX * cellW}%`,
    "--shot-y": `${f.offsetY}%`,
    "--shot-zoom": String(f.zoom),
    "--crop-bar-w": `${f.cropBarPercent}%`,
  };
});
const hasMany = computed(() => props.templates.length > 1);

/* Bottom template strip — commented out.
const PAPER_VISIBLE = 4;
const CATALOG_GAP = 4;
const SWIPE_START_PX = 10;
*/
const SWIPE_COMMIT_PX = 48;
const SWIPE_START_PX = 10;

const paperHero = ref<HTMLElement | null>(null);
/* const paperShowClip = ref<HTMLElement | null>(null);
const catalogDrag = ref(0);
const catalogDragging = ref(false);
const catalogGlide = ref(true);
const catalogSlotPx = ref(0);
const catalogVisible = ref(PAPER_VISIBLE);
let catalogObserver: ResizeObserver | null = null;
let catalogStartX = 0;
let catalogStartY = 0;
let catalogAxis: "h" | "v" | null = null;
let suppressCatalogClick = false;
*/

const heroDrag = ref(0);
const heroDragging = ref(false);
const heroSettling = ref(false);
let heroStartX = 0;
let heroStartY = 0;
let heroAxis: "h" | "v" | null = null;
let suppressHeroClick = false;
let heroToken = 0;
let heroTimer = 0;
let heroDir: -1 | 0 | 1 = 0;
let heroEntering = false;
const heroOpacity = ref(1);

const paperStream = ref<MediaStream | null>(null);
const paperCanon = ref(false);
const showLiveCam = ref(false);
const showReceiptPreview = ref(false);
const selectedCell = ref(0);
let previewWait: (() => void) | null = null;
let previewDrag: {
  x: number;
  y: number;
  ox: number;
  oy: number;
  w: number;
  h: number;
} | null = null;
const liveVideoRef = ref<HTMLVideoElement | null>(null);
const camStage = ref<HTMLElement | null>(null);
const liveViewFrame = ref("");
const shooting = ref(false);
const printJob = ref(false);
const feeding = ref(false);
const wrappingUp = ref(false);
const showQr = ref(false);
const showFlash = ref(false);
const flashShot = ref(-1);
const feed = ref(0);
const hardwarePrinted = ref(false);
const countdownValue = ref(0);
const reviewing = ref(false);
const reviewSeconds = ref(0);
const reviewStillUrl = ref("");
const freezeNextLabel = computed(() =>
  store.capturedPhotos.length >= store.requiredPhotos
    ? "Ending in.."
    : "Next shoot will start in",
);
let retakeRequested = false;
let reviewWait: (() => void) | null = null;
let feedRaf = 0;
let stopped = false;

function step(delta: number) {
  if (shooting.value) return;
  const n = props.templates.length;
  if (n < 2) return;
  const next = (props.modelValue + delta + n) % n;
  emit("update:modelValue", next);
}

function nudge(direction: -1 | 1) {
  if (shooting.value || !hasMany.value || heroDragging.value || heroSettling.value || heroEntering) {
    return;
  }
  beginHero(direction === 1 ? -1 : 1);
}

/* Bottom template strip — commented out.
function noteCatalogStep(next: number) {
  catalogGlide.value = Math.abs(next - props.modelValue) === 1;
  if (catalogGlide.value) return;
  nextTick(() => {
    catalogGlide.value = true;
  });
}

function measureCatalog() {
  const clip = paperShowClip.value;
  if (!clip) return;
  const gaps = CATALOG_GAP * (PAPER_VISIBLE - 1);
  catalogSlotPx.value = Math.max(0, (clip.clientWidth - gaps) / PAPER_VISIBLE);
  catalogVisible.value = PAPER_VISIBLE;
}

function bindPaperShow(el: Element | null) {
  catalogObserver?.disconnect();
  catalogObserver = null;
  paperShowClip.value = el instanceof HTMLElement ? el : null;
  if (!paperShowClip.value) return;
  measureCatalog();
  if (typeof ResizeObserver === "undefined") return;
  catalogObserver = new ResizeObserver(() => measureCatalog());
  catalogObserver.observe(paperShowClip.value);
}

const catalogTrackStyle = computed(() => {
  const n = props.templates.length;
  const span = catalogSlotPx.value + CATALOG_GAP;
  const visible = catalogVisible.value;
  const maxStart = Math.max(0, n - visible);
  const start = Math.min(maxStart, props.modelValue) * span - catalogDrag.value;
  const x = Math.min(maxStart * span, Math.max(0, start));
  return {
    transform: `translate3d(${-x}px, 0, 0)`,
    transition:
      catalogDragging.value || !catalogGlide.value
        ? "none"
        : "transform 0.34s cubic-bezier(0.22, 0.82, 0.24, 1)",
    gap: `${CATALOG_GAP}px`,
    margin: n > 0 && n <= visible ? "0 auto" : undefined,
  };
});

function detachCatalogListeners() {
  window.removeEventListener("pointermove", onCatalogPointerMove);
  window.removeEventListener("pointerup", onCatalogPointerUp);
  window.removeEventListener("pointercancel", onCatalogPointerCancel);
}

function onCatalogPointerDown(e: PointerEvent) {
  if (shooting.value || !hasMany.value || e.button !== 0) return;
  catalogStartX = e.clientX;
  catalogStartY = e.clientY;
  catalogAxis = null;
  catalogDragging.value = true;
  catalogDrag.value = 0;
  window.addEventListener("pointermove", onCatalogPointerMove);
  window.addEventListener("pointerup", onCatalogPointerUp);
  window.addEventListener("pointercancel", onCatalogPointerCancel);
}

function onCatalogPointerMove(e: PointerEvent) {
  if (!catalogDragging.value) return;
  const dx = e.clientX - catalogStartX;
  const dy = e.clientY - catalogStartY;
  if (!catalogAxis) {
    if (Math.abs(dx) < SWIPE_START_PX && Math.abs(dy) < SWIPE_START_PX) return;
    catalogAxis = Math.abs(dx) >= Math.abs(dy) ? "h" : "v";
  }
  if (catalogAxis !== "h") return;
  catalogDrag.value = dx;
}

function onCatalogPointerUp(e: PointerEvent) {
  if (!catalogDragging.value) return;
  detachCatalogListeners();
  const dx = e.clientX - catalogStartX;
  const swiped = catalogAxis === "h" && Math.abs(dx) >= SWIPE_COMMIT_PX;
  catalogAxis = null;
  catalogDragging.value = false;
  if (!swiped) {
    catalogDrag.value = 0;
    return;
  }
  suppressCatalogClick = true;
  const dir = dx < 0 ? 1 : -1;
  requestAnimationFrame(() => {
    catalogDrag.value = 0;
    step(dir);
  });
}

function onCatalogPointerCancel() {
  if (!catalogDragging.value) return;
  detachCatalogListeners();
  catalogAxis = null;
  catalogDragging.value = false;
  catalogDrag.value = 0;
}

function onCatalogClickCapture(e: MouseEvent) {
  if (!suppressCatalogClick) return;
  suppressCatalogClick = false;
  e.preventDefault();
  e.stopPropagation();
}

function pick(index: number) {
  if (shooting.value) return;
  noteCatalogStep(index);
  emit("update:modelValue", index);
}
*/

const heroStyle = computed(() => {
  if (carouselMotion.value === "slide") {
    const x = heroDragging.value ? heroDrag.value : heroShift.value;
    return { transform: `translate3d(${x}px, 0, 0)` };
  }
  if (carouselMotion.value === "none") return { opacity: 1 };
  if (heroDragging.value) {
    const fade = Math.min(1, Math.abs(heroDrag.value) / 140);
    return { opacity: 1 - fade * 0.85 };
  }
  return { opacity: heroOpacity.value };
});

function clearHeroTimer() {
  if (!heroTimer) return;
  window.clearTimeout(heroTimer);
  heroTimer = 0;
}

function detachHeroListeners() {
  window.removeEventListener("pointermove", onHeroPointerMove);
  window.removeEventListener("pointerup", onHeroPointerUp);
  window.removeEventListener("pointercancel", onHeroPointerCancel);
}

function finishHero(token: number) {
  if (token !== heroToken || stopped) return;
  const dir = heroDir;
  heroDir = 0;
  heroDrag.value = 0;
  if (dir < 0) step(1);
  else if (dir > 0) step(-1);
  heroEntering = dir !== 0;
  heroOpacity.value = 1;
  clearHeroTimer();
  heroTimer = window.setTimeout(() => {
    if (token !== heroToken) return;
    heroEntering = false;
    heroSettling.value = false;
  }, 280);
}

function beginHero(dir: -1 | 0 | 1) {
  if (carouselMotion.value === "none") {
    if (dir < 0) step(1);
    else if (dir > 0) step(-1);
    heroDrag.value = 0;
    heroShift.value = 0;
    heroOpacity.value = 1;
    heroSettling.value = false;
    return;
  }
  const token = ++heroToken;
  heroDir = dir;
  heroDragging.value = false;
  heroSettling.value = true;
  heroEntering = false;
  if (carouselMotion.value === "slide") {
    heroOpacity.value = 1;
    heroShift.value = dir < 0 ? -140 : dir > 0 ? 140 : 0;
    clearHeroTimer();
    heroTimer = window.setTimeout(() => {
      if (token !== heroToken || stopped) return;
      if (dir < 0) step(1);
      else if (dir > 0) step(-1);
      heroDir = 0;
      heroDrag.value = 0;
      heroShift.value = 0;
      heroSettling.value = false;
    }, dir === 0 ? 180 : 280);
    return;
  }
  heroShift.value = 0;
  heroOpacity.value = dir === 0 ? 1 : 0;
  clearHeroTimer();
  heroTimer = window.setTimeout(() => finishHero(token), 280);
}

function onHeroPointerDown(e: PointerEvent) {
  if (shooting.value || !hasMany.value || e.button !== 0) return;
  if (heroSettling.value) {
    heroToken += 1;
    clearHeroTimer();
    heroSettling.value = false;
    heroEntering = false;
    heroOpacity.value = 1;
    heroDrag.value = 0;
    heroDir = 0;
  }
  heroStartX = e.clientX;
  heroStartY = e.clientY;
  heroAxis = null;
  heroDragging.value = true;
  heroDrag.value = 0;
  window.addEventListener("pointermove", onHeroPointerMove);
  window.addEventListener("pointerup", onHeroPointerUp);
  window.addEventListener("pointercancel", onHeroPointerCancel);
}

function onHeroPointerMove(e: PointerEvent) {
  if (!heroDragging.value) return;
  const dx = e.clientX - heroStartX;
  const dy = e.clientY - heroStartY;
  if (!heroAxis) {
    if (Math.abs(dx) < SWIPE_START_PX && Math.abs(dy) < SWIPE_START_PX) return;
    heroAxis = Math.abs(dx) >= Math.abs(dy) ? "h" : "v";
  }
  if (heroAxis !== "h") return;
  heroDrag.value = dx;
}

function onHeroPointerUp(e: PointerEvent) {
  if (!heroDragging.value) return;
  detachHeroListeners();
  const dx = e.clientX - heroStartX;
  const swiped = heroAxis === "h" && Math.abs(dx) >= SWIPE_COMMIT_PX;
  heroAxis = null;
  heroDragging.value = false;
  if (!swiped) {
    if (heroDrag.value !== 0) beginHero(0);
    return;
  }
  suppressHeroClick = true;
  beginHero(dx < 0 ? -1 : 1);
}

function onHeroPointerCancel() {
  if (!heroDragging.value) return;
  detachHeroListeners();
  const x = heroDrag.value;
  heroAxis = null;
  heroDragging.value = false;
  if (x !== 0) beginHero(0);
  else heroDrag.value = 0;
}

function onHeroClickCapture(e: MouseEvent) {
  if (!suppressHeroClick) return;
  suppressHeroClick = false;
  e.preventDefault();
  e.stopPropagation();
}

async function stopPaperCamera() {
  stopWebcamTracks(paperStream.value);
  paperStream.value = null;
  if (!paperCanon.value) return;
  paperCanon.value = false;
  window.electronAPI?.offLiveViewFrame?.();
  try {
    await window.electronAPI?.canonStopLiveView?.();
  } catch {
    /* preview is already closing */
  }
}

async function startPaperCamera() {
  const api = window.electronAPI;
  if (api?.canonCheckAvailable && store.cameraDetectionEnabled) {
    try {
      const available = await api.canonCheckAvailable();
      if (available.available) {
        const listed = await api.canonListCameras();
        if (listed.success && listed.cameras?.length) {
          const connected = await api.canonConnect(0);
          if (connected.success) {
            const live = await api.canonStartLiveView();
            if (live.success) {
              paperCanon.value = true;
              onCanonLiveViewFrames((dataUrl) => {
                liveViewFrame.value = dataUrl;
                paintCanonEvfImages(dataUrl, camStage.value ?? paperHero.value);
              });
              return;
            }
          }
        }
      }
    } catch {
      /* fall through to the webcam */
    }
  }
  try {
    paperStream.value = await openVideoStream(paperStream.value);
    await nextTick();
  } catch {
    paperStream.value = null;
  }
}

function sleep(ms: number) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function sleepReview(ms: number) {
  return new Promise<void>((resolve) => {
    const timer = window.setTimeout(() => {
      reviewWait = null;
      resolve();
    }, ms);
    reviewWait = () => {
      window.clearTimeout(timer);
      reviewWait = null;
      resolve();
    };
  });
}

function requestRetake() {
  if (!reviewing.value || retakeRequested || store.retakesLeft <= 0) return;
  retakeRequested = true;
  reviewWait?.();
}

/**
 * Hold the last shutter frame on the live camera (same freeze as enclose),
 * then continue. Guests with retakes left can redo during this window.
 */
async function showShotReview(): Promise<boolean> {
  if (stopped) return false;
  const last = store.capturedPhotos[store.capturedPhotos.length - 1];
  reviewStillUrl.value = last?.fullDataUrl || last?.dataUrl || "";
  reviewing.value = true;
  retakeRequested = false;
  const seconds = Math.max(1, store.shootingPreviewCountdownSeconds || 3);
  for (let n = seconds; n >= 1; n -= 1) {
    if (stopped || retakeRequested) break;
    reviewSeconds.value = n;
    await sleepReview(1000);
  }
  reviewSeconds.value = 0;
  reviewing.value = false;
  reviewStillUrl.value = "";
  const redo = retakeRequested;
  retakeRequested = false;
  return redo;
}

function grabFrame(): { print: string; full: string } | null {
  const hero = camStage.value ?? paperHero.value;
  if (!hero) return null;
  const video =
    liveVideoRef.value ??
    (hero.querySelector("video") as HTMLVideoElement | null);
  const still = hero.querySelector("img.js-canon-evf");
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  let source: CanvasImageSource | null = null;
  let width = 0;
  let height = 0;
  if (video && video.readyState >= 2 && video.videoWidth > 0) {
    source = video;
    width = video.videoWidth;
    height = video.videoHeight;
  } else if (still instanceof HTMLImageElement && still.naturalWidth > 0) {
    source = still;
    width = still.naturalWidth;
    height = still.naturalHeight;
  }
  if (!source || width === 0 || height === 0) return null;
  const scale = Math.min(1, 3600 / width);
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  if (props.mirror) {
    ctx.translate(canvas.width, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const filter = paperFilter.value;
  if (filter && filter.effectType !== "original") {
    const overlay = filter.overlay;
    applyCaptureLook(ctx, {
      effectType: filter.effectType,
      baseFilter: filter.baseFilter,
      lut: null,
      overlay:
        overlay && overlay.opacity > 0
          ? {
              color: overlay.color,
              blendMode: overlay.blendMode,
              opacity: overlay.opacity,
            }
          : null,
      mediaLayers: [],
      adjustments: store.resolvedAdjustments(filter),
      lrSpatial: filter.lrSpatial,
    });
  }
  // Full frame matches the live view freeze; print still crops to the cell.
  const full = canvas.toDataURL("image/jpeg", 0.92);
  const bar = cropBarPercent.value;
  if (bar > 0.05) {
    const r = highlightedViewRect(canvas.width, canvas.height, bar);
    if (r.sw < canvas.width || r.sh < canvas.height) {
      const cropped = document.createElement("canvas");
      cropped.width = r.sw;
      cropped.height = r.sh;
      const cctx = cropped.getContext("2d");
      if (cctx) {
        cctx.drawImage(canvas, r.sx, r.sy, r.sw, r.sh, 0, 0, r.sw, r.sh);
        return { print: cropped.toDataURL("image/jpeg", 0.92), full };
      }
    }
  }
  return { print: full, full };
}

const highlightRecording = ref(false);
let highlightLeadTimer = 0;

function cancelHighlightLead() {
  if (!highlightLeadTimer) return;
  window.clearTimeout(highlightLeadTimer);
  highlightLeadTimer = 0;
}

function portraitVideo(): HTMLVideoElement | null {
  return liveVideoRef.value;
}

function portraitEvfImage(): HTMLImageElement | null {
  const root = camStage.value ?? paperHero.value;
  const el = root?.querySelector("img.js-canon-evf");
  if (el instanceof HTMLImageElement && el.naturalWidth >= 2) return el;
  return null;
}

function portraitLookMedia() {
  const filter = paperFilter.value;
  const hero = paperHero.value;
  if (!filter || !hero) return [];
  const cell = hero.querySelector(".tlp-cell");
  const mediaEls = cell
    ? [
        ...cell.querySelectorAll<HTMLImageElement | HTMLVideoElement>(
          "img.filter-stack-media, video.filter-stack-media",
        ),
      ]
    : [];
  return filterMediaOverlays(filter)
    .filter(
      (layer) => layer.opacity > 0 && store.overlayMediaFor(filter.id, layer.id),
    )
    .flatMap((layer, i) => {
      const el = mediaEls[i];
      if (el instanceof HTMLVideoElement && el.readyState >= 2) {
        return [{ source: el, blendMode: layer.blendMode, opacity: layer.opacity }];
      }
      if (el instanceof HTMLImageElement && el.complete && el.naturalWidth >= 2) {
        return [{ source: el, blendMode: layer.blendMode, opacity: layer.opacity }];
      }
      return [];
    });
}

function applyHighlightLook(ctx: CanvasRenderingContext2D) {
  const filter = paperFilter.value;
  if (!filter || filter.effectType === "original") return;
  const overlay = filter.overlay;
  applyCaptureLook(ctx, {
    effectType: filter.effectType,
    baseFilter: filter.baseFilter,
    lut: null,
    overlay:
      overlay && overlay.opacity > 0
        ? {
            color: overlay.color,
            blendMode: overlay.blendMode,
            opacity: overlay.opacity,
          }
        : null,
    mediaLayers: portraitLookMedia(),
    adjustments: store.resolvedAdjustments(filter),
    lrSpatial: filter.lrSpatial,
  });
}

function armHighlightRecording(countdownSeconds: number) {
  cancelHighlightLead();
  const delay = Math.max(0, countdownSeconds * 1000 - HIGHLIGHT_LEAD_MS);
  const tryStart = () => {
    highlightLeadTimer = 0;
    if (stopped) return;
    if (isHighlightRecording() || isHighlightFinalizing()) {
      if (!stopped && shooting.value) {
        highlightLeadTimer = window.setTimeout(tryStart, 200);
      }
      return;
    }
    void (async () => {
      let ok = false;
      try {
        ok = await startHighlightCapture({
          stream: paperStream.value,
          video: portraitVideo(),
          getStillImage: () => portraitEvfImage(),
          getMirror: () => props.mirror,
          applyLook: applyHighlightLook,
          cropBarPercent: cropBarPercent.value,
        });
      } catch (e) {
        console.warn("[Highlight] Start failed:", e);
      }
      if (ok) {
        highlightRecording.value = true;
        return;
      }
      if (!stopped && shooting.value) {
        highlightLeadTimer = window.setTimeout(tryStart, 200);
      }
    })();
  };
  highlightLeadTimer = window.setTimeout(tryStart, delay);
}

async function ensureGuestMp4Clip(clipUrl: string): Promise<string> {
  const parsed = await mediaUrlToBytes(clipUrl);
  if (parsed && isPlayableMp4(parsed.bytes)) return clipUrl;
  const remuxed = await remuxToGuestMp4(clipUrl);
  if (remuxed && remuxed !== clipUrl) {
    revokeMediaUrl(clipUrl);
    return remuxed;
  }
  return clipUrl;
}

async function saveHighlightLocally(clipUrl: string, shot: number) {
  const api = window.electronAPI;
  if (!api?.saveHighlightVideo) return;
  const parsed = await mediaUrlToBytes(clipUrl);
  if (!parsed) return;
  const now = new Date();
  const stamp = `${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}-${String(now.getFullYear()).slice(-2)}`;
  const time = `${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}${String(now.getSeconds()).padStart(2, "0")}`;
  try {
    await api.saveHighlightVideo({
      bytes: parsed.bytes,
      filename: `${stamp}/highlight-${shot}-${time}.${parsed.ext}`,
    });
  } catch (e) {
    console.warn("[Highlight] Local save error:", e);
  }
}

async function finishHighlightClip(
  shotNumber: number,
  opts?: { awaitRemux?: boolean },
) {
  const shotIndex = Math.max(0, shotNumber - 1);
  if (!highlightRecording.value) {
    store.addHighlightClip("", shotIndex);
    return;
  }
  highlightRecording.value = false;
  try {
    const clip = await stopHighlightCapture();
    if (!clip) {
      store.addHighlightClip("", shotIndex);
      return;
    }
    store.addHighlightClip(clip, shotIndex);
    const finalize = (async () => {
      const guest = await ensureGuestMp4Clip(clip);
      if (guest !== clip) store.addHighlightClip(guest, shotIndex);
      await saveHighlightLocally(guest, shotNumber);
    })();
    if (opts?.awaitRemux) await finalize;
    return finalize;
  } catch (e) {
    console.warn("[Highlight] Stop failed:", e);
    store.addHighlightClip("", shotIndex);
    if (!isHighlightFinalizing()) abortHighlightCapture();
  }
}

let openingLiveCam = false;

/** After pay, swap the template slot for the landscape live camera. */
async function openLiveCam() {
  if (openingLiveCam || showLiveCam.value || stopped || shooting.value) return;
  if (!paymentStore.hasGuestEmail) return;
  if (store.paymentEnabled && !paymentStore.isPaid && !paymentStore.paidForSession) {
    return;
  }
  const template = props.templates[props.modelValue];
  if (!template) return;
  openingLiveCam = true;
  copiesBeforeSale = store.printCopies;
  store.printCopies = quantity.value;
  store.selectTemplate(template);
  if (store.paymentEnabled && !saleConsumed) {
    const applied = paymentStore.appliedVoucher;
    if (applied) voucherStore.commitUse(applied.id);
    saleConsumed = true;
    paymentStore.grantSessionAccess();
    paymentStore.consume();
    void window.electronAPI?.notifyPaymentSession?.({ phase: "consume" });
  } else {
    paymentStore.grantSessionAccess();
  }
  showLiveCam.value = true;
  try {
    await startPaperCamera();
    await bindLiveVideo();
  } finally {
    openingLiveCam = false;
  }
}

async function bindLiveVideo() {
  // Transition remounts the <video>; wait for it before attaching the stream.
  await nextTick();
  await sleep(80);
  await nextTick();
  const video = liveVideoRef.value;
  if (!video || !paperStream.value) return;
  if (video.srcObject !== paperStream.value) {
    video.srcObject = paperStream.value;
  }
  await video.play().catch(() => undefined);
}

watch(showLiveCam, (on) => {
  if (on) void bindLiveVideo();
});

watch(paperStream, () => {
  if (showLiveCam.value) void bindLiveVideo();
});

/** Start opens the live cam first; a second tap (or Start while live) shoots. */
async function shoot() {
  if (shooting.value) return;
  if (store.paymentEnabled && !paymentStore.isPaid && !paymentStore.paidForSession) return;
  if (!showLiveCam.value) {
    await openLiveCam();
    return;
  }
  const template = props.templates[props.modelValue];
  if (!template) return;
  shooting.value = true;
  store.selectTemplate(template);
  const shots = Math.max(1, store.requiredPhotos);
  let shot = 0;
  while (shot < shots) {
    if (stopped) return;
    const seconds = Math.max(1, store.shootingFirstCountdownSeconds);
    armHighlightRecording(seconds);
    for (let n = seconds; n >= 1; n -= 1) {
      if (stopped) return;
      countdownValue.value = n;
      document.dispatchEvent(new Event("mousemove"));
      await sleep(1000);
    }
    countdownValue.value = 0;
    if (highlightRecording.value) {
      await waitForHighlightLead();
      freezeHighlightCapture();
    }
    flashShot.value = shot;
    showFlash.value = true;
    await nextTick();
    const frame = grabFrame();
    if (!frame) {
      showFlash.value = false;
      flashShot.value = -1;
      highlightRecording.value = false;
      if (!isHighlightFinalizing()) abortHighlightCapture();
      shooting.value = false;
      return;
    }
    store.addPhoto(frame.print, frame.full);
    const clipDone = finishHighlightClip(shot + 1);
    await sleep(180);
    showFlash.value = false;
    flashShot.value = -1;
    const redo = await showShotReview();
    if (redo) {
      await clipDone;
      store.retakeLastPhoto();
      continue;
    }
    if (shot === shots - 1) {
      await clipDone;
      shooting.value = false;
      showLiveCam.value = false;
      showReceiptPreview.value = true;
      selectedCell.value = 0;
      void nextTick(measurePreviewScroll);
      const opened = cellFraming(0);
      store.setSessionCellFraming(0, {
        zoom: Math.max(1, opened.zoom),
        offsetX: clampSlide(opened.offsetX, Math.max(1, opened.zoom)),
        offsetY: clampSlide(opened.offsetY, Math.max(1, opened.zoom)),
      });
      await new Promise<void>((resolve) => {
        previewWait = resolve;
      });
      previewWait = null;
      if (stopped) return;
      // Keep the filled receipt on screen — PrintingView is embedded/hidden,
      // so the feed animation is this sheet with the taken photos.
      wrappingUp.value = true;
      printJob.value = true;
      await sleep(460);
      if (!stopped) await runReceiptFeed();
      return;
    }
    shot += 1;
    await sleep(280);
  }
  countdownValue.value = 0;
  shooting.value = false;
}

// Payment clears → replace the template area with the live camera.
watch(
  () => [paymentStore.isPaid, paymentStore.hasGuestEmail] as const,
  ([paid, emailed]) => {
    if (!paid || !emailed || !store.paymentEnabled || saleConsumed || showLiveCam.value) return;
    void openLiveCam();
  },
);

function onHardwarePrinted() {
  hardwarePrinted.value = true;
}

function runReceiptFeed() {
  feeding.value = true;
  feed.value = 0;
  return new Promise<void>((resolve) => {
    const step = () => {
      if (stopped) {
        resolve();
        return;
      }
      if (hardwarePrinted.value) {
        const jump = Math.max(0.07, (1 - feed.value) * 0.38);
        feed.value = Math.min(1, feed.value + jump);
        if (feed.value >= 0.995) {
          feed.value = 1;
          resolve();
          return;
        }
      } else {
        const cap = 0.84;
        const gap = cap - feed.value;
        if (gap > 0.001) feed.value += Math.max(0.0035, gap * 0.03);
      }
      feedRaf = requestAnimationFrame(step);
    };
    feedRaf = requestAnimationFrame(step);
  }).then(async () => {
    if (feedRaf) cancelAnimationFrame(feedRaf);
    feedRaf = 0;
    await sleep(280);
    if (!stopped) {
      showReceiptPreview.value = false;
      showQr.value = true;
    }
  });
}

function returnToShooting() {
  showQr.value = false;
  printJob.value = false;
  feeding.value = false;
  wrappingUp.value = false;
  feed.value = 0;
  hardwarePrinted.value = false;
  shooting.value = false;
  reviewing.value = false;
  reviewSeconds.value = 0;
  reviewStillUrl.value = "";
  showLiveCam.value = false;
  showReceiptPreview.value = false;
  previewWait?.();
  previewWait = null;
  liveViewFrame.value = "";
  saleConsumed = false;
  openingLiveCam = false;
  store.resetSession();
  if (copiesBeforeSale != null) {
    store.printCopies = copiesBeforeSale;
    copiesBeforeSale = null;
  }
  quantity.value = 1;
  void stopPaperCamera();
  if (store.paymentEnabled) armSale();
  else paymentStore.clearSessionAccess();
}

// U records this sitting as cash so Start can be pressed. A voucher
// field can contain U, so ignore it there.
let lastUBypassAt = 0;
let unsubscribeUHotkey: (() => void) | null = null;

function isUKeyEvent(e: KeyboardEvent) {
  return (
    e.key === "u" ||
    e.key === "U" ||
    e.code === "KeyU" ||
    e.keyCode === 85 ||
    e.which === 85
  );
}

function takeCashPayment() {
  if (stopped || shooting.value) return;
  const now = Date.now();
  if (now - lastUBypassAt < 400) return;
  lastUBypassAt = now;
  if (!store.paymentEnabled || paymentStore.isPaid) return;
  const credit = Math.max(
    paymentStore.remaining,
    paymentStore.amountRequired,
    1,
  );
  paymentStore.addCredit(credit);
  paymentStore.markCashPayment();
}

function onBypassKey(e: KeyboardEvent) {
  if (!isUKeyEvent(e)) return;
  const target = e.target;
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  ) {
    return;
  }
  e.preventDefault();
  e.stopPropagation();
  void takeCashPayment();
}

const paymentQrSrc = computed(() => store.paymentQrUrl);
const canShoot = computed(
  () => paymentStore.hasGuestEmail && (!store.paymentEnabled || paymentStore.isPaid || paymentStore.paidForSession),
);
const quantity = ref(1);
let copiesBeforeSale: number | null = null;
const receiptScroll = ref<HTMLElement | null>(null);
const receiptCanScroll = ref(false);
const previewScroll = ref<HTMLElement | null>(null);
const previewCanScroll = ref(false);
const voucherCode = ref("");
const voucherMessage = ref("");
let billAcceptor: BillAcceptorAdapter | null = null;
let saleConsumed = false;

function sessionPrice(id: string | undefined): number | undefined {
  const unit = templatePrice(id);
  if (unit == null) return undefined;
  return unit * quantity.value;
}

function setQuantity(next: number) {
  if (shooting.value || paymentStore.isPaid || paymentStore.paidForSession) return;
  quantity.value = Math.max(1, Math.min(10, next));
  if (!store.paymentEnabled) return;
  const base = sessionPrice(props.templates[props.modelValue]?.id);
  if (base == null) return;
  paymentStore.listPrice = base;
  const applied = paymentStore.appliedVoucher;
  if (!applied) {
    publishDue(base);
    return;
  }
  const quoted = voucherStore.quote(applied.code, base);
  publishDue(quoted.ok ? quoted.due : base);
}

function templatePrice(id: string | undefined): number | undefined {
  const configured = id ? dashboardStore.priceByTemplateId[id] : undefined;
  return typeof configured === "number" && configured > 0 ? configured : undefined;
}

function armSale() {
  if (!store.paymentEnabled) return;
  const template = props.templates[props.modelValue];
  paymentStore.beginSession(sessionPrice(template?.id));
  voucherCode.value = "";
  voucherMessage.value = "";
  void window.electronAPI?.notifyPaymentSession?.({
    phase: "begin",
    required: paymentStore.amountRequired,
    templateId: template?.id ?? null,
  });
}

function publishDue(due: number) {
  const templateId = props.templates[props.modelValue]?.id ?? null;
  if (due <= 0 || paymentStore.amountReceived >= due) {
    void window.electronAPI?.notifyPaymentSession?.({ phase: "reset" });
  } else {
    void window.electronAPI?.notifyPaymentSession?.({
      phase: "begin",
      required: due,
      templateId,
    });
  }
  paymentStore.setDue(due);
}

function applyVoucherCode() {
  const result = voucherStore.quote(voucherCode.value, paymentStore.listPrice);
  if (!result.ok) {
    voucherMessage.value = result.message;
    return;
  }
  voucherMessage.value = "";
  paymentStore.setAppliedVoucher({
    id: result.voucher.id,
    code: result.voucher.code,
    label: voucherLabel(result.voucher, paymentStore.currency),
  });
  voucherCode.value = "";
  publishDue(result.due);
}

function clearVoucher() {
  paymentStore.setAppliedVoucher(null);
  voucherMessage.value = "";
  publishDue(paymentStore.listPrice);
}

watch(
  () => [props.templates[props.modelValue]?.id, store.paymentEnabled] as const,
  () => {
    if (store.paymentEnabled) armSale();
  },
  { immediate: true },
);

const receiptSheetStyle = computed(() => {
  const template = props.templates[props.modelValue];
  const paper = resolveTemplatePaper(template);
  const aspect = paper.width > 0 ? paper.height / paper.width : 2.4;
  return { "--receipt-ar": String(paper.width > 0 ? paper.width / paper.height : 0.45) };
});

function measureReceiptScroll() {
  const el = receiptScroll.value;
  receiptCanScroll.value = !!el && el.scrollHeight > el.clientHeight + 8;
}

function measurePreviewScroll() {
  const el = previewScroll.value;
  previewCanScroll.value = !!el && el.scrollHeight > el.clientHeight + 8;
}

onMounted(() => {
  window.addEventListener("keydown", onBypassKey, true);
  window.addEventListener("keypress", onBypassKey, true);
  unsubscribeUHotkey = window.electronAPI?.onUHotkey?.(takeCashPayment) ?? null;
  if (typeof ResizeObserver !== "undefined" && receiptScroll.value) {
    const watchSize = new ResizeObserver(() => measureReceiptScroll());
    watchSize.observe(receiptScroll.value);
    onUnmounted(() => watchSize.disconnect());
  }
  void nextTick(measureReceiptScroll);
  if (!store.paymentEnabled) return;
  billAcceptor = createBillAcceptorAdapter();
  billAcceptor.start(paymentStore);
});

watch(
  () => props.modelValue,
  () => {
    void nextTick(measureReceiptScroll);
  },
);

// Template pick only — live camera opens on the landscape CameraView after pay.

onUnmounted(() => {
  stopped = true;
  previewWait?.();
  previewWait = null;
  cancelHighlightLead();
  if (!isHighlightFinalizing()) abortHighlightCapture();
  if (feedRaf) cancelAnimationFrame(feedRaf);
  heroToken += 1;
  clearHeroTimer();
  detachHeroListeners();
  /* detachCatalogListeners();
  catalogObserver?.disconnect();
  catalogObserver = null;
  */
  billAcceptor?.stop();
  billAcceptor = null;
  window.removeEventListener("keydown", onBypassKey, true);
  window.removeEventListener("keypress", onBypassKey, true);
  unsubscribeUHotkey?.();
  unsubscribeUHotkey = null;
  if (store.paymentEnabled && !saleConsumed) {
    paymentStore.reset();
    void window.electronAPI?.notifyPaymentSession?.({ phase: "reset" });
  }
  if (copiesBeforeSale != null && !saleConsumed) {
    store.printCopies = copiesBeforeSale;
    copiesBeforeSale = null;
  }
  void stopPaperCamera();
});
</script>

<template>
  <div class="portrait-template" :class="{ 'kiosk-laid-out': laidOut }">
    <svg
      class="portrait-filter-defs"
      aria-hidden="true"
      focusable="false"
      width="0"
      height="0"
    >
      <filter
        id="portrait-paper-bw"
        x="-30%"
        y="-30%"
        width="160%"
        height="160%"
        color-interpolation-filters="sRGB"
      >
        <feColorMatrix
          v-if="paperPreviewMatrix"
          type="matrix"
          :values="paperPreviewMatrix"
        />
        <feComponentTransfer v-if="paperAdjustmentTable">
          <feFuncR type="table" :tableValues="paperAdjustmentTable" />
          <feFuncG type="table" :tableValues="paperAdjustmentTable" />
          <feFuncB type="table" :tableValues="paperAdjustmentTable" />
        </feComponentTransfer>
        <feColorMatrix
          v-if="paperSaturation"
          type="saturate"
          :values="paperSaturation"
        />
        <feOffset v-if="paperGlow" dx="0" dy="0" result="preGlow" />
        <feColorMatrix
          v-if="paperGlow"
          in="preGlow"
          type="matrix"
          :values="paperGlow.extract"
          result="glowHi"
        />
        <feGaussianBlur
          v-if="paperGlow"
          in="glowHi"
          :stdDeviation="paperGlow.blur"
          result="glowBlur"
        />
        <feComponentTransfer v-if="paperGlow" in="glowBlur" result="glowAmt">
          <feFuncR type="linear" :slope="paperGlow.slopeR" intercept="0" />
          <feFuncG type="linear" :slope="paperGlow.slopeG" intercept="0" />
          <feFuncB type="linear" :slope="paperGlow.slopeB" intercept="0" />
        </feComponentTransfer>
        <feBlend v-if="paperGlow" in="preGlow" in2="glowAmt" mode="screen" />
      </filter>
    </svg>
    <header
      v-if="!showQr"
      class="portrait-heading"
      :style="laidOut ? { ...boxStyle('title'), ...textStyle('title') } : undefined"
    >
      <h1 class="screen-title kiosk-title">
        <template v-if="feeding || wrappingUp">Printing</template>
        <template v-else-if="showReceiptPreview">Your receipt</template>
        <template v-else-if="showLiveCam">Get Ready</template>
        <template v-else-if="laidOut">{{ textOf("title").content }}</template>
        <template v-else-if="portrait">Choose Your Template</template>
        <template v-else>Choose Your<br />Template</template>
      </h1>
      <p class="screen-subtitle">
        <template v-if="feeding || wrappingUp">Your template is printing.</template>
        <template v-else-if="showReceiptPreview">Zoom, then move a photo.</template>
        <template v-else-if="showLiveCam">Tap Start when you are ready to shoot.</template>
        <template v-else>Choose the template you want.</template>
      </p>
    </header>
    <p v-if="templates.length === 0" class="portrait-empty">No templates available.</p>
    <PrintingView v-if="printJob" embedded @printed="onHardwarePrinted" />
    <QRScanView v-if="showQr" inline class="portrait-qr-stage" @finished="returnToShooting" />
    <div
      v-else-if="templates.length > 0"
      class="paper-pick"
      :class="{ 'is-printing': feeding }"
      :style="
        laidOut
          ? { ...boxStyle('carousel'), ...(feeding ? { '--feed': String(feed) } : {}) }
          : feeding
            ? { '--feed': String(feed) }
            : undefined
      "
    >
      <button
        v-if="hasMany && !feeding && !showLiveCam && !showReceiptPreview"
        type="button"
        class="paper-arrow paper-arrow--left"
        aria-label="Previous template"
        :disabled="shooting"
        @click="nudge(-1)"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M15 18l-6-6 6-6" />
        </svg>
      </button>
      <Transition name="receipt-stage" mode="out-in">
        <div
          v-if="showLiveCam"
          key="live"
          ref="camStage"
          class="receipt-live"
          :class="{ 'is-enlarged': liveCamEnlarged }"
        >
          <div class="receipt-live__frame" :style="shotFrameStyle">
            <div class="receipt-live__feed">
              <video
                v-if="paperStream"
                ref="liveVideoRef"
                class="receipt-live__img js-canon-evf"
                :class="{ mirror }"
                :style="{ filter: paperLiveFilter }"
                autoplay
                muted
                playsinline
              />
              <img
                v-else-if="liveViewFrame || paperCanon"
                :src="liveViewFrame"
                class="receipt-live__img js-canon-evf"
                :class="{ mirror }"
                :style="{ filter: paperLiveFilter }"
                alt=""
              />
              <div v-else class="receipt-live__wait">Starting camera…</div>
              <div
                v-if="paperOverlayStyle"
                class="receipt-live__overlay"
                :style="paperOverlayStyle"
              />
              <div
                v-if="paperVignetteStyle"
                class="receipt-live__overlay"
                :style="paperVignetteStyle"
              />
              <div
                v-if="paperGrainStyle"
                class="receipt-live__overlay"
                :style="paperGrainStyle"
              />
              <div
                v-if="countdownValue > 0"
                class="receipt-live__count"
              >
                <div class="receipt-live__count-number">{{ countdownValue }}</div>
              </div>
              <div v-if="reviewing && reviewStillUrl" class="receipt-live__review">
                <img :src="reviewStillUrl" class="receipt-live__review-still" alt="" />
              </div>
              <div v-if="reviewing" class="receipt-live__preview-count">
                <p class="receipt-live__preview-label">{{ freezeNextLabel }}</p>
                <div class="receipt-live__preview-number">{{ reviewSeconds }}</div>
              </div>
              <div v-if="showFlash" class="receipt-live__flash" />
            </div>
          </div>
        </div>
        <div
          v-else-if="showReceiptPreview || wrappingUp || feeding"
          key="preview"
          ref="previewScroll"
          class="receipt-preview"
          :class="{ 'is-feeding': feeding || wrappingUp }"
          @scroll="measurePreviewScroll"
          @pointerdown="!wrappingUp && !feeding && onPreviewPointerDown($event)"
          @pointermove="!wrappingUp && !feeding && onPreviewPointerMove($event)"
          @pointerup="onPreviewPointerUp"
          @pointercancel="onPreviewPointerUp"
        >
          <div class="receipt-preview__sheet" :style="receiptSheetStyle">
            <TemplateLivePreview
              v-if="previewTemplate"
              :template="previewTemplate"
              :photos="previewPhotos"
              :active-index="wrappingUp || feeding ? -1 : selectedCell"
              :mirror="false"
              fluid
            />
          </div>
          <p v-if="previewCanScroll && !wrappingUp && !feeding" class="receipt-swipe">
            Swipe up to see the rest
          </p>
        </div>
        <div
          v-else
          key="template"
          ref="receiptScroll"
          class="receipt-scroll"
          @scroll="measureReceiptScroll"
        >
          <div
            ref="paperHero"
            class="paper-hero"
            :class="{
              'is-dragging': heroDragging,
              'is-settling': heroSettling,
              'is-slide': carouselMotion === 'slide',
            }"
            :style="{ ...receiptSheetStyle, ...heroStyle }"
            @pointerdown="onHeroPointerDown"
            @dragstart.prevent
            @click.capture="onHeroClickCapture"
          >
            <TemplateLivePreview
              v-if="current"
              :template="current"
              :photos="[]"
              :active-index="0"
              :live-stream="null"
              :live-canon="false"
              :mirror="mirror"
              fluid
            />
          </div>
          <p v-if="receiptCanScroll && !shooting" class="receipt-swipe">
            Swipe up to see the rest
          </p>
        </div>
      </Transition>
      <button
        v-if="hasMany && !feeding && !showLiveCam && !showReceiptPreview"
        type="button"
        class="paper-arrow paper-arrow--right"
        aria-label="Next template"
        :disabled="shooting"
        @click="nudge(1)"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M9 18l6-6-6-6" />
        </svg>
      </button>
    </div>
    <!-- Bottom template selection
    <div v-if="templates.length > 0" class="paper-show">
      <div
        :ref="bindPaperShow"
        class="paper-show__clip"
        @pointerdown="onCatalogPointerDown"
        @dragstart.prevent
        @click.capture="onCatalogClickCapture"
      >
        <div
          class="paper-show__track"
          :style="catalogTrackStyle"
          role="listbox"
          aria-label="Templates"
        >
          <button
            v-for="(template, i) in templates"
            :key="template.id"
            type="button"
            class="paper-catalog__item"
            :class="{ 'is-on': i === modelValue }"
            :style="
              catalogSlotPx
                ? { width: `${catalogSlotPx}px`, flexBasis: `${catalogSlotPx}px` }
                : undefined
            "
            :aria-selected="i === modelValue"
            @click="pick(i)"
          >
            <TemplatePreview :template="template" size="mini" />
            <span class="paper-catalog__name">{{ template.name }}</span>
          </button>
        </div>
      </div>
    </div>
    -->
    <footer v-if="!showQr" class="portrait-dock">
      <GuestEmailField v-if="!shooting" compact />
      <p
        v-if="showLiveCam && !shooting && !reviewing && !showReceiptPreview"
        class="portrait-dock__retake-note"
      >
        Tap Start to begin.
      </p>
      <div
        v-else-if="store.paymentEnabled && !shooting && !canShoot && !showReceiptPreview"
        class="portrait-dock__pay"
      >
        <img
          v-if="paymentQrSrc"
          :src="paymentQrSrc"
          alt="Payment QR code"
          class="portrait-dock__qr"
        />
        <div v-else class="portrait-dock__qr portrait-dock__qr--amount">
          {{ paymentStore.currency }}{{ paymentStore.amountRequired }}
        </div>
        <form class="portrait-dock__voucher" @submit.prevent="applyVoucherCode">
          <p class="portrait-dock__instruction">
            Insert a {{ paymentStore.currency }}{{ paymentStore.amountRequired }} bill to operate,
            or scan the QR code for online payment.
          </p>
          <div class="portrait-dock__voucher-row">
            <div class="receipt-qty">
              <span class="receipt-qty__label">Qty</span>
              <button
                type="button"
                class="receipt-qty__btn"
                :disabled="quantity <= 1 || shooting || paymentStore.isPaid"
                @click="setQuantity(quantity - 1)"
              >
                −
              </button>
              <span class="receipt-qty__value">{{ quantity }}</span>
              <button
                type="button"
                class="receipt-qty__btn"
                :disabled="quantity >= 10 || shooting || paymentStore.isPaid"
                @click="setQuantity(quantity + 1)"
              >
                +
              </button>
            </div>
            <template v-if="paymentStore.appliedVoucher">
              <p class="portrait-dock__applied">
                {{ paymentStore.appliedVoucher.code }}
                <span v-if="paymentStore.isPaid"> · Ready</span>
                <span v-else> · {{ paymentStore.currency }}{{ paymentStore.amountRequired }} due</span>
              </p>
              <button type="button" class="portrait-dock__apply" @click="clearVoucher">
                Remove
              </button>
            </template>
            <template v-else>
              <input
                v-model="voucherCode"
                class="portrait-dock__input"
                type="text"
                autocomplete="off"
                spellcheck="false"
                placeholder="Voucher code"
                aria-label="Voucher code"
              />
              <button type="submit" class="portrait-dock__apply">Apply</button>
            </template>
          </div>
          <p v-if="voucherMessage" class="portrait-dock__message">{{ voucherMessage }}</p>
        </form>
      </div>
      <div v-if="showReceiptPreview && !wrappingUp && !feeding" class="receipt-edit">
        <p class="portrait-dock__retake-note">Slide the zoom, then drag a photo to move it.</p>
        <div class="receipt-edit__row">
          <span class="receipt-qty__label">Zoom</span>
          <input
            class="receipt-zoom"
            type="range"
            min="100"
            max="280"
            step="1"
            :value="selectedZoomPercent"
            aria-label="Photo zoom"
            @input="onZoomSlider"
          />
          <span class="receipt-qty__label receipt-zoom__value">{{ selectedZoomPercent }}%</span>
        </div>
      </div>
      <p v-else-if="wrappingUp || feeding" class="portrait-dock__retake-note">
        All done. Your template is printing.
      </p>
      <p v-else-if="countdownValue > 0" class="portrait-dock__retake-note">
        Strike a pose.
      </p>
      <div v-else-if="reviewing" class="portrait-dock__retake-note">
        <p v-if="store.retakesLeft > 0">Keep this shot? Tap Retake to shoot it again.</p>
        <p v-else>{{ freezeNextLabel }}</p>
        <p v-if="reviewSeconds > 0" class="portrait-dock__retake-count">{{ reviewSeconds }}</p>
      </div>
      <button
        v-if="reviewing && !feeding && store.retakesLeft > 0"
        type="button"
        class="portrait-dock__shoot portrait-dock__retake"
        :style="laidOut ? buttonLook('selectBtn') : undefined"
        @click="requestRetake"
      >
        Retake
      </button>
      <button
        v-if="showReceiptPreview && !wrappingUp && !feeding"
        type="button"
        class="portrait-dock__shoot"
        :style="laidOut ? buttonLook('selectBtn') : undefined"
        @click="confirmReceiptPreview"
      >
        Print
      </button>
      <button
        v-else-if="!feeding && !wrappingUp"
        type="button"
        class="portrait-dock__shoot"
        :style="laidOut ? buttonLook('selectBtn') : undefined"
        :disabled="!canShoot || shooting"
        @click="shoot"
      >
        {{ laidOut ? buttonLabel("selectBtn", "Start") : "Start" }}
      </button>
    </footer>
  </div>
</template>

<style scoped>
.portrait-template.kiosk-laid-out {
  padding: 0;
}

.portrait-template.kiosk-laid-out .portrait-heading,
.portrait-template.kiosk-laid-out .paper-pick {
  margin: 0;
}

.portrait-template.kiosk-laid-out .portrait-heading .screen-title {
  white-space: pre-wrap;
  font-size: inherit;
  color: inherit;
}

.portrait-template.kiosk-laid-out .portrait-dock {
  display: contents;
}

.portrait-template.kiosk-laid-out .portrait-dock__retake-note {
  position: absolute;
  left: 4%;
  right: 28%;
  bottom: 1.4rem;
  z-index: 8;
}

.portrait-template.kiosk-laid-out .portrait-dock__pay {
  position: absolute;
  left: 4%;
  right: 4%;
  bottom: 1.2rem;
  z-index: 8;
  width: auto;
}

.portrait-template.kiosk-laid-out .portrait-dock__shoot {
  flex: none;
  min-width: 0;
}

.portrait-template {
  position: relative;
  width: 100%;
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-start;
  box-sizing: border-box;
  /* Stay inside the wood frame and corner ornaments. */
  padding: 0 1.65rem 0;
}

.portrait-heading {
  margin: 1.35rem 0 0.45rem;
  text-align: center;
}

.screen-title {
  font-family: var(--font-display);
  font-size: 1.5rem;
  font-weight: 700;
  line-height: 1.2;
  color: var(--color-brown-dark);
  text-align: center;
  margin: 0;
}

.screen-subtitle {
  margin: 0.2rem 0 0;
  font-family: var(--font-display);
  font-size: 1.05rem;
  font-weight: 600;
  line-height: 1.3;
  color: var(--color-brown);
}

.portrait-empty {
  margin: 2rem 0 0;
  font-family: var(--font-display);
  font-size: 1.5rem;
  color: var(--color-brown);
}

.paper-show {
  width: 100%;
  flex-shrink: 0;
  margin-top: 0.35rem;
}

.paper-show__clip {
  width: 100%;
  overflow-x: hidden;
  overflow-y: visible;
  touch-action: pan-y;
  user-select: none;
}

.paper-show__track {
  display: flex;
  width: max-content;
}

.paper-show__clip :deep(.template-preview-root),
.paper-show__clip :deep(img) {
  pointer-events: none;
  -webkit-user-drag: none;
  user-select: none;
}

.paper-catalog__item {
  flex: 0 0 4.5rem;
  width: 4.5rem;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.1rem;
  padding: 0.12rem 0.08rem 0.16rem;
  border: 2px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--color-brown);
  cursor: pointer;
  touch-action: pan-y;
}

.paper-catalog__item.is-on {
  border-color: var(--color-brown-dark);
  background: rgba(255, 255, 255, 0.55);
}

.paper-catalog__name {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--font-display);
  font-size: 0.68rem;
  font-weight: 700;
  line-height: 1.15;
}

.paper-catalog__item :deep(.template-preview-root) {
  width: auto;
  max-width: 100%;
  max-height: 4.4rem;
}

.paper-catalog__item :deep(.template-preview-root--mini) {
  --mini-frame-w: 16px;
  --mini-frame-h: 12px;
  --mini-gap: 2px;
  --mini-pad: 2px;
}

.paper-catalog__item :deep(.preview-thumbnail--mini),
.paper-catalog__item :deep(.preview-frame-overlay--mini) {
  width: auto;
  max-width: 100%;
  height: auto;
  max-height: 4.4rem;
  aspect-ratio: auto;
}

.paper-catalog__item :deep(.preview-thumbnail img),
.paper-catalog__item :deep(.preview-frame-overlay img) {
  display: block;
  width: auto;
  height: auto;
  max-width: 100%;
  max-height: 4.4rem;
  object-fit: contain;
}

.receipt-stage-enter-active,
.receipt-stage-leave-active {
  transition:
    opacity 0.38s ease,
    transform 0.45s cubic-bezier(0.22, 0.82, 0.24, 1);
}

.receipt-stage-enter-from {
  opacity: 0;
  transform: translateY(1.4rem) scale(0.94);
}

.receipt-stage-leave-to {
  opacity: 0;
  transform: translateY(-0.8rem) scale(0.97);
}

.receipt-live {
  position: relative;
  flex: 1 1 auto;
  align-self: stretch;
  min-height: 0;
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0.5rem 0.35rem 0.85rem;
  box-sizing: border-box;
}

.receipt-live__frame {
  /* Tall portrait frame on receipt booth; cell bars still dim the sides. */
  aspect-ratio: 3 / 4;
  width: auto;
  height: 90cqh;
  max-width: 98cqw;
  max-height: 90cqh;
  padding: 0.7rem;
  box-sizing: border-box;
  border-radius: 12px;
  background: url("/wood.svg") repeat;
  background-color: var(--color-wood);
  box-shadow:
    inset 0 1px 0 rgba(255, 248, 236, 0.22),
    0 12px 28px rgba(28, 20, 14, 0.34);
  transform-origin: center center;
  transition:
    width 0.55s cubic-bezier(0.22, 0.82, 0.24, 1),
    max-height 0.55s cubic-bezier(0.22, 0.82, 0.24, 1),
    padding 0.55s ease,
    box-shadow 0.55s ease;
  animation: receipt-cam-settle 0.65s cubic-bezier(0.22, 0.82, 0.24, 1) both;
}

.receipt-live.is-enlarged .receipt-live__frame {
  width: auto;
  height: 96cqh;
  max-width: 100cqw;
  max-height: 96cqh;
  padding: 0.85rem;
  box-shadow:
    inset 0 1px 0 rgba(255, 248, 236, 0.22),
    0 16px 36px rgba(28, 20, 14, 0.4);
}

@keyframes receipt-cam-settle {
  from {
    opacity: 0.35;
    transform: scale(0.88);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

.receipt-live__feed {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  border-radius: 4px;
  background: #111;
  isolation: isolate;
}

.receipt-live__img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  transform: translate(var(--shot-x, 0%), var(--shot-y, 0%))
    scale(var(--shot-zoom, 1));
  transform-origin: center center;
}

.receipt-live__img.mirror {
  transform: translate(var(--shot-x, 0%), var(--shot-y, 0%))
    scale(var(--shot-zoom, 1)) scaleX(-1);
}

.receipt-live__wait {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  color: #fbf2de;
  font-family: var(--font-display);
  font-size: 1.15rem;
  font-weight: 700;
}

.receipt-live__overlay {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 1;
}

.receipt-live__count {
  position: absolute;
  inset: 0;
  z-index: 4;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.5);
  pointer-events: none;
}

.receipt-live__count-number {
  font-family: var(--font-display);
  font-size: 12rem;
  font-weight: 700;
  color: white;
  text-shadow: 0 0 60px rgba(201, 162, 39, 0.8);
  animation: countPulse 1s ease-in-out infinite;
}

@keyframes countPulse {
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

.receipt-live__review {
  position: absolute;
  inset: 0;
  z-index: 4;
  pointer-events: none;
  background: #111;
  overflow: hidden;
}

.receipt-live__review-still {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.receipt-live__preview-count {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 18px;
  z-index: 5;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.15rem;
  pointer-events: none;
}

.receipt-live__preview-label {
  margin: 0;
  font-family: var(--font-display);
  font-size: 1.15rem;
  font-weight: 600;
  letter-spacing: 0.06em;
  color: #f4e6c3;
  text-shadow: 0 2px 10px rgba(0, 0, 0, 0.85);
}

.receipt-live__preview-number {
  font-family: var(--font-display);
  font-size: 3.25rem;
  font-weight: 700;
  line-height: 1;
  color: white;
  text-shadow:
    0 2px 10px rgba(0, 0, 0, 0.85),
    0 0 28px rgba(201, 162, 39, 0.55);
  animation: countPulse 1s ease-in-out infinite;
}

.receipt-live__flash {
  position: absolute;
  inset: 0;
  z-index: 6;
  background: #fff;
  pointer-events: none;
  animation: receipt-flash 0.28s ease-out both;
}

@keyframes receipt-flash {
  from {
    opacity: 0.95;
  }
  to {
    opacity: 0;
  }
}

.receipt-preview {
  position: relative;
  flex: 1 1 auto;
  align-self: stretch;
  min-height: 0;
  width: 100%;
  overflow-x: hidden;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-start;
  padding: 0.35rem 0.6rem 2.4rem;
  box-sizing: border-box;
  touch-action: pan-y;
  -webkit-overflow-scrolling: touch;
}

.receipt-preview__sheet {
  flex: 0 0 auto;
  width: min(22rem, 100%);
  height: auto;
  aspect-ratio: var(--receipt-ar, 0.45);
  container-type: size;
  display: flex;
  align-items: center;
  justify-content: center;
}

.paper-pick.is-printing .receipt-preview__sheet {
  transform: translateY(calc(var(--feed, 0) * 112%));
}

.receipt-preview.is-feeding {
  overflow: hidden;
  pointer-events: none;
}

.receipt-preview :deep(.tlp-cell) {
  touch-action: none;
}

.receipt-edit {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}

.receipt-edit__row {
  display: flex;
  align-items: center;
  gap: 0.55rem;
}

.receipt-zoom {
  flex: 1 1 auto;
  min-width: 0;
  height: 1.6rem;
  margin: 0;
  accent-color: #c9a227;
  cursor: pointer;
}

.receipt-zoom__value {
  min-width: 3.1rem;
  text-align: right;
}

.receipt-scroll {
  position: relative;
  flex: 1 1 auto;
  align-self: stretch;
  min-height: 0;
  width: 100%;
  overflow-x: hidden;
  overflow-y: auto;
  padding: 0.25rem 3.2rem 2.4rem;
  box-sizing: border-box;
}

.receipt-swipe {
  position: sticky;
  bottom: 0.45rem;
  z-index: 6;
  width: fit-content;
  margin: -1.6rem auto 0.35rem;
  padding: 0.35rem 0.85rem;
  border-radius: 999px;
  background: rgba(28, 20, 14, 0.82);
  color: #fff8ec;
  font-family: var(--font-display);
  font-size: 0.9rem;
  font-weight: 700;
  pointer-events: none;
}

.paper-pick {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  justify-content: flex-start;
  overflow: hidden;
  container-type: size;
}

.paper-pick.is-printing .paper-hero {
  transform: translateY(calc(var(--feed, 0) * 112%));
}

.portrait-qr-stage {
  position: absolute;
  inset: 0;
  z-index: 20;
  width: 100%;
  height: 100%;
  background: var(--color-cream, #f5f0e1);
  animation: portrait-qr-in 0.6s ease both;
}

@keyframes portrait-qr-in {
  from { opacity: 0; transform: translateY(36px); }
  to { opacity: 1; transform: translateY(0); }
}

.portrait-filter-defs {
  position: absolute;
  width: 0;
  height: 0;
  pointer-events: none;
}

.receipt-scroll .paper-hero {
  flex: 0 0 auto;
  width: min(22rem, 100%);
  height: auto;
  min-height: 0;
  margin: 0 auto;
  aspect-ratio: var(--receipt-ar, 0.45);
  align-items: stretch;
}

.paper-hero {
  flex: 1 1 auto;
  width: 100%;
  height: 100%;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  container-type: size;
  position: relative;
  cursor: pointer;
  touch-action: pan-y;
  user-select: none;
}

.paper-hero.is-settling {
  transition: opacity 0.28s ease;
}

.paper-hero.is-settling.is-slide {
  transition: transform 0.28s cubic-bezier(0.22, 0.82, 0.24, 1);
}

.paper-hero.is-dragging {
  cursor: grabbing;
  transition: none;
}

.paper-hero :deep(.template-preview-root),
.paper-hero :deep(video),
.paper-hero :deep(img) {
  pointer-events: none;
  -webkit-user-drag: none;
  user-select: none;
}

.paper-hero :deep(.tlp-active::before) {
  content: none;
  animation: none;
  box-shadow: none;
}

.paper-arrow {
  position: absolute;
  top: 50%;
  z-index: 5;
  width: 48px;
  height: 48px;
  min-width: 48px;
  min-height: 48px;
  margin-top: -24px;
  padding: 0;
  border: none;
  border-radius: 14px;
  background: linear-gradient(180deg, var(--color-wood) 0%, var(--color-wood-dark) 100%);
  color: var(--color-cream, #fbf2de);
  box-shadow: inset 0 1px 0 rgba(255, 248, 236, 0.28), 0 2px 0 rgba(0, 0, 0, 0.35);
  cursor: pointer;
}

.paper-arrow:disabled {
  opacity: 0.35;
  cursor: default;
}

.paper-arrow:active {
  background: var(--color-wood-dark);
  box-shadow: inset 0 2px 4px rgba(0, 0, 0, 0.35);
}

.paper-arrow svg {
  width: 28px;
  height: 28px;
}

.paper-arrow--left {
  left: 0.35rem;
}

.paper-arrow--right {
  right: 0.35rem;
}

.portrait-dock {
  position: relative;
  z-index: 40;
  flex-shrink: 0;
  align-self: stretch;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 0.65rem;
  /* Break out of the page padding so the bar reaches both edges. */
  width: calc(100% + 1.65rem + 1.65rem + 1.25rem + 1.25rem);
  margin-left: calc(-1.65rem - 1.25rem);
  margin-right: calc(-1.65rem - 1.25rem);
  padding: 0.5rem 0.8rem 0.55rem;
  background: linear-gradient(180deg, var(--color-wood) 0%, var(--color-wood-dark) 100%);
  color: rgba(251, 242, 222, 0.78);
  box-shadow: inset 0 1px 0 rgba(0, 0, 0, 0.35);
}

.portrait-dock__pay {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
  gap: 0.45rem 0.85rem;
  flex: 1 1 auto;
  min-width: 0;
}

.portrait-dock__qr {
  width: 7.4rem;
  height: 7.4rem;
  flex: 0 0 auto;
  object-fit: contain;
  background: #fff;
  border-radius: 10px;
}

.portrait-dock__qr--amount {
  display: flex;
  align-items: center;
  justify-content: center;
  font-family: var(--font-display);
  font-size: 1.15rem;
  font-weight: 700;
  color: #1c140e;
  text-align: center;
  padding: 0.35rem;
}

.portrait-dock__voucher {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 0.4rem;
  flex: 1 1 auto;
  min-width: 0;
}

.portrait-dock__instruction {
  margin: 0;
  font-family: var(--font-display);
  font-size: 0.86rem;
  font-weight: 700;
  line-height: 1.2;
  color: var(--color-cream, #fbf2de);
}

.portrait-dock__voucher-row {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  min-width: 0;
}

.portrait-dock__input {
  flex: 1 1 7rem;
  min-width: 0;
  height: 2.25rem;
  padding: 0 0.6rem;
  border: 1px solid rgba(255, 248, 236, 0.28);
  border-radius: 8px;
  background: #2a211a;
  color: #fff8ec;
  font-family: var(--font-display);
  font-size: 0.95rem;
}

.portrait-dock__input::placeholder {
  color: rgba(255, 248, 236, 0.55);
}

.portrait-dock__apply {
  height: 2.25rem;
  padding: 0 0.8rem;
  border: none;
  border-radius: 8px;
  background: #fff8ec;
  color: #1c140e;
  font-family: var(--font-display);
  font-size: 0.85rem;
  font-weight: 700;
  cursor: pointer;
}

.portrait-dock__applied,
.portrait-dock__message {
  margin: 0;
  font-family: var(--font-display);
  font-size: 0.82rem;
  color: var(--color-cream, #fbf2de);
}

.portrait-dock__applied {
  flex: 1 1 auto;
  min-width: 0;
}

.portrait-dock__message {
  color: #f0b4a4;
}

.portrait-dock__shoot {
  flex: 0 0 7.4rem;
  width: 7.4rem;
  height: 7.4rem;
  min-width: 7.4rem;
  padding: 0;
  border: none;
  border-radius: 12px;
  background: #e4c48a;
  color: #1c140e;
  font-family: var(--font-display);
  font-size: 1.25rem;
  font-weight: 700;
  cursor: pointer;
}

.portrait-dock__shoot:disabled {
  opacity: 0.4;
  cursor: default;
}

.portrait-dock__retake {
  background: #fff8ec;
}

.receipt-qty {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.35rem;
  flex: 0 0 auto;
}

.receipt-qty__label,
.receipt-qty__value {
  font-family: var(--font-display);
  font-weight: 700;
  color: var(--color-cream, #fbf2de);
}

.receipt-qty__value {
  min-width: 1.2rem;
  text-align: center;
  font-size: 1.2rem;
}

.receipt-qty__btn {
  width: 2.1rem;
  height: 2.1rem;
  border: none;
  border-radius: 8px;
  background: #fff8ec;
  color: #1c140e;
  font-size: 1.3rem;
  font-weight: 700;
  cursor: pointer;
}

.receipt-qty__btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.portrait-dock__retake-note {
  flex: 1 1 auto;
  margin: 0;
  padding: 0 0.4rem;
  font-family: var(--font-display);
  font-size: 1.15rem;
  font-weight: 700;
  line-height: 1.25;
  color: var(--color-cream, #fbf2de);
}

.portrait-dock__retake-note p {
  margin: 0;
}

.portrait-dock__retake-count {
  margin-top: 0.2rem;
  font-size: 2rem;
  line-height: 1;
}
</style>
