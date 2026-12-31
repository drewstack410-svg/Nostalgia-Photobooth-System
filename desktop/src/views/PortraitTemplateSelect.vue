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
} = useKioskScreen("newspaperTemplates");
const carouselMotion = computed(() => carouselAnimation("fade"));
const heroShift = ref(0);
const paymentStore = usePaymentStore();
const dashboardStore = useDashboardStore();
const voucherStore = useVoucherStore();
const portrait = computed(() => screenOrientation.value === "portrait");

/** Newspaper starts on B & W, including this in-page portrait shoot. */
const paperFilter = computed(() => {
  const filters = store.activeFilters.filter((f) =>
    filterFitsBoothMode(f, "newspaper"),
  );
  const id = preferredFilterId(filters, "newspaper");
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
                paintCanonEvfImages(dataUrl, paperHero.value);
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

/** Pause on the shot so the guest can spend a retake. */
async function offerRetake(): Promise<boolean> {
  if (stopped || store.retakesLeft <= 0) return false;
  reviewing.value = true;
  retakeRequested = false;
  const seconds = Math.max(1, store.retakeCountdownSeconds || 5);
  for (let n = seconds; n >= 1; n -= 1) {
    if (stopped || retakeRequested) break;
    reviewSeconds.value = n;
    await sleepReview(1000);
  }
  reviewSeconds.value = 0;
  reviewing.value = false;
  const redo = retakeRequested;
  retakeRequested = false;
  return redo;
}

function grabFrame(): string | null {
  const hero = paperHero.value;
  if (!hero) return null;
  const video = hero.querySelector("video");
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
    const cell = hero.querySelector(".tlp-cell");
    const mediaEls = cell
      ? [
          ...cell.querySelectorAll<HTMLImageElement | HTMLVideoElement>(
            "img.filter-stack-media, video.filter-stack-media",
          ),
        ]
      : [];
    const mediaLayers = filterMediaOverlays(filter)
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
      mediaLayers,
      adjustments: store.resolvedAdjustments(filter),
      lrSpatial: filter.lrSpatial,
    });
  }
  return canvas.toDataURL("image/jpeg", 0.92);
}

const highlightRecording = ref(false);
let highlightLeadTimer = 0;

function cancelHighlightLead() {
  if (!highlightLeadTimer) return;
  window.clearTimeout(highlightLeadTimer);
  highlightLeadTimer = 0;
}

function portraitVideo(): HTMLVideoElement | null {
  const el = paperHero.value?.querySelector("video");
  return el instanceof HTMLVideoElement ? el : null;
}

function portraitEvfImage(): HTMLImageElement | null {
  const el = paperHero.value?.querySelector("img.js-canon-evf");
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
          cropBarPercent: 0,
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

async function shoot() {
  if (shooting.value) return;
  if (store.paymentEnabled && !paymentStore.isPaid && !paymentStore.paidForSession) return;
  const template = props.templates[props.modelValue];
  if (!template) return;
  shooting.value = true;
  store.selectTemplate(template);
  if (store.paymentEnabled && !saleConsumed) {
    const applied = paymentStore.appliedVoucher;
    if (applied) voucherStore.commitUse(applied.id);
    saleConsumed = true;
    paymentStore.grantSessionAccess();
    paymentStore.consume();
    void window.electronAPI?.notifyPaymentSession?.({ phase: "consume" });
  } else if (!store.paymentEnabled) {
    paymentStore.grantSessionAccess();
  }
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
    store.addPhoto(frame);
    const clipDone = finishHighlightClip(shot + 1);
    await sleep(180);
    showFlash.value = false;
    flashShot.value = -1;
    const redo = await offerRetake();
    if (redo) {
      await clipDone;
      store.retakeLastPhoto();
      continue;
    }
    if (shot === shots - 1) {
      wrappingUp.value = true;
      await clipDone;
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
        const jump = Math.max(0.003, (1 - feed.value) * 0.02);
        feed.value = Math.min(1, feed.value + jump);
        if (feed.value >= 0.995) {
          feed.value = 1;
          resolve();
          return;
        }
      } else {
        const cap = 0.84;
        const gap = cap - feed.value;
        if (gap > 0.001) feed.value += Math.max(0.0007, gap * 0.006);
      }
      feedRaf = requestAnimationFrame(step);
    };
    feedRaf = requestAnimationFrame(step);
  }).then(async () => {
    if (feedRaf) cancelAnimationFrame(feedRaf);
    feedRaf = 0;
    await sleep(1200);
    if (!stopped) showQr.value = true;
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
  saleConsumed = false;
  store.resetSession();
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
  () => !store.paymentEnabled || paymentStore.isPaid || paymentStore.paidForSession,
);
const voucherCode = ref("");
const voucherMessage = ref("");
let billAcceptor: BillAcceptorAdapter | null = null;
let saleConsumed = false;

function templatePrice(id: string | undefined): number | undefined {
  const configured = id ? dashboardStore.priceByTemplateId[id] : undefined;
  return typeof configured === "number" && configured > 0 ? configured : undefined;
}

function armSale() {
  if (!store.paymentEnabled) return;
  const template = props.templates[props.modelValue];
  paymentStore.beginSession(templatePrice(template?.id));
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

onMounted(() => {
  window.addEventListener("keydown", onBypassKey, true);
  window.addEventListener("keypress", onBypassKey, true);
  unsubscribeUHotkey = window.electronAPI?.onUHotkey?.(takeCashPayment) ?? null;
  if (!store.paymentEnabled) return;
  billAcceptor = createBillAcceptorAdapter();
  billAcceptor.start(paymentStore);
});

watch(
  () => props.live,
  (on) => {
    if (on) void startPaperCamera();
  },
  { immediate: true },
);

onUnmounted(() => {
  stopped = true;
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
        <template v-if="feeding">Printing</template>
        <template v-else-if="laidOut">{{ textOf("title").content }}</template>
        <template v-else-if="portrait">Choose Your Template</template>
        <template v-else>Choose Your<br />Template</template>
      </h1>
      <p class="screen-subtitle">
        <template v-if="feeding">Your template is printing.</template>
        <template v-else>Choose the template you want.</template>
      </p>
    </header>
    <p v-if="templates.length === 0" class="portrait-empty">No templates available.</p>
    <PrintingView v-if="printJob" embedded @printed="onHardwarePrinted" />
    <QRScanView
      v-if="showQr"
      inline
      screen-id="newspaperQr"
      class="portrait-qr-stage"
      @finished="returnToShooting"
    />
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
        v-if="hasMany && !feeding"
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
      <div
        ref="paperHero"
        class="paper-hero"
        :class="{
          'is-dragging': heroDragging,
          'is-settling': heroSettling,
          'is-slide': carouselMotion === 'slide',
        }"
        :style="heroStyle"
        @pointerdown="onHeroPointerDown"
        @dragstart.prevent
        @click.capture="onHeroClickCapture"
      >
        <TemplateLivePreview
          v-if="current"
          :template="current"
          :photos="shooting ? store.capturedPhotos.map((photo) => photo.dataUrl) : []"
          :active-index="shooting ? store.capturedPhotos.length : 0"
          :live-stream="paperStream"
          :live-canon="paperCanon"
          :mirror="mirror"
          :live-filter="paperLiveFilter"
          :live-overlay-style="paperOverlayStyle"
          :live-medias="paperMediaLayers"
          :live-vignette-style="paperVignetteStyle"
          :live-grain-style="paperGrainStyle"
          :countdown="countdownValue"
          :flash-shot="showFlash ? flashShot : -1"
          fluid
        />
      </div>
      <button
        v-if="hasMany && !feeding"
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
    <div
      v-if="laidOut && !showQr"
      class="portrait-dock-bg"
      aria-hidden="true"
      :style="boxStyle('dock')"
    />
    <footer
      v-if="!showQr"
      class="portrait-dock"
    >
      <div
        class="portrait-dock__fields"
        :class="{
          'portrait-dock__fields--free': !(store.paymentEnabled && !canShoot && !shooting),
        }"
      >
      <GuestEmailField
        v-if="!shooting && !(store.paymentEnabled && canShoot)"
        compact
        :style="laidOut ? boxStyle('emailField') : undefined"
      />
      <p
        v-if="store.paymentEnabled && canShoot && !shooting && !reviewing"
        class="portrait-dock__retake-note portrait-dock__retake-note--paid"
      >
        Payment received. Tap Start to continue.
      </p>
      <div
        v-else-if="store.paymentEnabled && !shooting"
        class="portrait-dock__pay"
      >
        <img
          v-if="paymentQrSrc"
          :src="paymentQrSrc"
          alt="Payment QR code"
          class="portrait-dock__qr"
          :style="laidOut ? boxStyle('qrFrame') : undefined"
        />
        <div
          v-else
          class="portrait-dock__qr portrait-dock__qr--amount"
          :style="laidOut ? boxStyle('qrFrame') : undefined"
        >
          {{ paymentStore.currency }}{{ paymentStore.amountRequired }}
        </div>
        <form
          class="portrait-dock__voucher"
          :style="laidOut ? boxStyle('paymentBar') : undefined"
          @submit.prevent="applyVoucherCode"
        >
          <p class="portrait-dock__instruction">
            Insert a {{ paymentStore.currency }}{{ paymentStore.amountRequired }} bill to operate,
            or scan the QR code for online payment.
          </p>
          <div v-if="paymentStore.appliedVoucher" class="portrait-dock__voucher-row">
            <p class="portrait-dock__applied">
              {{ paymentStore.appliedVoucher.code }}
              <span v-if="paymentStore.isPaid"> · Ready</span>
              <span v-else> · {{ paymentStore.currency }}{{ paymentStore.amountRequired }} due</span>
            </p>
            <button type="button" class="portrait-dock__apply" @click="clearVoucher">
              Remove
            </button>
          </div>
          <div v-else class="portrait-dock__voucher-row">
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
          </div>
          <p v-if="voucherMessage" class="portrait-dock__message">{{ voucherMessage }}</p>
        </form>
      </div>
      <p v-if="wrappingUp || feeding" class="portrait-dock__retake-note">
        All done. Your template is printing.
      </p>
      <p v-else-if="countdownValue > 0" class="portrait-dock__retake-note portrait-dock__retake-note--pose">
        STRIKE A POSE!
      </p>
      <div v-else-if="reviewing" class="portrait-dock__retake-note">
        <p>Keep this shot? Tap Retake to shoot it again. ({{ store.retakesLeft }}/{{ store.retakesPerSession }} left)</p>
        <p v-if="reviewSeconds > 0" class="portrait-dock__retake-count">{{ reviewSeconds }}</p>
        <button
          v-if="!feeding"
          type="button"
          class="portrait-dock__retake-btn"
          @click="requestRetake"
        >
          Retake ({{ store.retakesLeft }}/{{ store.retakesPerSession }})
        </button>
      </div>
      </div>
      <button
        v-if="!shooting && !feeding && !wrappingUp"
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
  font-size: clamp(1.4rem, 4.6vw, 2.15rem);
  color: inherit;
}

.portrait-template.kiosk-laid-out .portrait-dock,
.portrait-template.kiosk-laid-out .portrait-dock__fields {
  display: contents;
}

.portrait-dock-bg {
  position: absolute;
  pointer-events: none;
  background: linear-gradient(180deg, var(--color-wood) 0%, var(--color-wood-dark) 100%);
  box-shadow: inset 0 1px 0 rgba(0, 0, 0, 0.35);
}

.portrait-template.kiosk-laid-out :deep(.guest-email) {
  position: absolute;
  width: auto;
  margin: 0;
}

.portrait-template.kiosk-laid-out .portrait-dock__retake-note {
  position: absolute;
  left: 4%;
  right: 4%;
  top: 84%;
  bottom: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  z-index: 30;
}

.portrait-template.kiosk-laid-out .portrait-dock__pay {
  display: contents;
}

.portrait-template.kiosk-laid-out .portrait-dock__qr,
.portrait-template.kiosk-laid-out .portrait-dock__voucher {
  position: absolute;
  margin: 0;
}

.portrait-template.kiosk-laid-out .portrait-dock__shoot {
  position: absolute;
  margin: 0;
  flex: none;
  min-width: 0;
  min-height: 0;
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

.paper-pick {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  width: 100%;
  box-sizing: border-box;
  padding: 0.35rem 0 0.75rem;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  justify-content: center;
  overflow: hidden;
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
  display: grid;
  grid-template-columns: minmax(0, 1fr) 7.5rem;
  grid-template-areas: "pay start";
  align-items: center;
  gap: 0.9rem;
  /* Cancel this screen's side inset and the template page padding. */
  width: auto;
  margin-left: calc(-1.65rem - 1.25rem);
  margin-right: calc(-1.65rem - 1.25rem);
  padding: 0.75rem 1rem 0.85rem;
  background: linear-gradient(180deg, var(--color-wood) 0%, var(--color-wood-dark) 100%);
  color: rgba(251, 242, 222, 0.78);
  box-shadow: inset 0 1px 0 rgba(0, 0, 0, 0.35);
}

.portrait-dock__fields {
  grid-area: pay;
  display: grid;
  grid-template-columns: 7.5rem minmax(0, 1fr);
  grid-template-rows: auto auto;
  grid-template-areas:
    "qr email"
    "qr voucher";
  align-items: center;
  gap: 0.35rem 0.85rem;
  min-width: 0;
  width: 100%;
}

.portrait-dock__fields--free {
  grid-template-columns: minmax(0, 1fr);
  grid-template-areas:
    "email"
    "voucher";
}

.portrait-dock :deep(.guest-email) {
  grid-area: email;
  min-width: 0;
  width: 100%;
  gap: 0.15rem;
}

.portrait-dock :deep(.guest-email__label) {
  font-size: 0.82rem;
}

.portrait-dock :deep(.guest-email__input) {
  height: 2.2rem;
  font-size: 0.92rem;
}

.portrait-dock :deep(.guest-email__hint) {
  font-size: 0.72rem;
  line-height: 1.1;
}

.portrait-dock__pay {
  display: contents;
}

.portrait-dock__qr {
  grid-area: qr;
  width: 7.5rem;
  height: 7.5rem;
  flex: 0 0 auto;
  object-fit: contain;
  background: #fff;
  border-radius: 10px;
}

.portrait-dock__voucher {
  grid-area: voucher;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 0.25rem;
  min-width: 0;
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
  grid-area: start;
  align-self: stretch;
  width: 7.5rem;
  min-height: 7.5rem;
  min-width: 7.5rem;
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

.portrait-dock__retake-btn {
  margin-top: 0.45rem;
  padding: 0.55rem 1.8rem;
  border-radius: 999px;
  background: linear-gradient(180deg, #d97706 0%, #b45309 100%);
  color: #fff;
  border: 2px solid #fff8e7;
  font-family: var(--font-display);
  font-size: 1.15rem;
  font-weight: 800;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.45);
  cursor: pointer;
}

.portrait-dock__retake-btn:active {
  transform: scale(0.97);
}

.portrait-template.kiosk-laid-out .portrait-dock__retake-note--paid {
  left: 4%;
  right: 32%;
  align-items: flex-start;
  text-align: left;
}

.portrait-dock__retake-note--paid {
  align-items: flex-start;
  text-align: left;
}

.portrait-dock__retake-note--pose {
  font-size: 1.65rem;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #fff8e7;
}

.portrait-dock__retake-note {
  grid-area: voucher;
  flex: 1 1 auto;
  align-self: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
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
