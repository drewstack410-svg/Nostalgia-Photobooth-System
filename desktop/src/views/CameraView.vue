<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch, nextTick } from "vue";
import { storeToRefs } from "pinia";
import { useRouter } from "vue-router";
import { usePhotoboothStore } from "@/stores/photobooth";
import type { CameraFilter, Template } from "@/stores/photobooth";
import { filterMediaOverlays, preferredFilterId } from "@/stores/photobooth";
import { usePaymentStore } from "@/stores/payment";
import { loadLut } from "@/utils/lut";
import type { ParsedLut } from "@/utils/lut";
import { applyCaptureLook } from "@/utils/applyCaptureLook";
import {
  BW_MATRIX,
  FUJIFILM_MATRIX,
  SEPIA_MATRIX,
  buildAdjustmentTable,
  glowPreviewSvg,
  grainPreviewStyle,
  saturationPreviewAmount,
  vignettePreviewStyle,
} from "@/utils/filterPreview";
import {
  highlightedViewRect,
  shotFramingForTemplate,
} from "@/utils/viewfinderCrop";
import { onCanonLiveViewFrames, paintCanonEvfImages } from "@/utils/liveViewFrames";
import TemplateLivePreview from "@/components/TemplateLivePreview.vue";
import TemplatePreview from "@/components/TemplatePreview.vue";
import { useGalleryEventsStore } from "@/stores/galleryEvents";
import FilterOverlayLayers from "@/components/FilterOverlayLayers.vue";
import LiveLutCanvas from "@/components/LiveLutCanvas.vue";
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
import { mediaUrlToBytes, revokeMediaUrl } from "@/utils/mediaBytes";
import { isPlayableMp4, remuxToGuestMp4 } from "@/utils/guestMp4";
import {
  openVideoStream as requestVideoStream,
  stopWebcamTracks,
  webcamErrorMessage,
} from "@/utils/openCamera";
import KioskDecor from "@/components/KioskDecor.vue";
import { screenOrientation } from "@/lib/boothConfig";
import { useKioskScreen } from "@/composables/useKioskScreen";
import { kioskDotVars } from "@/utils/kioskLayout";
import { isOperatorRoute } from "@/utils/operatorRoute";

const router = useRouter();
const store = usePhotoboothStore();
const polaroid = computed(
  () => useGalleryEventsStore().captureBoothMode === "polaroid",
);
const newspaper = computed(
  () => useGalleryEventsStore().captureBoothMode === "newspaper",
);
const cameraUi = useKioskScreen("camera");
const polaroidUi = useKioskScreen("polaroid");
const newspaperUi = useKioskScreen("newspaperCamera");
function shootUi() {
  if (polaroid.value) return polaroidUi;
  if (newspaper.value) return newspaperUi;
  return cameraUi;
}
const laidOut = computed(() => shootUi().laidOut.value);
const boxStyle = (itemId: string) => shootUi().boxStyle(itemId);
/** Placement and type for the countdown and message set in the Screen Editor. */
function shootTextStyle(itemId: "countdown" | "holdStill") {
  const { valign } = polaroidUi.textOf(itemId);
  return {
    ...polaroidUi.boxStyle(itemId),
    ...polaroidUi.textStyle(itemId),
    justifyContent:
      valign === "top"
        ? "flex-start"
        : valign === "bottom"
          ? "flex-end"
          : "center",
  };
}
const textOf = (itemId: string) => shootUi().textOf(itemId);
const textStyle = (itemId: string) => shootUi().textStyle(itemId);
const buttonLabel = (itemId: string, fallback: string) =>
  shootUi().buttonLabel(itemId, fallback);
const buttonLook = (itemId: string) => shootUi().buttonLook(itemId);
const buttonArt = (itemId: string) => shootUi().buttonArt(itemId);
const { cameraFrameStyle, cameraFrameColor, cameraFrameSvgUrl } =
  storeToRefs(store);
const effectiveFrameStyle = computed(() => {
  if (polaroid.value) return "none";
  return ["wooden", "blur", "color", "svg", "none"].includes(
    cameraFrameStyle.value,
  )
    ? cameraFrameStyle.value
    : "wooden";
});
const polaroidLogoSrc = computed(
  () => store.customLogoUrl || `${import.meta.env.BASE_URL}Logo.svg`,
);
const polaroidShotCount = computed(() => Math.max(1, totalPhotos.value || 0));
const polaroidDotVars = computed(() =>
  kioskDotVars(store.kioskLayoutOf("polaroid")?.dots),
);

// ── Live-preview crop bars ─────────────────────────────────────────
// The faded bars mark the cell shape. Zoom, across, and down then move
// the live picture inside that window — the same placement the strip
// and the print use — and follow whichever shot is about to be taken.
const shotFraming = computed(() =>
  shotFramingForTemplate(
    store.sessionTemplate ?? store.selectedTemplate,
    store.capturedPhotos.length,
  ),
);
const cropBarPercent = computed(() => shotFraming.value.cropBarPercent);
const cropBarVerticalPercent = computed(
  () => shotFraming.value.cropBarVerticalPercent,
);
const shotFrameStyle = computed(() => {
  const f = shotFraming.value;
  const cellW = Math.max(0.05, 1 - (2 * f.cropBarPercent) / 100);
  return {
    "--shot-x": `${f.offsetX * cellW}%`,
    "--shot-y": `${f.offsetY}%`,
    "--shot-zoom": String(f.zoom),
  };
});

const videoRef = ref<HTMLVideoElement | null>(null);
const videoBlurRef = ref<HTMLVideoElement | null>(null);
const canvasRef = ref<HTMLCanvasElement | null>(null);
const stream = ref<MediaStream | null>(null);

const isCountingDown = ref(false);
const isCapturing = ref(false);
const isReviewing = ref(false);
/** True from Start until the multi-shot chain ends — locks idle return. */
const sequenceActive = ref(false);
const highlightRecording = ref(false);
const countdownValue = ref(3);
/** Last-frame freeze after each shot — also encoded as the last 5s of the highlight. */
const freezeCountdown = ref(store.shootingPreviewCountdownSeconds);
/** Same still as the left strip — shown during the post-shot freeze. */
const reviewStillUrl = ref("");
const showFlash = ref(false);
const cameraReady = ref(false);
const showInactivityWarning = ref(false);
const inactivityCountdown = ref(10);
const WARNING_COUNTDOWN = 10;
const showBackWarning = ref(false);
const showCameraError = ref(false);
const cameraErrorMessage = ref<string>('');
// A failed capture (DEVICE_BUSY, AF_NG, timeout) is NOT a disconnect, but
// the modal used to call every failure "Camera Connection Error" — which is
// why a transient shutter error read as "the camera can't be tested at all".
const cameraErrorIsConnection = ref(true);
let inactivityTimer: ReturnType<typeof setTimeout> | null = null;
let countdownInterval: ReturnType<typeof setInterval> | null = null;

// Canon EDSDK state
const canonCameraAvailable = ref(false);
const canonCameraConnected = ref(false);
const canonCameraName = ref<string | null>(null);

// Live view
const liveViewActive = ref(false);
const liveViewFrame = ref<string | null>(null);
const cameraScreenRef = ref<HTMLElement | null>(null);

// Sample still used to stand in for a camera — commented out while test
// mode uses this computer's webcam instead.
// const TEST_SAMPLE_SRC = `${import.meta.env.BASE_URL}gallery/sample.png`;

// Computed
// Capture URLs in shot order. TemplateLivePreview derives the slot count
// from the template's real print grid, so this is just the photos taken
// so far — no padding to photoCount (which could disagree with
// rows x cols on a mis-configured template).
const capturedPhotoUrls = computed(() =>
  store.capturedPhotos.map((p) => p.dataUrl),
);

const currentPhotoNumber = computed(() => store.capturedPhotos.length + 1);
const totalPhotos = computed(() => store.requiredPhotos);
const freezeNextLabel = computed(() =>
  store.hasAllPhotos ? "Ending in.." : "Next shoot will start in",
);

/**
 * Polaroid shows the shot countdown and the wait between shots in the same
 * two places: a number (Countdown) and a line under it (Countdown message).
 */
const polaroidCount = computed(() => {
  let n = "";
  if (isReviewing.value) n = String(freezeCountdown.value);
  else if (isCountingDown.value && countdownValue.value > 0) {
    n = String(countdownValue.value);
  }
  if (!n) return "";
  const { content } = polaroidUi.textOf("countdown");
  return content.includes("{n}") ? content.split("{n}").join(n) : n;
});
const polaroidMessage = computed(() => {
  if (isReviewing.value) return freezeNextLabel.value;
  if (isCapturing.value) return polaroidUi.textOf("holdStill").content;
  if (isCountingDown.value && countdownValue.value > 0 && countdownValue.value <= 3) {
    return polaroidUi.textOf("holdStill").content;
  }
  return "";
});

const activeFilterOptions = computed(() => store.guestFilters);

/**
 * Per-filter colour "tone" class for the camera filter buttons, so each
 * active filter gets its exact v2 accent colour (Sepia = brown,
 * B&W = charcoal, Original = blue, Fujifilm = cream). Custom cube
 * filters fall back to the default brown tone. Keyed off effectType /
 * baseFilter first, then the name as a fallback so the built-in
 * presets always resolve even if their effectType is "cube".
 */
function filterToneClass(f: CameraFilter): string {
  const name = (f.name || "").toLowerCase();
  const type = f.effectType;
  if (type === "bw" || name.includes("b & w") || name.includes("b&w")) return "tone-bw";
  if (type === "fujifilm" || name.includes("fujifilm")) return "tone-fujifilm";
  if (type === "original" || name === "original") return "tone-original";
  if (type === "sepia" || f.baseFilter === "sepia" || name.includes("sepia")) return "tone-sepia";
  return "tone-sepia";
}

// Track selected filter by ID (unique per filter, even for multiple cube LUTs)
const selectedFilterId = ref<string>(
  preferredFilterId(
    store.guestFilters.filter((f) => {
      const mode = useGalleryEventsStore().captureBoothMode;
      const bwAllowed = mode === "newspaper" || mode === "receipt";
      return bwAllowed || (f.effectType !== "bw" && f.id !== "default-bw");
    }),
    useGalleryEventsStore().captureBoothMode,
  ),
);
const selectedFilter = computed<CameraFilter | undefined>(
  () => activeFilterOptions.value.find((f) => f.id === selectedFilterId.value)
       ?? activeFilterOptions.value[0],
);

/**
 * Live-preview colour, derived from the SAME definition the capture uses.
 *
 * This used to be a hand-tuned CSS chain that never applied the LUT at all,
 * so what the guest chose and what got printed were visibly different
 * colours — measured against the shipped sepia4.cube, a mean ΔRGB of 29 and
 * up to 54 on light skin. Now:
 *
 *   sepia / bw / fujifilm  are linear, so each is an EXACT feColorMatrix
 *   cube LUTs              become transfer curves sampled off the .cube
 *                          itself (ΔRGB ~4, i.e. below what an eye picks up)
 *
 * It stays an SVG filter rather than per-frame canvas work so the live view
 * costs nothing extra — the GPU composites it.
 */
const PREVIEW_FILTER_ID = "nostalgia-preview-filter";
const highlightLut = ref<ParsedLut | null>(null);

const matrixFor = (kind?: string) => {
  if (kind === "sepia") return SEPIA_MATRIX;
  if (kind === "bw") return BW_MATRIX;
  if (kind === "fujifilm") return FUJIFILM_MATRIX;
  return null;
};

const lutPreviewActive = computed(
  () => selectedFilter.value?.effectType === "cube" && !!highlightLut.value,
);

const previewMatrix = computed(() => {
  const f = selectedFilter.value;
  if (!f || f.effectType === "original") return null;
  if (f.effectType === "cube") {
    // Real 3D LUT is drawn by LiveLutCanvas — do not collapse to
    // luminance (that made Lightroom grades look like the raw camera).
    if (lutPreviewActive.value) return null;
    return matrixFor(f.baseFilter);
  }
  return matrixFor(f.effectType);
});

const selectedAdjustments = computed(() =>
  selectedFilter.value
    ? store.resolvedAdjustments(selectedFilter.value)
    : store.DEFAULT_ADJUSTMENTS,
);

const adjustmentTable = computed(() =>
  buildAdjustmentTable(selectedAdjustments.value),
);

const glowSvg = computed(() => glowPreviewSvg(selectedAdjustments.value.glow));
const saturationAmount = computed(() =>
  saturationPreviewAmount(selectedAdjustments.value.saturation),
);

/** True when the selected look needs the SVG filter at all. */
const hasPreviewFilter = computed(
  () =>
    !!previewMatrix.value ||
    !!adjustmentTable.value ||
    !!saturationAmount.value ||
    !!glowSvg.value,
);

/** LUT canvas only for cube looks. Matrix/glow use CSS on the live
 *  video/img — forcing LiveLutCanvas for every filter ran CPU
 *  getImageData every frame and froze the viewfinder (admin Test Shot
 *  stayed fine because it bakes once). */
const lookPreviewActive = computed(() => lutPreviewActive.value);

const livePreviewFilter = computed(() =>
  hasPreviewFilter.value ? `url(#${PREVIEW_FILTER_ID})` : "none",
);
/** Raw camera pixels stay unfiltered when the LUT canvas is drawing. */
const sourceCssFilter = computed(() =>
  lookPreviewActive.value ? "none" : livePreviewFilter.value,
);
/** Same colour, plus the blur the "blur" frame style needs behind the window. */
const livePreviewFilterBlurred = computed(() =>
  hasPreviewFilter.value
    ? `blur(18px) url(#${PREVIEW_FILTER_ID})`
    : "blur(18px)",
);

// Rebuild the LUT curves whenever the chosen filter changes. loadLut is
// already cached, so switching back and forth is cheap.
watch(
  selectedFilter,
  async (f) => {
    if (!f || f.effectType !== "cube") {
      highlightLut.value = null;
      return;
    }
    const cubeData = await store.ensureFilterCubeData(f);
    if (!cubeData) {
      highlightLut.value = null;
      return;
    }
    try {
      highlightLut.value = await loadLut(cubeData);
    } catch (e) {
      console.warn("[Camera] Could not load LUT for live preview:", e);
      highlightLut.value = null;
    }
  },
  { immediate: true },
);

/**
 * The colour wash, as a layer over the live feed.
 *
 * `mix-blend-mode` and the canvas `globalCompositeOperation` used at capture
 * are the same W3C blend formulas under the same names, so this preview is
 * what actually prints — no second approximation to drift out of sync.
 */
const overlayStyle = computed(() => {
  const o = selectedFilter.value?.overlay;
  if (!o || o.opacity <= 0) return null;
  return {
    backgroundColor: o.color,
    mixBlendMode: o.blendMode,
    opacity: String(o.opacity),
  } as Record<string, string>;
});

const selectedMediaLayers = computed(() => {
  const filter = selectedFilter.value;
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
        } as Record<string, string>,
      },
    ];
  });
});

const overlayLayersRef = ref<{
  mediaEl: HTMLImageElement | HTMLVideoElement | null;
  mediaElements: () => (HTMLImageElement | HTMLVideoElement)[];
} | null>(null);

function lookMediaLayers() {
  const filter = selectedFilter.value;
  if (!filter) return [];
  const layers = filterMediaOverlays(filter).filter(
    (layer) => layer.opacity > 0 && store.overlayMediaFor(filter.id, layer.id),
  );
  const els = overlayLayersRef.value?.mediaElements() ?? [];
  const out: { source: CanvasImageSource; blendMode: string; opacity: number }[] = [];
  layers.forEach((layer, i) => {
    const el = els[i];
    if (el instanceof HTMLVideoElement && el.readyState >= 2) {
      out.push({ source: el, blendMode: layer.blendMode, opacity: layer.opacity });
    } else if (
      el instanceof HTMLImageElement &&
      el.complete &&
      el.naturalWidth >= 2
    ) {
      out.push({ source: el, blendMode: layer.blendMode, opacity: layer.opacity });
    }
  });
  return out;
}

const grainOverlayStyle = computed(() =>
  grainPreviewStyle(selectedAdjustments.value.grain),
);

const vignetteOverlayStyle = computed(() =>
  vignettePreviewStyle(selectedAdjustments.value.vignette),
);

// Newspaper and receipt start on B&W. Other booth types start on
// Original, and B&W is not in their filter list.
watch(
  () => useGalleryEventsStore().captureBoothMode,
  (mode) => {
    selectedFilterId.value = preferredFilterId(activeFilterOptions.value, mode);
  },
);

watch(
  () => activeFilterOptions.value.map((f) => f.id).join("\0"),
  () => {
    const filters = activeFilterOptions.value;
    const mode = useGalleryEventsStore().captureBoothMode;
    const stillExists = filters.some((f) => f.id === selectedFilterId.value);
    if (!stillExists) {
      selectedFilterId.value = preferredFilterId(filters, mode);
    }
  },
);

// When frame style becomes blur, attach stream to the blur video (it may have just mounted)
watch(effectiveFrameStyle, async () => {
  if (!stream.value) return;
  await nextTick();
  if (videoRef.value) {
    videoRef.value.srcObject = stream.value;
    await videoRef.value.play();
  }
  if (videoBlurRef.value) {
    videoBlurRef.value.srcObject = stream.value;
    await videoBlurRef.value.play();
  }
});

// Live copy of the selected layout (cells / frame art). Fall back to
// the session snapshot so the left frame preview never disappears if
// the live lookup is briefly empty.
const liveTemplate = computed(
  () => store.sessionTemplate ?? store.selectedTemplate,
);

/** Newspaper booth: portrait sheet, template choices, and live shooting share this page. */
const paperTemplates = computed(() => store.boothTemplates);
const canSwitchPaper = computed(
  () =>
    newspaper.value &&
    !isCountingDown.value &&
    !isCapturing.value &&
    !isReviewing.value &&
    store.capturedPhotos.length === 0,
);

function pickPaperTemplate(template: Template) {
  if (!canSwitchPaper.value) return;
  if (template.id === liveTemplate.value?.id) return;
  store.selectTemplate(template);
}

function leaveShoot() {
  if (newspaper.value && !store.paymentEnabled) {
    router.push("/");
    return;
  }
  router.push("/templates");
}


// Check and initialize Canon EDSDK camera
async function initCanonCamera() {
  try {
    // Check if EDSDK is available
    if (!window.electronAPI?.canonCheckAvailable) {
      console.log('[Camera] Canon EDSDK API not available');
      return false;
    }
    
    const available = await window.electronAPI.canonCheckAvailable();
    if (!available.available) {
      console.log('[Camera] Canon EDSDK not available:', available.error);
      return false;
    }
    
    console.log('[Camera] Canon EDSDK available, checking for cameras...');
    canonCameraAvailable.value = true;
    
    // List available Canon cameras
    const result = await window.electronAPI.canonListCameras();
    if (!result.success || result.cameras.length === 0) {
      console.log('[Camera] No Canon cameras found');
      return false;
    }
    
    console.log(`[Camera] Found ${result.cameras.length} Canon camera(s):`);
    result.cameras.forEach((cam: any, index: number) => {
      console.log(`[Camera]   ${index}: ${cam.name} (${cam.portName})`);
    });
    
    // Connect to first camera
    const connectResult = await window.electronAPI.canonConnect(0);
    if (!connectResult.success) {
      const errorMsg = connectResult.error || '';
      console.error('[Camera] Failed to connect to Canon camera:', errorMsg);
      
      // Check for specific errors
      if (errorMsg.includes('COMM_PORT_IS_IN_USE') || errorMsg.includes('port') || errorMsg.includes('in use')) {
        console.error('[Camera] ⚠ Camera port is in use by another application!');
        console.error('[Camera] SOLUTION:');
        console.error('[Camera]   1. Close EOS Webcam Utility (if running)');
        console.error('[Camera]   2. Close EOS Utility (if running)');
        console.error('[Camera]   3. Close any other applications using the camera');
        console.error('[Camera]   4. Disconnect and reconnect the USB cable');
        console.error('[Camera]   5. Restart this application');
        throw new Error('Camera port is in use. Please close EOS Webcam Utility, EOS Utility, or any other applications using the camera, then restart this app.');
      }
      
      if (errorMsg.includes('INVALID_DEVICEPROP_VALUE') || errorMsg.includes('INVALID')) {
        console.warn('[Camera] ⚠ Camera property configuration issue (non-critical)');
        console.warn('[Camera] Camera connection may have succeeded despite property error');
        // Try to continue - the connection handler should handle this gracefully
        // Return false to let the caller handle it, but log that it might be recoverable
      }
      
      return false;
    }
    
    canonCameraConnected.value = true;
    canonCameraName.value = connectResult.cameraName;
    
    console.log(`[Camera] ✓ Connected to Canon camera: ${connectResult.cameraName}`);
    console.log('[Camera] Using Canon EDSDK for photo capture');
    
    // Mark camera as ready (no preview available with EDSDK)
    cameraReady.value = true;
    
    return true;
  } catch (error) {
    console.error('[Camera] Error initializing Canon camera:', error);
    return false;
  }
}

async function openVideoStream(): Promise<MediaStream> {
  const media = await requestVideoStream(stream.value);
  stream.value = null;
  return media;
}

async function initWebcam() {
  const media = await openVideoStream();
  stream.value = media;
  cameraReady.value = true;
  await nextTick();
  const bind = async (el: HTMLVideoElement | null) => {
    if (!el) return;
    el.srcObject = media;
    el.muted = true;
    try {
      await el.play();
    } catch (playErr) {
      console.warn("[Camera] video.play() failed:", playErr);
    }
  };
  await bind(videoRef.value);
  await bind(videoBlurRef.value);
  console.log("[Camera] Using this computer's camera");
}

// Initialize camera - EDSDK only
async function initCamera() {
  try {
    // Camera detection turned off in admin Settings → run in test mode
    // with this computer's webcam (sample.png placeholder is commented out).
    if (!store.cameraDetectionEnabled) {
      // console.log('[Camera] Camera detection OFF — running in test mode (sample.png)');
      // liveViewFrame.value = TEST_SAMPLE_SRC;
      // cameraReady.value = true;
      // const preload = new Image();
      // preload.src = TEST_SAMPLE_SRC;
      // return;
      await initWebcam();
      return;
    }

    console.log('[Camera] Initializing Canon EDSDK camera...');

    // Initialize Canon EDSDK camera
    const canonInitialized = await initCanonCamera();
    
    if (!canonInitialized) {
      console.warn(
        "[Camera] No Canon camera — falling back to this computer's webcam",
      );
      await initWebcam();
      return;
    }

    console.log('[Camera] ✓ Camera initialization complete');
    // Start live view for preview
    await startLiveView();
  } catch (err: any) {
    console.error("[Camera] Camera initialization error:", err);

    // Show error modal to user
    cameraErrorMessage.value =
      err instanceof Error ? err.message : webcamErrorMessage(err);
    cameraErrorIsConnection.value = true;
    showCameraError.value = true;

    throw err;
  }
}

async function startLiveView(): Promise<boolean> {
  if (!window.electronAPI?.canonStartLiveView) return false;
  try {
    const result = await window.electronAPI.canonStartLiveView();
    if (result.success) {
      liveViewActive.value = true;
      console.log('[Camera] Live view started');
      onCanonLiveViewFrames((dataUrl) => {
        // Always refresh the highlight recorder source. liveViewFrame is
        // only seeded once so Vue doesn't re-render every EVF JPEG.
        latestEvfUrl = dataUrl;
        if (!liveViewFrame.value) liveViewFrame.value = dataUrl;
        paintCanonEvfImages(dataUrl, cameraScreenRef.value);
      });
      return true;
    }
    // Latching this silently is why the preview goes black for the rest
    // of the session after one failed restart — liveViewActive stays
    // false, so capturePhoto() stops tearing live view down before the
    // shutter too.
    liveViewActive.value = false;
    console.error('[Camera] Live view FAILED to start:', result.error);
    return false;
  } catch (err) {
    console.warn('[Camera] Could not start live view:', err);
    return false;
  }
}

async function stopLiveView(opts?: { keepFrame?: boolean }) {
  if (!window.electronAPI?.canonStopLiveView) return;
  window.electronAPI.offLiveViewFrame?.();
  liveViewActive.value = false;
  // Webcam freeze is video.pause() — the last frame stays on screen.
  // Canon EVF is an <img :src="liveViewFrame">; clearing it here is
  // why the review after a Canon shot went blank ("Starting preview…")
  // while webcam still showed the pose.
  if (!opts?.keepFrame) {
    liveViewFrame.value = null;
  }
  try {
    await window.electronAPI.canonStopLiveView();
  } catch (_) {}
}

function retryCameraConnection() {
  showCameraError.value = false;
  cameraErrorMessage.value = '';
  stopWebcamTracks(stream.value);
  stream.value = null;
  initCamera().catch(err => {
    console.error('[Camera] Retry failed:', err instanceof Error ? err.message : err);
  });
}

function dismissCameraError() {
  showCameraError.value = false;
  router.push('/');
}

// Start capture — one tap drives the WHOLE session. After the filter is
// chosen and Start is pressed, each shot fires automatically (no need to
// tap Start again per photo) until the template's photo count is
// reached: first shot uses the admin-configured "first" countdown,
// every shot after that uses the (usually shorter) "subsequent"
// countdown, matching a real photobooth's pacing.
function startCapture() {
  if (
    isCountingDown.value ||
    isCapturing.value ||
    isReviewing.value ||
    sequenceActive.value ||
    !cameraReady.value ||
    store.hasAllPhotos
  )
    return;
  // Suspend the inactivity clock for the WHOLE multi-shot run.
  shootCancelled = false;
  sequenceActive.value = true;
  resetInactivityTimer();
  void runCountdownAndCapture();
}

/** Ends the shoot and lets the inactivity clock run again. */
function endSequence() {
  sequenceActive.value = false;
  resetInactivityTimer();
}

let countdownSleepTimer: ReturnType<typeof setTimeout> | null = null;
let countdownSleepResolve: (() => void) | null = null;
let reviewSleepResolve: (() => void) | null = null;
/** Esc abort — stops the auto-shoot chain without navigating away. */
let shootCancelled = false;
/** Guest tapped Retake during the review freeze. */
let retakeRequested = false;
/** Canon EVF was running for the latest shot (restart it before a retake). */
let lastShotHadLiveView = false;
/** True when EVF was torn down during countdown "2"/"1" and must come back after the shot. */
let restoreLiveViewAfterShot = false;
let isUnmounted = false;
let prepareShotPromise: Promise<void> | null = null;
let unsubscribeEscapeHotkey: (() => void) | null = null;

function beginCanonShotPrep(settleMs: number) {
  if (prepareShotPromise) return;
  if (!canonCameraConnected.value || !window.electronAPI?.canonPrepareShot) return;
  restoreLiveViewAfterShot = true;
  prepareShotPromise = (async () => {
    if (liveViewActive.value) await stopLiveView({ keepFrame: true });
    try {
      const result = await window.electronAPI.canonPrepareShot({ settleMs });
      if (!result?.success) {
        console.warn("[Camera] Flash prep failed:", result?.error);
      }
    } catch (err) {
      console.warn("[Camera] Flash prep error:", err);
    }
  })();
}

function abortCanonShotPrep() {
  prepareShotPromise = null;
  void window.electronAPI?.canonAbortShotPrep?.();
}

function sleepCountdown(ms: number): Promise<void> {
  return new Promise((resolve) => {
    countdownSleepResolve = resolve;
    countdownSleepTimer = setTimeout(() => {
      countdownSleepTimer = null;
      countdownSleepResolve = null;
      resolve();
    }, ms);
  });
}

function cancelCountdownSleep() {
  if (countdownSleepTimer) {
    clearTimeout(countdownSleepTimer);
    countdownSleepTimer = null;
  }
  if (countdownSleepResolve) {
    const resolve = countdownSleepResolve;
    countdownSleepResolve = null;
    resolve();
  }
}

let reviewSleepTimer: ReturnType<typeof setTimeout> | null = null;
/** Canon EVF was up for this shot — restart it after the freeze, not during. */
let restoreLiveViewAfterReview = false;
/** Latest EVF JPEG. Not a Vue ref — assigning every frame would re-render the kiosk. */
let latestEvfUrl = "";
let highlightLeadTimer: ReturnType<typeof setTimeout> | null = null;

function cancelHighlightLead() {
  if (highlightLeadTimer) {
    clearTimeout(highlightLeadTimer);
    highlightLeadTimer = null;
  }
}

function applyHighlightLook(ctx: CanvasRenderingContext2D) {
  // Same stack as the still: tone, LUT, overlay, media, grain, glow, lens.
  const f = selectedFilter.value;
  const adj = f ? store.resolvedAdjustments(f) : null;
  applyCaptureLook(ctx, {
    effectType: f?.effectType ?? "original",
    baseFilter: f?.baseFilter,
    lut: highlightLut.value,
    overlay:
      f?.overlay && f.overlay.opacity > 0
        ? {
            color: f.overlay.color,
            blendMode: f.overlay.blendMode,
            opacity: f.overlay.opacity,
          }
        : null,
    mediaLayers: lookMediaLayers(),
    adjustments: adj,
    lrSpatial: f?.lrSpatial,
  });
}

/** Live Canon EVF <img> already painted each IPC frame — highlight draws this. */
function liveCanonEvfImage(): HTMLImageElement | null {
  const root = cameraScreenRef.value;
  const el = root?.querySelector?.("img.js-canon-evf");
  if (el instanceof HTMLImageElement && el.naturalWidth >= 2) return el;
  return null;
}

/** Start streaming the live camera 10s before each shutter. */
function armHighlightRecording(countdownSeconds: number) {
  cancelHighlightLead();
  const delay = Math.max(0, countdownSeconds * 1000 - HIGHLIGHT_LEAD_MS);
  const tryStart = () => {
    highlightLeadTimer = null;
    if (isUnmounted) return;
    // Previous clip may still be finalizing (pad/remux). Retry — do not
    // silently give up or shot 2+ never records and the shutter path can
    // race stopHighlightCapture on the singleton.
    if (isHighlightRecording() || isHighlightFinalizing()) {
      if (!isUnmounted && isCountingDown.value) {
        highlightLeadTimer = setTimeout(tryStart, 200);
      }
      return;
    }
    void (async () => {
      let ok = false;
      try {
        ok = await startHighlightCapture({
          stream: stream.value,
          video: videoRef.value,
          // Canon: paint from the same EVF <img> the guest sees. Re-decoding
          // each JPEG via getStillUrl alone was freezing clips on frame 1.
          getStillImage: () => liveCanonEvfImage(),
          getStillUrl: () => latestEvfUrl || liveViewFrame.value,
          getMirror: () => store.mirrorMode,
          applyLook: applyHighlightLook,
          cropBarPercent: cropBarPercent.value,
          cropBarVerticalPercent: cropBarVerticalPercent.value,
        });
      } catch (e) {
        console.warn("[Highlight] Start failed:", e);
      }
      if (ok) {
        highlightRecording.value = true;
        return;
      }
      if (!isUnmounted && isCountingDown.value) {
        highlightLeadTimer = setTimeout(tryStart, 200);
      }
    })();
  };
  highlightLeadTimer = setTimeout(tryStart, delay);
}

function sleepReview(ms: number): Promise<void> {
  return new Promise((resolve) => {
    reviewSleepResolve = resolve;
    reviewSleepTimer = setTimeout(() => {
      reviewSleepTimer = null;
      reviewSleepResolve = null;
      resolve();
    }, ms);
  });
}

function cancelReviewSleep() {
  if (reviewSleepTimer) {
    clearTimeout(reviewSleepTimer);
    reviewSleepTimer = null;
  }
  if (reviewSleepResolve) {
    const resolve = reviewSleepResolve;
    reviewSleepResolve = null;
    resolve();
  }
}

function isShootInProgress() {
  return (
    sequenceActive.value ||
    isCountingDown.value ||
    isCapturing.value ||
    isReviewing.value
  );
}

/** Abort an in-progress shoot (countdown / shutter / review). */
function cancelShoot() {
  if (!isShootInProgress()) return;
  console.log("[Camera] Shoot cancelled — aborting sequence");
  shootCancelled = true;
  retakeRequested = false;
  abortCanonShotPrep();
  cancelCountdownSleep();
  cancelReviewSleep();
  cancelHighlightLead();
  if (!isHighlightFinalizing()) abortHighlightCapture();
  highlightRecording.value = false;
  showFlash.value = false;
  isCountingDown.value = false;
  isCapturing.value = false;
  isReviewing.value = false;
  reviewStillUrl.value = "";
  countdownValue.value = 0;
  freezeCountdown.value = store.shootingPreviewCountdownSeconds;
  // Clear any shots already taken this run so the strip / counter
  // go back to zero.
  store.resetSession();
  endSequence();
  resetInactivityTimer();
  void unfreezeLivePreview();
}

/**
 * Exit is Esc-only (physical or Windows OSK). There is no Back button
 * on the live shooting screen. During the sequence, Esc aborts and
 * returns to templates.
 */
function escapeBackFromShoot() {
  if (showBackWarning.value) {
    cancelGoBack();
    return;
  }
  if (showInactivityWarning.value) {
    cancelInactivityWarning();
    return;
  }
  if (showCameraError.value) return;

  if (isShootInProgress()) {
    cancelShoot();
    usePaymentStore().clearSessionAccess();
    leaveShoot();
    return;
  }
  // Idle on camera (before Start): Esc also leaves, same as Back.
  goBack();
}

function isEscapeKeyEvent(e: KeyboardEvent) {
  return (
    e.key === "Escape" ||
    e.code === "Escape" ||
    e.keyCode === 27 ||
    e.which === 27
  );
}

function onShootHotkey(e: KeyboardEvent) {
  if (!isEscapeKeyEvent(e)) return;
  // Payment/OSK may focus a field — Esc must still exit the shoot.
  e.preventDefault();
  e.stopPropagation();
  escapeBackFromShoot();
}

function freezeLivePreview() {
  videoRef.value?.pause();
  videoBlurRef.value?.pause();
  freezeHighlightCapture();
}

async function unfreezeLivePreview() {
  if (restoreLiveViewAfterReview) {
    // Keep the flag until start succeeds — a failed EVF restart used to
    // clear it and leave Canon frozen for the rest of the session.
    for (let attempt = 0; attempt < 3; attempt++) {
      if (isUnmounted) return;
      const ok = await startLiveView();
      if (ok || liveViewActive.value) {
        restoreLiveViewAfterReview = false;
        return;
      }
      console.warn(
        `[Camera] Live view restart failed (attempt ${attempt + 1}/3)`,
      );
      await new Promise<void>((r) => setTimeout(r, 400));
    }
    return;
  }
  try {
    await videoRef.value?.play();
  } catch {
    /* play() rejects if the element was torn down */
  }
  try {
    await videoBlurRef.value?.play();
  } catch {
    /* same */
  }
}

async function ensureGuestMp4Clip(clipUrl: string): Promise<string> {
  const parsed = await mediaUrlToBytes(clipUrl);
  if (parsed && isPlayableMp4(parsed.bytes)) return clipUrl;
  const remuxed = await remuxToGuestMp4(clipUrl);
  if (remuxed && remuxed !== clipUrl) {
    revokeMediaUrl(clipUrl);
    console.log("[Highlight] Remuxed clip to guest MP4");
    return remuxed;
  }
  return clipUrl;
}

async function finishHighlightClip(
  shotNumber: number,
  opts?: { awaitRemux?: boolean },
) {
  const shotIndex = Math.max(0, shotNumber - 1);
  // Gate on THIS shot's arm flag — not isHighlightRecording()/finalizing,
  // which can still be true for the previous fire-and-forget clip.
  if (!highlightRecording.value) {
    // Keep slot alignment even when recording never started.
    store.addHighlightClip("", shotIndex);
    return;
  }
  highlightRecording.value = false;
  try {
    const clip = await stopHighlightCapture();
    if (!clip) {
      console.warn("[Highlight] Stop returned no clip");
      store.addHighlightClip("", shotIndex);
      return;
    }
    // Park the raw clip immediately so slot alignment is correct.
    store.addHighlightClip(clip, shotIndex);

    const finalize = async () => {
      // Yield so the next Canon countdown / EVF restart can paint first.
      await new Promise<void>((r) => setTimeout(r, 0));
      const guest = await ensureGuestMp4Clip(clip);
      if (guest !== clip) store.addHighlightClip(guest, shotIndex);
      await saveHighlightLocally(guest, shotNumber);
    };

    if (opts?.awaitRemux) {
      await finalize();
    } else {
      void finalize();
    }
  } catch (e) {
    console.warn("[Highlight] Stop failed:", e);
    store.addHighlightClip("", shotIndex);
    if (!isHighlightFinalizing()) abortHighlightCapture();
  }
}

async function saveHighlightLocally(clipUrl: string, shot: number) {
  const api = window.electronAPI;
  if (!api?.saveHighlightVideo) {
    console.warn("[Highlight] saveHighlightVideo is not available — restart Electron");
    return;
  }
  const parsed = await mediaUrlToBytes(clipUrl);
  if (!parsed) {
    console.warn("[Highlight] Could not read clip bytes (blob URL?)");
    return;
  }
  const now = new Date();
  const stamp = `${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}-${String(now.getFullYear()).slice(-2)}`;
  const time = `${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}${String(now.getSeconds()).padStart(2, "0")}`;
  const filename = `${stamp}/highlight-${shot}-${time}.${parsed.ext}`;
  try {
    const r = await api.saveHighlightVideo({
      bytes: parsed.bytes,
      filename,
    });
    if (r.success) console.log("[Highlight] Saved locally:", r.path);
    else console.warn("[Highlight] Local save failed:", r.error);
  } catch (e) {
    console.warn("[Highlight] Local save error:", e);
  }
}

/** Hold the last shutter frame on screen, then continue. */
async function showShotReview() {
  const last = store.capturedPhotos[store.capturedPhotos.length - 1];
  // Full 3:2 frame (filter-baked), same framing as live view — not the
  // print-cropped strip still, which looks zoomed-in when cover-fit here.
  reviewStillUrl.value = last?.fullDataUrl || last?.dataUrl || "";
  isReviewing.value = true;
  const seconds =
    newspaper.value && store.retakesLeft > 0
      ? store.retakeCountdownSeconds
      : store.shootingPreviewCountdownSeconds;
  for (let n = seconds; n >= 1; n--) {
    if (isUnmounted || shootCancelled) return;
    if (retakeRequested) break;
    freezeCountdown.value = n;
    await sleepReview(1000);
  }
  freezeCountdown.value = store.shootingPreviewCountdownSeconds;
  isReviewing.value = false;
  reviewStillUrl.value = "";
}

/** Ends the review early and shoots the same slot again. */
function requestRetake() {
  if (!newspaper.value || !isReviewing.value || retakeRequested || store.retakesLeft <= 0) return;
  retakeRequested = true;
  resetInactivityTimer();
  cancelReviewSleep();
}

async function runCountdownAndCapture() {
  if (isUnmounted || shootCancelled) return;
  if (store.hasAllPhotos) {
    endSequence();
    router.push(polaroid.value ? "/polaroid-choose" : "/printing");
    return;
  }

  // Same posing window for every take (default 15s). The freeze after
  // a capture is extra and must not shorten this.
  const seconds = store.shootingFirstCountdownSeconds;

  countdownValue.value = seconds;
  isCountingDown.value = true;
  armHighlightRecording(seconds);

  for (let n = seconds; n >= 1; n--) {
    if (isUnmounted || shootCancelled) return;
    countdownValue.value = n;
    // Arm flash on the last second only so live view does not freeze for
    // ~2s while guests still pose.
    if (n === 1 && canonCameraConnected.value) {
      beginCanonShotPrep(500);
    }
    await sleepCountdown(1000);
  }

  if (isUnmounted || shootCancelled) return;
  // Drop the countdown overlay BEFORE shutter work — otherwise a big
  // "0" sits on screen for the whole Canon capture (~few seconds) and
  // feels like the preview is stuck.
  isCountingDown.value = false;
  countdownValue.value = 0;
  // Only freeze THIS shot's clip — never the previous shot's finalize.
  if (highlightRecording.value) {
    await waitForHighlightLead();
    freezeLivePreview();
  }
  if (isUnmounted || shootCancelled) return;
  isCapturing.value = true;
  const shotNumber = store.capturedPhotos.length + 1;
  const success = await capturePhoto();
  isCapturing.value = false;
  prepareShotPromise = null;

  if (shootCancelled || isUnmounted) {
    if (!isUnmounted) await unfreezeLivePreview();
    return;
  }

  if (success) {
    // Pad/finalize the clip in parallel with the still review so the
    // next posing countdown can start on time — except the LAST shot,
    // which must fully await finalize before leaving CameraView.
    // Otherwise unmount aborts the in-flight clip and the strip video
    // freezes on a still for that pose.
    const isLastShot = store.hasAllPhotos;
    // Mid-session: stop() returns quickly; remux runs in background so
    // the next Canon pose/EVF isn't frozen. Last shot awaits remux.
    const clipDone = finishHighlightClip(shotNumber, {
      awaitRemux: isLastShot,
    });
    await showShotReview();
    if (shootCancelled || isUnmounted) {
      void clipDone;
      if (!isUnmounted) await unfreezeLivePreview();
      return;
    }
    if (retakeRequested) {
      retakeRequested = false;
      await clipDone;
      store.retakeLastPhoto();
      if (lastShotHadLiveView) restoreLiveViewAfterReview = true;
      if (!isUnmounted) await unfreezeLivePreview();
      if (isUnmounted || shootCancelled) return;
      await runCountdownAndCapture();
      return;
    }
    if (isLastShot) {
      await clipDone;
    } else {
      await Promise.race([clipDone, sleepReview(50)]);
      void clipDone;
    }
    if (!isUnmounted) await unfreezeLivePreview();
  } else {
    cancelHighlightLead();
    if (!isHighlightFinalizing()) abortHighlightCapture();
    highlightRecording.value = false;
    if (!isUnmounted) await unfreezeLivePreview();
  }

  if (isUnmounted || shootCancelled) return;
  if (success && !store.hasAllPhotos) {
    // Live feed is already unfrozen. Next posing countdown is a full
    // 15s (or whatever admin set) — the freeze is not subtracted.
    await runCountdownAndCapture();
  } else {
    endSequence();
    if (success && store.hasAllPhotos) {
      router.push(polaroid.value ? "/polaroid-choose" : "/printing");
    }
  }
}

// Capture photo - Canon EDSDK only. Resolves true on success, false on
// failure (after showing the retry modal) so the auto-shoot chain
// above knows whether to continue to the next shot.
async function capturePhoto(): Promise<boolean> {
  const restoreLiveView = liveViewActive.value || restoreLiveViewAfterShot;
  restoreLiveViewAfterShot = false;
  console.log(
    `[Camera] capture ${store.capturedPhotos.length + 1}/${store.requiredPhotos} — ` +
      `liveViewActive=${liveViewActive.value}, restoreLiveView=${restoreLiveView}, canonConnected=${canonCameraConnected.value}`,
  );
  if (liveViewActive.value) await stopLiveView({ keepFrame: true });

  try {
    await capturePhotoInner(restoreLiveView);
    return true;
  } catch (error) {
    console.error('[Camera] Capture failed, restoring live view:', error);
    restoreLiveViewAfterReview = false;
    if (restoreLiveView) void startLiveView();
    else void unfreezeLivePreview();
    cameraErrorMessage.value =
      error instanceof Error ? error.message : 'Failed to capture photo. Please try again.';
    cameraErrorIsConnection.value = false;
    showCameraError.value = true;
    return false;
  }
}

async function capturePhotoInner(hadLiveView: boolean) {
  // Flash effect
  showFlash.value = true;
  setTimeout(() => {
    showFlash.value = false;
  }, 150);

  let sourceSrc: string | null = null;
  let sourceVideo: HTMLVideoElement | null = null;

  if (canonCameraConnected.value && window.electronAPI?.canonTakePhoto) {
    try {
      console.log("[Camera] Taking photo with Canon EDSDK...");
      const result = await window.electronAPI.canonTakePhoto();

      if (!result.success || !result.imageData) {
        console.error("[Camera] Canon photo capture failed:", result.error);
        throw new Error(result.error || "Failed to capture photo from Canon camera");
      }

      sourceSrc = result.imageData;
      console.log(
        `[Camera] ✓ Photo captured from Canon camera: ${result.fileName}, imageData length=${result.imageData.length}, prefix="${result.imageData.slice(0, 40)}"`,
      );
    } catch (error) {
      console.error("[Camera] Error capturing with Canon camera:", error);
      throw error;
    }
  } else {
    sourceVideo = videoRef.value;
    if (!sourceVideo || sourceVideo.readyState < 2) {
      throw new Error("Camera is not ready. Allow camera access and try again.");
    }
    console.log(
      `[Camera] Capturing webcam frame ${sourceVideo.videoWidth}x${sourceVideo.videoHeight}`,
    );
    // Freeze the viewfinder on this last live frame (the guest preview).
    // Highlight recording stays on this frame for the 5s tail.
    sourceVideo.pause();
    videoBlurRef.value?.pause();
    freezeHighlightCapture();
  }

  try {
        // Always process through canvas: resize to print-safe size + apply mirror/filter
        let source: CanvasImageSource;
        let srcW: number;
        let srcH: number;

        if (sourceVideo) {
          source = sourceVideo;
          srcW = sourceVideo.videoWidth;
          srcH = sourceVideo.videoHeight;
        } else {
          if (!sourceSrc) {
            throw new Error("No capture source");
          }
          const img = new Image();
          await new Promise<void>((resolve, reject) => {
            img.onload = () => {
              console.log(`[Camera] Image loaded: ${img.width}x${img.height}`);
              resolve();
            };
            img.onerror = (err) => {
              console.error(`[Camera] Image failed to load:`, err);
              reject(err);
            };
            img.src = sourceSrc;
          });
          source = img;
          srcW = img.width;
          srcH = img.height;
        }

        if (!canvasRef.value) {
          throw new Error("Capture canvas is missing");
        }
        const canvas = canvasRef.value;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) {
          throw new Error("Could not create a 2D capture context");
        }

        // Resize to max 3600px wide — gives 3600×2400 at the camera's
        // native 3:2 aspect (Canon outputs 6000×4000, so this is a 0.6×
        // downsample). Doubles the print-time pixel headroom over the
        // old 1800-wide cap so Cloudinary copies and any future larger
        // print sizes (5×7, 6×8) keep their detail. Memory cost: each
        // capture is ~35 MB as a raw RGBA bitmap, but after JPEG
        // encoding at q=0.92 it's only a few MB on disk/upload.
        const MAX_W = 3600;
        const scale = Math.min(1, MAX_W / srcW);
        canvas.width = Math.round(srcW * scale);
        canvas.height = Math.round(srcH * scale);

        if (store.mirrorMode) {
          ctx.translate(canvas.width, 0);
          ctx.scale(-1, 1);
        }
        ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
        ctx.setTransform(1, 0, 0, 1, 0, 0);

        if (canvas.width === 0 || canvas.height === 0) {
          throw new Error(`Canvas is ${canvas.width}x${canvas.height} — image did not load correctly (source was ${srcW}x${srcH})`);
        }

        // Unfiltered full frame for the local session folder only.
        const originalImageData = canvas.toDataURL("image/jpeg", 0.92);

        // Bake the selected look (tone / .cube / XMP LUT, overlay, sliders)
        // onto the still — same stack as the live preview and highlight clips.
        const filter = selectedFilter.value;
        let lut = highlightLut.value;
        if (filter?.effectType === "cube" && !lut) {
          const cubeData = await store.ensureFilterCubeData(filter);
          if (cubeData) {
            try {
              lut = await loadLut(cubeData);
              highlightLut.value = lut;
            } catch (e) {
              console.warn("[Camera] LUT load failed at capture:", e);
            }
          }
        }
        if (filter?.effectType === "cube" && !lut) {
          console.warn(
            `[Camera] Cube filter "${filter.name}" has no LUT data — capture will be unfiltered`,
          );
        }

        const adj = filter ? store.resolvedAdjustments(filter) : null;
        if (adj) {
          console.log("[Camera] Baking filter sliders", adj);
        }

        await new Promise<void>((r) =>
          requestAnimationFrame(() => requestAnimationFrame(() => r())),
        );

        applyCaptureLook(ctx, {
          effectType: filter?.effectType ?? "original",
          baseFilter: filter?.baseFilter,
          lut,
          overlay:
            filter?.overlay && filter.overlay.opacity > 0
              ? {
                  color: filter.overlay.color,
                  blendMode: filter.overlay.blendMode,
                  opacity: filter.overlay.opacity,
                }
              : null,
          media: null,
          mediaLayers: lookMediaLayers(),
          adjustments: adj,
          lrSpatial: filter?.lrSpatial,
        });

        // Full uncropped frame (filters already baked) for local/cloud
        // gallery downloads. Print / left strip still use the lit center.
        const fullImageData = canvas.toDataURL("image/jpeg", 0.92);
        const fullW = canvas.width;
        const fullH = canvas.height;
        cropCanvasToHighlightedView(
          canvas,
          ctx,
          cropBarPercent.value,
          cropBarVerticalPercent.value,
        );
        const croppedImageData =
          canvas.width === fullW && canvas.height === fullH
            ? fullImageData
            : canvas.toDataURL("image/jpeg", 0.92);
        console.log(
          `[Camera] Image processed: cropped ${Math.round(croppedImageData.length / 1024)}KB (${canvas.width}x${canvas.height}), full ${Math.round(fullImageData.length / 1024)}KB (${fullW}x${fullH})`,
        );
        store.addPhoto(croppedImageData, fullImageData, originalImageData);
        lastShotHadLiveView = hadLiveView;

        // Do not restart Canon EVF here — that would un-freeze the
        // viewfinder. Restore after the 5s pause in showShotReview.
        if (hadLiveView && !store.hasAllPhotos) {
          restoreLiveViewAfterReview = true;
        }
  } catch (error) {
    console.error("[Camera] Error processing capture:", error);
    throw error;
  }
}

/**
 * Crop the processed capture to the same window the live-view bars
 * highlight. The viewfinder is a 3:2 box with object-fit:cover, then
 * left/right bars of `cropBarPct`% each. Result aspect matches the
 * template cell so the left strip shows that framed shot, not the
 * full wide feed.
 */
function cropCanvasToHighlightedView(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  cropBarPct: number,
  cropBarVerticalPct = 0,
) {
  const srcW = canvas.width;
  const srcH = canvas.height;
  if (srcW < 2 || srcH < 2) return;

  const r = highlightedViewRect(srcW, srcH, cropBarPct, cropBarVerticalPct);
  if (r.sw >= srcW && r.sh >= srcH) return;

  const cropped = ctx.getImageData(r.sx, r.sy, r.sw, r.sh);
  canvas.width = r.sw;
  canvas.height = r.sh;
  ctx.putImageData(cropped, 0, 0);
  console.log(
    `[Camera] Cropped to highlighted view ${r.sw}x${r.sh} (bars ${cropBarPct.toFixed(1)}% / side)`,
  );
}

function setFilter(filter: CameraFilter) {
  resetInactivityTimer();
  selectedFilterId.value = filter.id;
}

// Toggle mirror mode
function toggleMirror() {
  resetInactivityTimer();
  store.setMirror(!store.mirrorMode);
}

function stopCameraStream() {
  stopLiveView();
  if (stream.value) {
    stream.value.getTracks().forEach((track) => track.stop());
    stream.value = null;
  }
  // Disconnect Canon camera if connected
  if (canonCameraConnected.value && window.electronAPI?.canonDisconnect) {
    window.electronAPI.canonDisconnect().catch((err) => {
      console.error('[Camera] Error disconnecting Canon camera:', err);
    });
  }
}

// The 100ms hand-off between the warning appearing and its countdown
// starting was untracked, so it could fire after teardown.
let warningStartTimer: ReturnType<typeof setTimeout> | null = null;

function clearInactivityTimers() {
  if (inactivityTimer) {
    clearTimeout(inactivityTimer);
    inactivityTimer = null;
  }
  if (warningStartTimer) {
    clearTimeout(warningStartTimer);
    warningStartTimer = null;
  }
  if (countdownInterval) {
    clearInterval(countdownInterval);
    countdownInterval = null;
  }
}

function resetInactivityTimer() {
  clearInactivityTimers();

  showInactivityWarning.value = false;
  inactivityCountdown.value = WARNING_COUNTDOWN;

  // The shooting screen must never auto-return. Guests (and operators
  // lining up a shot) stand in front of the live view without touching
  // anything — the 60s idle clock kept sending them home mid-compose.
  // Sequence / countdown / shutter guards were not enough: the timer
  // still fired before Start, after a failed frame, and during review.
}

function returnToHome() {
  if (isUnmounted || isOperatorRoute(router.currentRoute.value.name)) return;
  if (
    sequenceActive.value ||
    isCountingDown.value ||
    isCapturing.value ||
    isReviewing.value
  ) {
    console.warn("[Camera] Ignored auto-return — shoot is in progress");
    return;
  }
  resetInactivityTimer();
  stopCameraStream();

  // Clear captured photos + payment grant so the next guest must pay.
  store.resetSession();
  usePaymentStore().clearSessionAccess();

  // Return to home
  router.push("/");
}

function cancelInactivityWarning() {
  resetInactivityTimer();
}

// Esc leaves the shooting screen. There is no Back button here.
function goBack() {
  if (isShootInProgress()) return;
  resetInactivityTimer();

  if (store.capturedPhotos.length > 0) {
    showBackWarning.value = true;
  } else {
    usePaymentStore().clearSessionAccess();
    leaveShoot();
  }
}

function confirmGoBack() {
  // Clear all timers before navigating
  resetInactivityTimer();

  // Clear captured photos + payment grant before going back
  store.resetSession();
  usePaymentStore().clearSessionAccess();
  showBackWarning.value = false;
  leaveShoot();
}

function cancelGoBack() {
  showBackWarning.value = false;
}

// Watch for all photos captured
watch(
  () => store.hasAllPhotos,
  (allCaptured) => {
    if (allCaptured) {
      // Disconnect camera after all photos are captured
      if (canonCameraConnected.value && window.electronAPI?.canonDisconnect) {
        window.electronAPI.canonDisconnect();
      }
    }
  },
);

onMounted(() => {
  if (!store.selectedTemplate) {
    router.push("/templates");
    return;
  }
  // Payment mode ON: refuse the shoot unless BillAcceptorView just
  // consumed a paid sale (or free mode granted access). Blocks hash
  // jumps / stray nav to /camera.
  const paymentStore = usePaymentStore();
  if (store.paymentEnabled && !paymentStore.paidForSession) {
    router.replace("/bill-acceptor");
    return;
  }
  // Esc (physical + OSK via main IPC). keypress covers soft keyboards
  // that emit Escape as char/keypress instead of keydown.
  window.addEventListener("keydown", onShootHotkey, true);
  window.addEventListener("keypress", onShootHotkey, true);
  unsubscribeEscapeHotkey =
    window.electronAPI?.onEscapeHotkey?.(() => {
      escapeBackFromShoot();
    }) ?? null;
  initCamera();
  resetInactivityTimer();
});

onUnmounted(() => {
  // Stop the capture chain dead: without this, a mid-countdown unmount
  // leaves an interval that keeps firing and re-arming the sequence on a
  // component that no longer exists.
  window.removeEventListener("keydown", onShootHotkey, true);
  window.removeEventListener("keypress", onShootHotkey, true);
  unsubscribeEscapeHotkey?.();
  unsubscribeEscapeHotkey = null;
  isUnmounted = true;
  shootCancelled = true;
  sequenceActive.value = false;
  abortCanonShotPrep();
  cancelCountdownSleep();
  cancelReviewSleep();
  cancelHighlightLead();
  // Keep last-shot finalize alive across navigation to Printing.
  if (!isHighlightFinalizing()) {
    abortHighlightCapture();
  }
  highlightRecording.value = false;
  clearInactivityTimers();
  stopLiveView();
  window.electronAPI?.offLiveViewFrame?.();
  stopCameraStream();

  // Disconnect Canon camera if connected
  if (canonCameraConnected.value && window.electronAPI?.canonDisconnect) {
    window.electronAPI.canonDisconnect().then(() => {
      console.log('[Camera] Canon camera disconnected');
    }).catch((err) => {
      console.error('[Camera] Error disconnecting Canon camera:', err);
    });
  }

  // Reset state
  showInactivityWarning.value = false;
  showBackWarning.value = false;
  inactivityCountdown.value = WARNING_COUNTDOWN;
});
</script>

<template>
  <div
    ref="cameraScreenRef"
    class="camera-screen"
    :class="{
      'kiosk-laid-out': laidOut,
      'camera-screen--paper': newspaper,
      'camera-screen--polaroid': polaroid,
    }"
  >
    <KioskDecor v-if="polaroid" screen-id="polaroid" />
    <img
      v-if="polaroid"
      class="polaroid-shoot-logo"
      :class="{ 'polaroid-shoot-logo--mark': !store.customLogoUrl }"
      :src="polaroidLogoSrc"
      alt="Nostalgia"
      :style="laidOut ? boxStyle('logo') : undefined"
    />
    <!-- The live preview's colour, built from the same definition the
         capture uses (see filterPreview.ts). Zero-sized and hidden: it only
         carries the filter definition the feed elements reference.
         color-interpolation-filters="sRGB" is essential — the SVG default is
         linearRGB, which would shift every value. -->
    <svg
      class="preview-filter-defs"
      aria-hidden="true"
      focusable="false"
      width="0"
      height="0"
    >
      <filter
        :id="PREVIEW_FILTER_ID"
        x="-30%"
        y="-30%"
        width="160%"
        height="160%"
        color-interpolation-filters="sRGB"
      >
        <feColorMatrix
          v-if="previewMatrix"
          type="matrix"
          :values="previewMatrix"
        />
        <feComponentTransfer v-if="adjustmentTable">
          <feFuncR type="table" :tableValues="adjustmentTable" />
          <feFuncG type="table" :tableValues="adjustmentTable" />
          <feFuncB type="table" :tableValues="adjustmentTable" />
        </feComponentTransfer>
        <feColorMatrix
          v-if="saturationAmount"
          type="saturate"
          :values="saturationAmount"
        />
        <feOffset v-if="glowSvg" dx="0" dy="0" result="preGlow" />
        <feColorMatrix
          v-if="glowSvg"
          in="preGlow"
          type="matrix"
          :values="glowSvg.extract"
          result="glowHi"
        />
        <feGaussianBlur
          v-if="glowSvg"
          in="glowHi"
          :stdDeviation="glowSvg.blur"
          result="glowBlur"
        />
        <feComponentTransfer v-if="glowSvg" in="glowBlur" result="glowAmt">
          <feFuncR type="linear" :slope="glowSvg.slopeR" intercept="0" />
          <feFuncG type="linear" :slope="glowSvg.slopeG" intercept="0" />
          <feFuncB type="linear" :slope="glowSvg.slopeB" intercept="0" />
        </feComponentTransfer>
        <feBlend v-if="glowSvg" in="preGlow" in2="glowAmt" mode="screen" />
      </filter>
    </svg>

    <div
      v-if="newspaper && !laidOut && paperTemplates.length > 1 && canSwitchPaper"
      class="paper-picker"
      role="listbox"
      aria-label="Newspaper templates"
    >
      <button
        v-for="template in paperTemplates"
        :key="template.id"
        type="button"
        class="paper-thumb"
        :class="{ 'is-on': template.id === liveTemplate?.id }"
        :aria-selected="template.id === liveTemplate?.id"
        @click="pickPaperTemplate(template)"
      >
        <TemplatePreview
          :template="template"
          size="mini"
          :active="template.id === liveTemplate?.id"
        />
        <span class="paper-thumb__name">{{ template.name }}</span>
      </button>
    </div>

    <!-- Left: live preview of the ACTUAL selected template — real paper
         aspect, real cell grid and frame artwork, filling in as each
         shot lands (same geometry the print composite uses). -->
    <div
      v-if="!polaroid"
      class="strip-preview"
      :style="laidOut ? boxStyle('strip') : undefined"
    >
      <div class="strip-preview-tilt">
        <div class="strip-preview-cq">
          <TemplateLivePreview
            v-if="liveTemplate"
            :template="liveTemplate"
            :photos="capturedPhotoUrls"
            :active-index="store.capturedPhotos.length"
            :live-stream="newspaper ? stream : null"
            :live-canon="newspaper && !stream && canonCameraConnected"
          />
        </div>
      </div>
      <div
        v-if="newspaper && ((isCountingDown && countdownValue > 0) || isCapturing)"
        class="paper-countdown"
      >
        <div class="paper-strike-pose">STRIKE A POSE!</div>
        <div v-if="isCountingDown && countdownValue > 0" class="countdown-number">
          {{ countdownValue }}
        </div>
      </div>
      <div v-if="newspaper && showFlash" class="flash-overlay"></div>
      <div v-if="newspaper && isReviewing" class="paper-review">
        <p class="paper-review__msg">
          {{
            store.retakesLeft > 0
              ? "Not happy with this shot? Tap below to retake!"
              : "Looking good! Getting ready for the next shot…"
          }}
        </p>
        <button
          v-if="newspaper && store.retakesLeft > 0"
          type="button"
          class="retake-btn"
          @click="requestRetake"
        >
          Retake this shot ({{ store.retakesLeft }}/{{ store.retakesPerSession }} left)
        </button>
      </div>
    </div>

    <!-- Center: Camera Feed -->
    <div class="camera-container">
      <div
        class="camera-stage"
        :style="laidOut ? boxStyle('viewfinder') : undefined"
      >
        <div
          class="camera-frame"
          :class="{
            'camera-frame--wooden': effectiveFrameStyle === 'wooden',
            'camera-frame--blur': effectiveFrameStyle === 'blur',
            'camera-frame--color': effectiveFrameStyle === 'color',
            'camera-frame--svg': effectiveFrameStyle === 'svg',
            'camera-frame--none': effectiveFrameStyle === 'none',
          }"
          :style="[
            shotFrameStyle,
            effectiveFrameStyle === 'color'
              ? { '--camera-frame-color': cameraFrameColor }
              : effectiveFrameStyle === 'svg' && cameraFrameSvgUrl
                ? { '--camera-frame-bg-image': `url(${cameraFrameSvgUrl})` }
                : {},
          ]"
        >
        <!-- Blur style: full-size blurred layer (Canon live view).
             Tone/LUT lives on the feed pixels only so the PNG/MOV overlay
             can sit ON TOP of the filter, matching capture. -->
        <div
          v-if="effectiveFrameStyle === 'blur'"
          class="camera-feed camera-feed-blur"
        >
          <video
            v-if="stream"
            ref="videoBlurRef"
            class="liveview-img js-canon-evf"
            :class="{
              mirror: store.mirrorMode,
              'liveview-source-hidden': lookPreviewActive,
            }"
            :srcObject="stream"
            :style="{ filter: sourceCssFilter }"
            autoplay
            muted
            playsinline
          />
          <img
            v-else-if="liveViewFrame"
            :src="liveViewFrame"
            class="liveview-img js-canon-evf"
            :class="{
              mirror: store.mirrorMode,
              'liveview-source-hidden': lookPreviewActive,
            }"
            :style="{ filter: sourceCssFilter }"
          />
          <LiveLutCanvas
            v-if="lookPreviewActive"
            :key="'lut-blur-' + (highlightLut?.size || 0)"
            :lut="highlightLut"
            :effect-type="selectedFilter?.effectType"
            :base-filter="selectedFilter?.baseFilter"
            :video="stream ? videoBlurRef : null"
            :frame-src="stream ? null : liveViewFrame"
            :css-filter="livePreviewFilter"
            :mirror="store.mirrorMode"
            :adjustments="selectedAdjustments"
            :lr-spatial="selectedFilter?.lrSpatial"
            :max-edge="720"
          />
        </div>
        <!-- Blur style: sharp feed in centered window with white border -->
        <template v-if="effectiveFrameStyle === 'blur'">
          <div class="camera-feed-sharp-wrap">
            <div class="camera-feed camera-feed-sharp camera-feed-liveview">
              <video
                v-if="stream"
                ref="videoRef"
                class="liveview-img js-canon-evf"
                :class="{
                  mirror: store.mirrorMode,
                  'liveview-source-hidden': lookPreviewActive,
                }"
                :srcObject="stream"
                :style="{ filter: sourceCssFilter }"
                autoplay
                muted
                playsinline
              />
              <img
                v-else-if="liveViewFrame"
                :src="liveViewFrame"
                class="liveview-img js-canon-evf"
                :class="{
                  mirror: store.mirrorMode,
                  'liveview-source-hidden': lookPreviewActive,
                }"
                :style="{ filter: sourceCssFilter }"
              />
              <LiveLutCanvas
                v-if="lookPreviewActive"
                :key="'lut-sharp-' + (highlightLut?.size || 0)"
                :lut="highlightLut"
                :effect-type="selectedFilter?.effectType"
                :base-filter="selectedFilter?.baseFilter"
                :video="stream ? videoRef : null"
                :frame-src="stream ? null : liveViewFrame"
                :css-filter="livePreviewFilter"
                :mirror="store.mirrorMode"
                :adjustments="selectedAdjustments"
                :lr-spatial="selectedFilter?.lrSpatial"
                :max-edge="720"
              />
              <!-- Crop indicator: faded bars marking how much of the
                   3:2 capture the SELECTED template trims off each
                   side (see `cropBarPercent`). The lit central window
                   is what actually prints — the guest composes inside
                   it. Bar width updates per template. -->
              <div
                class="liveview-crop-bars"
                aria-hidden="true"
                :style="{
                  '--crop-bar-w': cropBarPercent + '%',
                  '--crop-bar-h': cropBarVerticalPercent + '%',
                }"
              >
                <div class="liveview-crop-bar liveview-crop-bar--left"></div>
                <div class="liveview-crop-bar liveview-crop-bar--right"></div>
                <div class="liveview-crop-bar liveview-crop-bar--top"></div>
                <div class="liveview-crop-bar liveview-crop-bar--bottom"></div>
              </div>
              <FilterOverlayLayers
                ref="overlayLayersRef"
                :overlay-style="overlayStyle"
                :medias="selectedMediaLayers"
                :vignette-style="vignetteOverlayStyle"
                :grain-style="grainOverlayStyle"
              />
            </div>
          </div>
        </template>
        <!-- Non-blur: Canon live view or placeholder -->
        <div v-else class="camera-feed camera-feed-liveview">
          <video
            v-if="stream"
            ref="videoRef"
            class="liveview-img js-canon-evf"
            :class="{
              mirror: store.mirrorMode,
              'liveview-source-hidden': lookPreviewActive,
            }"
            :srcObject="stream"
            :style="{ filter: sourceCssFilter }"
            autoplay
            muted
            playsinline
          />
          <img
            v-else-if="liveViewFrame"
            :src="liveViewFrame"
            class="liveview-img js-canon-evf"
            :class="{
              mirror: store.mirrorMode,
              'liveview-source-hidden': lookPreviewActive,
            }"
            :style="{ filter: sourceCssFilter }"
          />
          <LiveLutCanvas
            v-if="lookPreviewActive"
            :key="'lut-main-' + (highlightLut?.size || 0)"
            :lut="highlightLut"
            :effect-type="selectedFilter?.effectType"
            :base-filter="selectedFilter?.baseFilter"
            :video="stream ? videoRef : null"
            :frame-src="stream ? null : liveViewFrame"
            :css-filter="livePreviewFilter"
            :mirror="store.mirrorMode"
            :adjustments="selectedAdjustments"
            :lr-spatial="selectedFilter?.lrSpatial"
            :max-edge="720"
          />
          <div v-if="!stream && !liveViewFrame" class="liveview-placeholder">
            <div class="liveview-placeholder-text">{{ !store.cameraDetectionEnabled ? "Test mode — starting camera..." : cameraReady ? 'Starting preview...' : 'Connecting camera...' }}</div>
          </div>
          <!-- Same crop indicator as the blur-style variant — bars
               cover the parts of the 3:2 capture trimmed off for the
               selected template's cell. Width comes from the
               --crop-bar-w custom property (set per template). -->
          <div
            v-if="!polaroid"
            class="liveview-crop-bars"
            aria-hidden="true"
            :style="{
              '--crop-bar-w': cropBarPercent + '%',
              '--crop-bar-h': cropBarVerticalPercent + '%',
            }"
          >
            <div class="liveview-crop-bar liveview-crop-bar--left"></div>
            <div class="liveview-crop-bar liveview-crop-bar--right"></div>
            <div class="liveview-crop-bar liveview-crop-bar--top"></div>
            <div class="liveview-crop-bar liveview-crop-bar--bottom"></div>
          </div>
          <FilterOverlayLayers
            ref="overlayLayersRef"
            :overlay-style="overlayStyle"
            :medias="selectedMediaLayers"
            :vignette-style="vignetteOverlayStyle"
            :grain-style="grainOverlayStyle"
          />
        </div>

        <!-- Hidden canvas for capture -->
        <canvas ref="canvasRef" class="capture-canvas"></canvas>

        <!-- Flash Effect -->
        <div v-if="showFlash" class="flash-overlay"></div>

        <!-- REC indicator — hidden for now
        <div
          v-if="highlightRecording"
          class="rec-indicator"
          aria-live="polite"
        >
          <span class="rec-dot"></span>
          REC
        </div>
        -->

        <div
          v-if="
            polaroid
              ? !laidOut && polaroidCount
              : (isCountingDown && countdownValue > 0) || (newspaper && isCapturing)
          "
          class="countdown-overlay"
          :class="{ 'countdown-overlay--polaroid': polaroid }"
        >
          <div v-if="newspaper" class="paper-strike-pose">STRIKE A POSE!</div>
          <div v-if="polaroid ? polaroidCount : countdownValue > 0" class="countdown-number">
            {{ polaroid ? polaroidCount : countdownValue }}
          </div>
        </div>

        <div v-if="isReviewing && reviewStillUrl" class="review-still-wrap">
          <img :src="reviewStillUrl" class="review-still" alt="" />
          <!-- Same crop bars as live so the lit window matches the shoot. -->
          <div
            v-if="!polaroid"
            class="liveview-crop-bars"
            aria-hidden="true"
            :style="{
              '--crop-bar-w': cropBarPercent + '%',
              '--crop-bar-h': cropBarVerticalPercent + '%',
            }"
          >
            <div class="liveview-crop-bar liveview-crop-bar--left"></div>
            <div class="liveview-crop-bar liveview-crop-bar--right"></div>
            <div class="liveview-crop-bar liveview-crop-bar--top"></div>
            <div class="liveview-crop-bar liveview-crop-bar--bottom"></div>
          </div>
        </div>

        <div
          v-if="newspaper && store.retakesPerSession > 0"
          class="retake-badge"
          :class="{ 'retake-badge--spent': store.retakesLeft === 0 }"
          aria-live="polite"
        >
          Retake {{ store.retakesUsed }}/{{ store.retakesPerSession }}
        </div>

        <div v-if="isReviewing && !polaroid" class="preview-countdown">
          <p class="preview-countdown-label">{{ freezeNextLabel }}</p>
          <div class="preview-countdown-number">{{ freezeCountdown }}</div>
          <p v-if="newspaper" class="paper-review__msg">
            {{
              store.retakesLeft > 0
                ? "Not happy with this shot? Tap below to retake!"
                : "Looking good! Getting ready for the next shot…"
            }}
          </p>
          <button
            v-if="newspaper && store.retakesLeft > 0"
            type="button"
            class="retake-btn"
            @click="requestRetake"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true">
              <path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v5h5" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
            Retake this shot ({{ store.retakesLeft }}/{{ store.retakesPerSession }} left)
          </button>
        </div>
        </div>
      </div>

      <!-- Always laid out so the camera keeps its size when the text appears. -->
      <p
        v-if="polaroid && !laidOut"
        class="polaroid-shoot-hold"
        :class="{ 'is-on': polaroidMessage }"
        aria-live="polite"
      >
        {{ polaroidMessage }}
      </p>

      <!-- Filter Controls -->
      <div
        v-if="!polaroid"
        class="filter-controls"
        :style="laidOut ? boxStyle('filters') : undefined"
      >
        <div class="filter-buttons">
          <button
            v-for="opt in activeFilterOptions"
            :key="opt.id"
            type="button"
            class="filter-btn"
            :class="[
              filterToneClass(opt),
              { active: selectedFilterId === opt.id },
            ]"
            @click="setFilter(opt)"
          >
            {{ opt.name }}
          </button>
        </div>

        <div class="mirror-toggle" @click="toggleMirror">
          <div
            class="toggle-track-simple"
            :class="{ active: store.mirrorMode }"
          >
            <div class="toggle-thumb-simple"></div>
          </div>
          <span class="mirror-label">Mirror</span>
        </div>
      </div>
    </div>

    <!-- Right: Start Button -->
    <div class="action-area">
      <button
        class="start-btn"
        :class="{ capturing: isCountingDown || isCapturing || isReviewing }"
        :disabled="isCountingDown || isCapturing || isReviewing || !cameraReady || store.hasAllPhotos"
        :style="buttonLook('startBtn')"
        @click="startCapture"
      >
        <img
          v-if="buttonArt('startBtn')"
          :src="buttonArt('startBtn')"
          alt=""
          class="kiosk-btn-art"
        />
        <template v-else>{{
          buttonLabel("startBtn", polaroid ? "START" : "Start")
        }}</template>
      </button>

      <div
        v-if="!polaroid"
        class="photo-counter"
        :style="laidOut ? { ...boxStyle('counter'), ...textStyle('counter') } : undefined"
      >
        {{
          laidOut && textOf("counter").content.includes("{n}")
            ? textOf("counter")
                .content.replaceAll("{n}", String(currentPhotoNumber))
                .replaceAll("{total}", String(totalPhotos))
            : `Photo ${currentPhotoNumber} of ${totalPhotos}`
        }}
      </div>
    </div>

    <div
      v-if="polaroid"
      class="polaroid-shoot-dots"
      :style="[
        laidOut ? boxStyle('shots') : undefined,
        polaroidDotVars,
        { '--dots': polaroidShotCount },
      ]"
      aria-hidden="true"
    >
      <span
        v-for="n in polaroidShotCount"
        :key="n"
        class="polaroid-shoot-dot"
        :class="{ 'is-on': n <= currentPhotoNumber }"
      />
    </div>

    <div
      v-if="polaroid && activeFilterOptions.length > 0"
      class="polaroid-filter-bar"
      :style="laidOut ? boxStyle('filters') : undefined"
    >
      <button
        v-for="opt in activeFilterOptions"
        :key="opt.id"
        type="button"
        class="polaroid-filter-btn"
        :class="[
          filterToneClass(opt),
          { 'is-active': selectedFilterId === opt.id },
        ]"
        :disabled="isCountingDown || isCapturing || isReviewing"
        @click="setFilter(opt)"
      >
        {{ opt.name }}
      </button>
    </div>

    <template v-if="polaroid && laidOut">
      <div
        v-if="polaroidCount"
        class="polaroid-shoot-text polaroid-shoot-text--countdown"
        :style="shootTextStyle('countdown')"
      >
        {{ polaroidCount }}
      </div>
      <div
        v-if="polaroidMessage"
        class="polaroid-shoot-text"
        :class="{ 'polaroid-shoot-text--wait': isReviewing }"
        :style="shootTextStyle('holdStill')"
        aria-live="polite"
      >
        {{ polaroidMessage }}
      </div>
    </template>

    <!-- Inactivity Warning Modal -->
    <div
      v-if="showInactivityWarning"
      class="inactivity-modal-overlay"
      @click="cancelInactivityWarning"
    >
      <div class="inactivity-modal" @click.stop>
        <div class="modal-content">
          <h2 class="modal-title">⚠️ Inactivity Detected</h2>
          <p class="modal-message">
            The photobooth will return to the home page due to inactivity.
          </p>
          <p v-if="store.capturedPhotos.length > 0" class="modal-warning">
            ⚠️ <strong>Warning:</strong> Any captured photos will be deleted.
          </p>
          <p class="modal-countdown">
            Returning in <strong>{{ inactivityCountdown }}</strong> seconds...
          </p>
          <button class="modal-button" @click="cancelInactivityWarning">
            Continue Session
          </button>
        </div>
      </div>
    </div>

    <!-- Back Warning Modal -->
    <div
      v-if="showBackWarning"
      class="inactivity-modal-overlay"
      @click="cancelGoBack"
    >
      <div class="inactivity-modal" @click.stop>
        <div class="modal-content">
          <h2 class="modal-title">⚠️ Delete Captured Photos?</h2>
          <p class="modal-message">
            You have <strong>{{ store.capturedPhotos.length }}</strong> captured
            photo(s).
          </p>
          <p class="modal-warning">
            ⚠️ <strong>Warning:</strong> Going back will delete all captured
            photos.
          </p>
          <div class="modal-buttons">
            <button
              class="modal-button modal-button-secondary"
              @click="cancelGoBack"
            >
              Cancel
            </button>
            <button
              class="modal-button modal-button-danger"
              @click="confirmGoBack"
            >
              Delete & Go Back
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Camera Error Modal -->
    <div
      v-if="showCameraError"
      class="inactivity-modal-overlay"
      @click="dismissCameraError"
    >
      <div class="inactivity-modal" @click.stop>
        <div class="modal-content">
          <h2 class="modal-title">
            ⚠️ {{ cameraErrorIsConnection ? "Camera Connection Error" : "Photo Capture Failed" }}
          </h2>
          <p class="modal-message">
            {{ cameraErrorMessage }}
          </p>
          <p class="modal-warning" v-if="cameraErrorMessage.includes('port is in use')">
            <strong>Solution:</strong><br>
            1. Close EOS Webcam Utility (if running)<br>
            2. Close EOS Utility (if running)<br>
            3. Close any other applications using the camera<br>
            4. Disconnect and reconnect the USB cable<br>
            5. Click "Retry" below
          </p>
          <div class="modal-buttons">
            <button
              class="modal-button modal-button-secondary"
              @click="dismissCameraError"
            >
              Go Back
            </button>
            <button
              class="modal-button"
              @click="retryCameraConnection"
            >
              Retry Connection
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.camera-screen {
  height: 100%;
  width: 100%;
  display: grid;
  /* Side columns share leftover space; the viewfinder takes the majority. */
  grid-template-columns: minmax(0, 1fr) minmax(0, 2.4fr) minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  align-items: stretch;
  /* Bottom padding clears the absolutely-positioned Back button. */
  padding: 2.25rem 3rem 6.75rem;
  gap: 1.5rem 2rem;
  position: relative;
  box-sizing: border-box;
}

.camera-screen.camera-screen--polaroid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 34vw) minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  align-items: center;
  justify-items: stretch;
  padding: 1.4rem 2.4rem 3rem;
  gap: 0 1.25rem;
  overflow: hidden;
  background: #000;
}

.camera-screen.camera-screen--polaroid .polaroid-shoot-logo,
.camera-screen.camera-screen--polaroid .camera-container,
.camera-screen.camera-screen--polaroid .action-area,
.camera-screen.camera-screen--polaroid .polaroid-shoot-dots {
  position: relative;
  z-index: 2;
}

.camera-screen.camera-screen--polaroid .polaroid-shoot-logo {
  grid-column: 1;
  grid-row: 1;
  justify-self: start;
  width: min(18.5rem, 100%);
  height: auto;
  object-fit: contain;
}

.camera-screen.camera-screen--polaroid .polaroid-shoot-logo--mark {
  filter: brightness(0) invert(1);
}

.camera-screen.camera-screen--polaroid .camera-container {
  grid-column: 2;
  grid-row: 1;
  width: 100%;
  max-width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  gap: 0.45rem;
}

.camera-screen.camera-screen--polaroid .camera-stage {
  flex: 1 1 0;
  width: 100%;
  max-width: 100%;
  height: 100%;
  overflow: hidden;
}

.camera-screen.camera-screen--polaroid .polaroid-shoot-hold {
  flex: 0 0 auto;
  margin: 0;
  font-family: "Bahnschrift Condensed", "Bahnschrift", "Arial Narrow",
    "Roboto Condensed", sans-serif;
  font-stretch: condensed;
  font-size: clamp(1rem, 2.9vh, 2.2rem);
  font-weight: 700;
  line-height: 1.1;
  letter-spacing: 0.02em;
  text-align: center;
  text-transform: uppercase;
  color: #fff;
  visibility: hidden;
  pointer-events: none;
}

.camera-screen.camera-screen--polaroid .polaroid-shoot-hold.is-on {
  visibility: visible;
}

.camera-screen.camera-screen--polaroid .camera-frame {
  width: min(100cqw, calc(100cqh * 3 / 4));
  height: min(100cqh, calc(100cqw * 4 / 3));
  max-width: 100%;
  max-height: 100%;
  padding: 0;
  border-radius: 0;
  box-shadow: none;
  background: #111;
}

.camera-screen.camera-screen--polaroid .action-area {
  grid-column: 3;
  grid-row: 1;
  width: auto;
  align-self: center;
  justify-content: center;
}

.camera-screen.camera-screen--polaroid .start-btn {
  width: auto;
  height: auto;
  min-width: 10.4rem;
  min-height: 3.35rem;
  padding: 0.7rem 1.45rem;
  border-radius: var(--btn-radius, 2px);
  font-size: var(--btn-font-size, 1.7rem);
  letter-spacing: 0.06em;
  text-transform: uppercase;
  background: var(--btn-face-from, #000);
  color: var(--btn-label-color, #fff);
  border: 2px solid var(--btn-bezel-from, #fff);
  box-shadow: none;
}

.camera-screen.camera-screen--polaroid .start-btn:has(.kiosk-btn-art) {
  border: none;
  background: transparent;
  padding: 0;
  box-shadow: none;
}

.camera-screen.camera-screen--polaroid .start-btn:active:not(:disabled) {
  box-shadow: none;
  transform: none;
  background: #fff;
  color: #000;
}

.camera-screen.camera-screen--polaroid .polaroid-shoot-dots {
  position: absolute;
  left: 50%;
  bottom: 1.35rem;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--dot);
  --dot: 2.1vh;
  pointer-events: none;
}

.camera-screen.camera-screen--polaroid .polaroid-shoot-dot {
  flex: 0 0 auto;
  width: var(--dot);
  height: var(--dot);
  border-radius: 50%;
  border: max(1.5px, calc(var(--dot) * 0.1)) solid var(--dot-color, #fff);
  background: transparent;
  box-sizing: border-box;
}

.camera-screen.camera-screen--polaroid .polaroid-shoot-dot.is-on {
  background: var(--dot-color, #fff);
}

.camera-screen.camera-screen--polaroid.kiosk-laid-out {
  display: block;
  padding: 0;
  gap: 0;
}

.camera-screen.camera-screen--polaroid.kiosk-laid-out .camera-container,
.camera-screen.camera-screen--polaroid.kiosk-laid-out .action-area {
  display: contents;
}

.camera-screen.camera-screen--polaroid.kiosk-laid-out .polaroid-shoot-logo,
.camera-screen.camera-screen--polaroid.kiosk-laid-out .camera-stage,
.camera-screen.camera-screen--polaroid.kiosk-laid-out .start-btn,
.camera-screen.camera-screen--polaroid.kiosk-laid-out .polaroid-shoot-dots {
  position: absolute;
  margin: 0;
}

/* Mirrors .kiosk-text in the editor so both clip and wrap the same way. */
.polaroid-shoot-text {
  display: flex;
  flex-direction: column;
  margin: 0;
  overflow: hidden;
  white-space: pre-wrap;
  word-break: break-word;
  pointer-events: none;
}

.polaroid-shoot-text--countdown {
  text-shadow: 0 2px 18px rgba(0, 0, 0, 0.45);
}

/* Matches the all-caps message it stands in for. */
.polaroid-shoot-text--wait {
  text-transform: uppercase;
}

.camera-screen.camera-screen--polaroid.kiosk-laid-out .polaroid-shoot-logo {
  width: auto;
  height: auto;
  object-fit: contain;
}

.camera-screen.camera-screen--polaroid.kiosk-laid-out .start-btn {
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
}

.camera-screen.camera-screen--polaroid.kiosk-laid-out .polaroid-shoot-dots {
  left: auto;
  bottom: auto;
  transform: none;
  gap: 0;
  container-type: size;
}

/* Sized from the editor's box, matching .polaroid-shot-dot in KioskStage. */
.camera-screen.camera-screen--polaroid.kiosk-laid-out .polaroid-shoot-dot {
  --dot: calc(
    var(--dot-scale, 1) * min(50cqh, 100cqw / (var(--dots) * 2))
  );
  margin: 0 calc(var(--dot) * var(--dot-gap, 1) / 2);
}

.camera-screen.camera-screen--polaroid.kiosk-laid-out .camera-frame {
  width: 100%;
  height: 100%;
}

.kiosk-laid-out {
  display: block;
  padding: 0;
}

.kiosk-laid-out .camera-container,
.kiosk-laid-out .action-area {
  display: contents;
}

.kiosk-laid-out .strip-preview,
.kiosk-laid-out .camera-stage,
.kiosk-laid-out .filter-controls,
.kiosk-laid-out .start-btn,
.kiosk-laid-out .photo-counter,
.kiosk-laid-out .back-btn {
  position: absolute;
  margin: 0;
}

.kiosk-laid-out .camera-stage {
  display: flex;
  align-items: center;
  justify-content: center;
}

.kiosk-laid-out .camera-frame {
  width: 100%;
  height: 100%;
}

/* Greyed out while a countdown/shutter is running — no retakes. */
.back-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
  pointer-events: none;
}

/* Placement only — size comes from .kiosk-action-btn (same as editor). */
.back-btn {
  position: absolute;
  /* Inset past the corner ornaments (~170px) so it never overlaps them. */
  bottom: 3rem;
  left: 7rem;
  z-index: 10;
}

/* Strip Preview — the frame/cell/photo styling now lives inside
   TemplateLivePreview.vue, which derives it from the real template
   instead of the old hardcoded 4:3 placeholder boxes. */
.strip-preview {
  grid-column: 1;
  grid-row: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}

.strip-preview-tilt {
  width: 88%;
  height: 92%;
  min-width: 0;
  min-height: 0;
  display: flex;
  align-items: stretch;
  justify-content: stretch;
  /* Carries the vintage tilt the old placeholder card had.
     Keep transform OFF the size-container — CQ on a transformed
     element can collapse to 0×0 and hide the frame preview. */
  transform: rotate(-3deg);
}

.strip-preview-cq {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  container-type: size;
}

/* Camera Container */
.camera-container {
  grid-column: 2;
  grid-row: 1;
  min-width: 0;
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1.25rem;
}

.camera-stage {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  container-type: size;
}

.camera-frame {
  /* Contain-fit a 3:2 viewfinder (Canon native) into the center column. */
  width: min(100cqw, calc(100cqh * 3 / 2));
  height: min(100cqh, calc(100cqw * 2 / 3));
  box-sizing: border-box;
  padding: 16px;
  border-radius: 8px;
  box-shadow: var(--shadow-hard);
  position: relative;
  overflow: hidden;
}

/* No border: just the feed, no frame */
.camera-frame--none {
  padding: 0;
  background: transparent;
  box-shadow: none;
}

/* Wooden: default texture */
.camera-frame--wooden {
  background: url("/wood.svg") repeat;
  background-color: var(--color-wood);
}

/* Blur: live feed as border — blurred full-size layer + sharp centered window */
.camera-frame--blur {
  padding: 0;
  background: #1a1a1a;
}

.camera-feed-blur {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  filter: blur(18px);
  transform: scale(1.08);
  pointer-events: none;
}

.camera-feed-sharp-wrap {
  position: absolute;
  inset: 8%;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  z-index: 1;
}

.camera-feed-sharp {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

/* Color: solid border color */
.camera-frame--color {
  background-color: var(--camera-frame-color, #8b7355);
}

/* Custom: tiled background image */
.camera-frame--svg {
  background-image: var(--camera-frame-bg-image);
  background-repeat: repeat;
  background-color: var(--color-wood);
}

.camera-feed {
  position: relative;
  width: 100%;
  height: 100%;
  object-fit: cover;
  background: #1a1a1a;
  display: block;
  overflow: hidden;
  isolation: isolate;
}

/* The per-filter CSS approximations that used to live here are gone. They
   were a second, hand-tuned definition of each look that never matched the
   capture — the cube rule openly admitted it ("actual LUT applied at
   capture"), and against the shipped sepia4.cube the two disagreed by a
   mean ΔRGB of 29. Preview colour is now derived from the capture's own
   maths and applied as an SVG filter; see filterPreview.ts and
   `livePreviewFilter` above. The blur radius moved into that binding too,
   so there is exactly one place that decides how the feed looks. */

/* The colour wash (Settings → Filters → Overlay). Sits above the feed and
   below the grain, mirroring the order capturePhoto composites in.
   `isolation: isolate` on .camera-feed is what keeps mix-blend-mode blending
   against the photo rather than punching through to the page behind it. */
.filter-overlay {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 1;
}

.liveview-vignette {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 1;
}

.camera-feed {
  isolation: isolate;
}

/* Zero-sized carrier for the generated filter definition. */
.preview-filter-defs {
  position: absolute;
  width: 0;
  height: 0;
  pointer-events: none;
}

.camera-feed-liveview {
  position: relative;
  background: #000;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}

.liveview-img {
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

/* Mirror the live preview to match what gets baked into the capture
   (see capturePhotoInner's ctx.translate/scale) — without this the
   toggle visibly does nothing while the saved/printed/QR photo still
   flips, which is the exact mismatch this was fixed for. */
.liveview-img.mirror {
  transform: translate(var(--shot-x, 0%), var(--shot-y, 0%))
    scale(var(--shot-zoom, 1)) scaleX(-1);
}

.liveview-source-hidden {
  opacity: 0;
  z-index: -1;
}

/* Blur background layer keeps its extra bleed scale alongside the flip. */
.camera-feed-blur .liveview-img {
  transform: translate(var(--shot-x, 0%), var(--shot-y, 0%))
    scale(calc(var(--shot-zoom, 1) * 1.08));
}

.camera-feed-blur .liveview-img.mirror {
  transform: translate(var(--shot-x, 0%), var(--shot-y, 0%))
    scale(calc(var(--shot-zoom, 1) * 1.08)) scaleX(-1);
}

/* Filtered live canvas follows the same zoom and pan as the raw feed. */
.camera-feed :deep(.live-lut-wrap) {
  transform: translate(var(--shot-x, 0%), var(--shot-y, 0%))
    scale(var(--shot-zoom, 1));
  transform-origin: center center;
}

.liveview-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  color: rgba(255,255,255,0.5);
}

.liveview-placeholder-text {
  font-size: 1rem;
  letter-spacing: 0.05em;
}

/* Crop-region indicator overlay: faded black bars on the left and
 * right edges of the live preview marking the parts of the 3:2
 * capture that get cropped out for the 1:1 square print cell.
 * Each bar covers 16.67% of the container width — mirrors the
 * (3-2)/3/2 = 1/6 trim applied at print time. The center "lit"
 * window between the bars is the area the user should pose inside.
 *
 * pointer-events: none so the bars don't block any future tap/click
 * targets layered behind. Intentionally not animated — this is a
 * framing aid, not a visual flourish. */
.liveview-crop-bars {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 2;
}

.liveview-crop-bar {
  position: absolute;
  top: 0;
  bottom: 0;
  /* Per-template width, set live via the --crop-bar-w custom property
   * on the parent (.liveview-crop-bars). Falls back to the old fixed
   * 1:1-square value if no template is selected yet. */
  width: var(--crop-bar-w, 16.6667%);
  background: rgba(0, 0, 0, 0.55);
  /* Soft inner edge so the boundary between "in print" and
   * "cropped out" reads as a vignette rather than a hard line.
   * The shadow points INWARD so the dimming fades past the bar
   * edge — clarifies which side is the kept area. */
  box-shadow: inset 0 0 24px rgba(0, 0, 0, 0.4);
}

.liveview-crop-bar--left {
  left: 0;
  /* Subtle gradient so the dimming is darkest at the very edge
   * and softens toward the kept-area boundary. */
  background: linear-gradient(
    to right,
    rgba(0, 0, 0, 0.7),
    rgba(0, 0, 0, 0.5)
  );
}

.liveview-crop-bar--right {
  right: 0;
  background: linear-gradient(
    to left,
    rgba(0, 0, 0, 0.7),
    rgba(0, 0, 0, 0.5)
  );
}

.liveview-crop-bar--top,
.liveview-crop-bar--bottom {
  left: 0;
  right: 0;
  width: auto;
  height: var(--crop-bar-h, 0%);
}

.liveview-crop-bar--top {
  top: 0;
  bottom: auto;
  background: linear-gradient(
    to bottom,
    rgba(0, 0, 0, 0.7),
    rgba(0, 0, 0, 0.5)
  );
}

.liveview-crop-bar--bottom {
  top: auto;
  bottom: 0;
  background: linear-gradient(
    to top,
    rgba(0, 0, 0, 0.7),
    rgba(0, 0, 0, 0.5)
  );
}

/* Unused stand-in. The live grain layer is .filter-stack-grain, painted
 * from a 512px bitmap at 256px so display scaling cannot enlarge specks. */
.film-grain-overlay {
  position: absolute;
  inset: 0;
  pointer-events: none;
  mix-blend-mode: overlay;
  background-size: 256px 256px;
  background-repeat: repeat;
  image-rendering: auto;
}

.capture-canvas {
  position: absolute;
  left: 0;
  top: 0;
  width: 1px;
  height: 1px;
  opacity: 0;
  pointer-events: none;
}

.overlay-media-decode {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
  pointer-events: none;
  overflow: hidden;
}

/* Flash */
.flash-overlay {
  position: absolute;
  inset: 0;
  z-index: 2;
  background: white;
  animation: flash 0.15s ease-out;
  pointer-events: none;
}

@keyframes flash {
  0% {
    opacity: 1;
  }
  100% {
    opacity: 0;
  }
}

.rec-indicator {
  position: absolute;
  top: 14px;
  left: 14px;
  z-index: 3;
  display: flex;
  align-items: center;
  gap: 0.45rem;
  padding: 0.4rem 0.8rem 0.4rem 0.65rem;
  border-radius: 999px;
  background: rgba(20, 10, 8, 0.78);
  color: #fff8ee;
  font-family: var(--font-display);
  font-size: 0.8rem;
  font-weight: 700;
  letter-spacing: 0.18em;
  pointer-events: none;
}

.rec-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: #e23d3d;
  box-shadow: 0 0 8px rgba(226, 61, 61, 0.9);
  animation: recPulse 1s ease-in-out infinite;
}

@keyframes recPulse {
  0%,
  100% {
    opacity: 1;
    transform: scale(1);
  }
  50% {
    opacity: 0.45;
    transform: scale(0.86);
  }
}

/* Posing countdown — original centered overlay, number only. */
.countdown-overlay {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.5);
  pointer-events: none;
}

.countdown-number {
  font-family: var(--font-display);
  font-size: 12rem;
  font-weight: 700;
  color: white;
  text-shadow: 0 0 60px rgba(201, 162, 39, 0.8);
  animation: countPulse 1s ease-in-out infinite;
}

.countdown-overlay--polaroid {
  /* Above the frozen shot, which holds during the wait between shots. */
  z-index: 3;
  align-items: flex-end;
  justify-content: center;
  padding-bottom: 16%;
  background: transparent;
}

.countdown-overlay--polaroid .countdown-number {
  /* Same face as the "HOLD STILL" message below. */
  font-family: "Bahnschrift Condensed", "Bahnschrift", "Arial Narrow",
    "Roboto Condensed", sans-serif;
  font-stretch: condensed;
  font-size: 7.5rem;
  font-weight: 700;
  text-shadow: 0 2px 18px rgba(0, 0, 0, 0.45);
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

/* Post-shot still — full 3:2 frame like live view (not print-cropped). */
.review-still-wrap {
  position: absolute;
  inset: 0;
  z-index: 2;
  pointer-events: none;
  background: #111;
  overflow: hidden;
}

.review-still {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

/* Last-frame freeze — only while the snapshot is held on screen. */
.preview-countdown {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 18px;
  z-index: 3;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.15rem;
  pointer-events: none;
}

.preview-countdown-label {
  margin: 0;
  font-family: var(--font-display);
  font-size: 1.15rem;
  font-weight: 600;
  letter-spacing: 0.06em;
  color: #f4e6c3;
  text-shadow: 0 2px 10px rgba(0, 0, 0, 0.85);
}

.preview-countdown-number {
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

.retake-btn {
  pointer-events: auto;
  margin-top: 0.6rem;
  display: inline-flex;
  align-items: center;
  gap: 0.6rem;
  padding: 0.95rem 2.2rem;
  border: 3px solid #fff8e7;
  border-radius: 999px;
  background: linear-gradient(180deg, #d97706 0%, #b45309 100%);
  color: #fff;
  font-family: var(--font-display);
  font-size: 1.45rem;
  font-weight: 800;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  box-shadow:
    0 6px 24px rgba(0, 0, 0, 0.55),
    0 0 0 4px rgba(244, 230, 195, 0.35);
  cursor: pointer;
}

.retake-btn svg {
  width: 1.3em;
  height: 1.3em;
}

.retake-btn:active {
  transform: scale(0.97);
}

/* Session retake allowance, e.g. "Retake 0/1". */
.retake-badge {
  position: absolute;
  top: 14px;
  right: 14px;
  z-index: 4;
  padding: 0.35rem 0.8rem;
  border-radius: 999px;
  background: rgba(28, 20, 14, 0.7);
  color: #f4e6c3;
  font-family: var(--font-display);
  font-size: 0.95rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  pointer-events: none;
}

.retake-badge--spent {
  color: rgba(244, 230, 195, 0.6);
}

/* Filter Controls: 4 buttons */
.filter-controls {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.85rem;
  width: 100%;
}

.filter-buttons {
  display: flex;
  align-items: center;
  gap: 2rem;
  flex-wrap: wrap;
  justify-content: center;
}

/* Filter buttons — v2 spec (see Milanote "Filter Buttons"): a light
   grey pill by default, and a per-filter accent colour when active:
   Sepia = brown, B&W = charcoal, Original = blue, Fujifilm = cream. */
.filter-btn {
  font-family: var(--font-display);
  font-size: 1.05rem;
  font-weight: 700;
  padding: 0.85rem 1.9rem;
  min-width: 6.5rem;
  border: none;
  border-radius: 10px;
  cursor: pointer;
  touch-action: manipulation;
  transition:
    box-shadow 0.15s ease,
    background 0.15s ease,
    color 0.15s ease,
    transform 0.1s ease;
  /* Inactive: flat light-grey pill (#d9d9d9), muted grey label */
  background: #d9d9d9;
  color: #7a7a7a;
  box-shadow: 0 2px 3px rgba(0, 0, 0, 0.18);
}

.filter-btn:active {
  transform: translateY(1px);
}

/* Active base: white bold label + subtle inner press shadow. The fill
   colour is supplied per-tone below. */
.filter-btn.active {
  color: #ffffff;
  box-shadow:
    0 2px 4px rgba(0, 0, 0, 0.25),
    inset 0 2px 5px rgba(0, 0, 0, 0.18);
}

.filter-btn.tone-sepia.active {
  background: #b17c45;
}

.filter-btn.tone-bw.active {
  background: #575757;
}

.filter-btn.tone-original.active {
  background: linear-gradient(180deg, #3a80c0 0%, #152652 100%);
}

.filter-btn.tone-fujifilm.active {
  /* Pale cream — needs dark text for contrast (per v2). */
  background: #fff3b2;
  color: #6f583d;
}

.mirror-toggle {
  display: flex;
  align-items: center;
  gap: 1rem;
  cursor: pointer;
  touch-action: manipulation;
}

/* Mirror toggle — v2: dark-brown track, gold knob. */
.toggle-track-simple {
  width: 60px;
  height: 32px;
  background: #cbb9a3;
  border-radius: 16px;
  position: relative;
  transition: background 0.2s ease;
}

.toggle-track-simple.active {
  background: #683017;
}

.toggle-thumb-simple {
  width: 26px;
  height: 26px;
  background: #c2822e;
  border-radius: 50%;
  position: absolute;
  top: 3px;
  left: 3px;
  transition: transform 0.2s ease;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.3);
}

.toggle-track-simple.active .toggle-thumb-simple {
  transform: translateX(28px);
}

.mirror-label {
  font-family: var(--font-display);
  font-size: 1.25rem;
  font-weight: 600;
  color: var(--color-brown-dark);
}

/* Action Area */
.action-area {
  grid-column: 3;
  grid-row: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1.5rem;
  container-type: inline-size;
}

.start-btn {
  width: clamp(150px, 52cqi, 220px);
  height: clamp(150px, 52cqi, 220px);
  border-radius: var(--btn-radius, 50%);
  font-family: var(--btn-font, var(--font-display));
  font-size: var(--btn-font-size, clamp(1.5rem, 6.5cqi, 2rem));
  font-weight: var(--btn-font-weight, 700);
  font-style: var(--btn-font-style, normal);
  /* v2 gold face inside a wood-brown ring; Screen Editor can override. */
  background: radial-gradient(
    circle at 50% 38%,
    var(--btn-face-mid, #fee2a0) 0%,
    var(--btn-face-from, #fed582) 38%,
    var(--btn-face-to, #fdc66c) 100%
  );
  color: var(--btn-label-color, var(--color-brown-dark));
  border: 8px solid var(--btn-bezel-from, #9c6b3f);
  box-shadow:
    0 8px 0 var(--btn-shadow, var(--color-wood-dark)),
    0 12px 40px rgba(61, 43, 31, 0.4),
    inset 0 2px 15px rgba(255, 255, 255, 0.45);
  cursor: pointer;
  transition: all 0.15s ease;
  touch-action: manipulation;
}

.start-btn:active:not(:disabled) {
  box-shadow:
    0 4px 0 var(--color-wood-dark),
    0 6px 20px rgba(61, 43, 31, 0.4),
    inset 0 2px 15px rgba(255, 255, 255, 0.3);
  transform: translateY(4px);
}

.start-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.start-btn.capturing {
  animation: btnPulse 1s ease-in-out infinite;
}

@keyframes btnPulse {
  0%,
  100% {
    box-shadow:
      0 8px 0 var(--color-wood-dark),
      0 0 0 0 rgba(201, 162, 39, 0.7);
  }
  50% {
    box-shadow:
      0 8px 0 var(--color-wood-dark),
      0 0 0 20px rgba(201, 162, 39, 0);
  }
}

.photo-counter {
  font-family: var(--font-display);
  font-size: 1.1rem;
  font-weight: 600;
  color: var(--color-brown);
}

/* Inactivity Warning Modal */
.inactivity-modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.7);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
  animation: fadeIn 0.3s ease;
}

@keyframes fadeIn {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

.inactivity-modal {
  background: var(--color-cream);
  border: 4px solid var(--color-brown-dark);
  border-radius: 16px;
  padding: 2rem;
  max-width: 500px;
  width: 90%;
  box-shadow: 0 10px 40px rgba(0, 0, 0, 0.5);
  animation: slideUp 0.3s ease;
}

@keyframes slideUp {
  from {
    transform: translateY(20px);
    opacity: 0;
  }
  to {
    transform: translateY(0);
    opacity: 1;
  }
}

.modal-content {
  text-align: center;
}

.modal-title {
  font-family: var(--font-display);
  font-size: 2rem;
  font-weight: 700;
  color: var(--color-brown-dark);
  margin-bottom: 1rem;
}

.modal-message {
  font-family: var(--font-display);
  font-size: 1.2rem;
  color: var(--color-brown);
  margin-bottom: 1rem;
  line-height: 1.5;
}

.modal-warning {
  font-family: var(--font-display);
  font-size: 1.1rem;
  color: #d32f2f;
  margin-bottom: 1rem;
  font-weight: 600;
  padding: 0.75rem;
  background: rgba(211, 47, 47, 0.1);
  border-radius: 8px;
}

.modal-warning strong {
  font-weight: 700;
}

.modal-countdown {
  font-family: var(--font-display);
  font-size: 1.1rem;
  color: var(--color-brown-dark);
  margin-bottom: 2rem;
}

.modal-countdown strong {
  font-size: 1.5rem;
  color: var(--color-brown-dark);
  font-weight: 700;
}

.modal-button {
  font-family: var(--font-display);
  font-size: 1.3rem;
  font-weight: 600;
  padding: 1rem 2.5rem;
  background: linear-gradient(
    180deg,
    #f5d77a 0%,
    #e8c44d 30%,
    #c9a227 70%,
    #a68520 100%
  );
  color: var(--color-brown-dark);
  border: 3px solid var(--color-brown);
  border-radius: 30px;
  cursor: pointer;
  box-shadow:
    0 4px 0 var(--color-brown),
    0 6px 15px rgba(61, 43, 31, 0.3);
  transition: all 0.15s ease;
  touch-action: manipulation;
}

.modal-button:active {
  box-shadow:
    0 2px 0 var(--color-brown),
    0 3px 8px rgba(61, 43, 31, 0.3);
  transform: translateY(2px);
}

.modal-buttons {
  display: flex;
  gap: 1rem;
  justify-content: center;
  margin-top: 1rem;
}

.modal-button-secondary {
  background: linear-gradient(
    180deg,
    #e0e0e0 0%,
    #c0c0c0 30%,
    #a0a0a0 70%,
    #808080 100%
  );
  color: var(--color-brown-dark);
  border-color: #808080;
}

.modal-button-danger {
  background: linear-gradient(
    180deg,
    #ff6b6b 0%,
    #ee5a5a 30%,
    #dc4c4c 70%,
    #c43c3c 100%
  );
  color: white;
  border-color: #c43c3c;
}

.modal-button-danger:active {
  box-shadow:
    0 2px 0 #c43c3c,
    0 3px 8px rgba(196, 60, 60, 0.3);
}

/* Upright booth: strip down the left, viewfinder above the controls. */
html[data-orientation="portrait"] .camera-screen:not(.kiosk-laid-out) {
  grid-template-columns: minmax(0, 0.3fr) minmax(0, 0.7fr);
  grid-template-rows: auto auto;
  padding: 1.25rem 1.1rem 1.25rem;
  gap: 0.85rem 0.85rem;
  align-content: start;
}

html[data-orientation="portrait"]
  .camera-screen:not(.kiosk-laid-out)
  .strip-preview {
  grid-column: 1;
  grid-row: 1 / -1;
}

html[data-orientation="portrait"]
  .camera-screen:not(.kiosk-laid-out)
  .camera-container {
  grid-column: 2;
  grid-row: 1;
  justify-content: flex-start;
}

html[data-orientation="portrait"]
  .camera-screen:not(.kiosk-laid-out)
  .camera-stage {
  flex: 0 0 auto;
  width: 100%;
  height: auto;
  aspect-ratio: 3 / 2;
}

html[data-orientation="portrait"]
  .camera-screen:not(.kiosk-laid-out)
  .camera-frame {
  width: 100%;
  height: 100%;
}

html[data-orientation="portrait"]
  .camera-screen:not(.kiosk-laid-out)
  .action-area {
  grid-column: 2;
  grid-row: 2;
  flex-direction: row;
  flex-wrap: wrap;
  gap: 0.75rem 1.25rem;
}

html[data-orientation="portrait"]
  .camera-screen:not(.kiosk-laid-out)
  .strip-preview-tilt {
  width: 100%;
  height: 100%;
  transform: none;
}

html[data-orientation="portrait"]
  .camera-screen:not(.kiosk-laid-out)
  .filter-buttons {
  gap: 0.55rem;
}

html[data-orientation="portrait"] .camera-screen.camera-screen--polaroid {
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto minmax(0, 1fr) auto auto;
  padding: 1.2rem 1.1rem 1.4rem;
  gap: 0.7rem;
}

html[data-orientation="portrait"]
  .camera-screen.camera-screen--polaroid
  .polaroid-shoot-logo {
  grid-column: 1;
  grid-row: 1;
  justify-self: center;
  width: min(16rem, 62%);
}

html[data-orientation="portrait"]
  .camera-screen.camera-screen--polaroid
  .action-area {
  width: auto;
}

html[data-orientation="portrait"]
  .camera-screen.camera-screen--polaroid
  .start-btn {
  min-width: 9.2rem;
  min-height: 3.1rem;
  font-size: 1.45rem;
}

html[data-orientation="portrait"]
  .camera-screen.camera-screen--polaroid:not(.kiosk-laid-out)
  .camera-container {
  grid-column: 1;
  grid-row: 2;
  height: 100%;
}

html[data-orientation="portrait"]
  .camera-screen.camera-screen--polaroid:not(.kiosk-laid-out)
  .camera-stage {
  width: 100%;
  height: 100%;
  aspect-ratio: auto;
}

html[data-orientation="portrait"]
  .camera-screen.camera-screen--polaroid:not(.kiosk-laid-out)
  .camera-frame {
  width: min(100cqw, calc(100cqh * 3 / 4));
  height: min(100cqh, calc(100cqw * 4 / 3));
}

html[data-orientation="portrait"]
  .camera-screen.camera-screen--polaroid:not(.kiosk-laid-out)
  .action-area {
  grid-column: 1;
  grid-row: 3;
  flex-direction: column;
  align-self: center;
}

html[data-orientation="portrait"]
  .camera-screen.camera-screen--polaroid:not(.kiosk-laid-out)
  .polaroid-shoot-dots {
  position: relative;
  left: auto;
  bottom: auto;
  transform: none;
  grid-column: 1;
  grid-row: 4;
}

html[data-orientation="portrait"]
  .camera-screen.camera-screen--polaroid.kiosk-laid-out {
  display: block;
  padding: 0;
  gap: 0;
}

html[data-orientation="portrait"]
  .camera-screen.camera-screen--polaroid.kiosk-laid-out
  .camera-container,
html[data-orientation="portrait"]
  .camera-screen.camera-screen--polaroid.kiosk-laid-out
  .action-area {
  display: contents;
}

html[data-orientation="portrait"]
  .camera-screen.camera-screen--polaroid.kiosk-laid-out
  .start-btn {
  width: 100%;
  height: 100%;
}

html[data-orientation="portrait"]
  .camera-screen:not(.kiosk-laid-out)
  .filter-btn {
  padding: 0.6rem 0.9rem;
  min-width: 0;
  font-size: 0.95rem;
}

html[data-orientation="portrait"]
  .camera-screen:not(.kiosk-laid-out)
  .countdown-number {
  font-size: 7rem;
}

/* Newspaper: one portrait page — template choices, the sheet, live slot, shoot. */
.camera-screen.camera-screen--paper:not(.kiosk-laid-out),
/* Newspaper portrait only. Landscape keeps the original camera grid. */
html[data-orientation="portrait"]
  .camera-screen.camera-screen--paper:not(.kiosk-laid-out) {
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto minmax(0, 1fr) auto auto;
  padding: 1rem 1.15rem 1.15rem;
  gap: 0.75rem;
  align-content: stretch;
}

html[data-orientation="portrait"]
  .camera-screen.camera-screen--paper:not(.kiosk-laid-out)
  .paper-picker {
  grid-column: 1;
  grid-row: 1;
  display: flex;
  gap: 0.55rem;
  overflow-x: auto;
  padding-bottom: 0.15rem;
}

html[data-orientation="portrait"]
  .camera-screen.camera-screen--paper:not(.kiosk-laid-out)
  .paper-thumb {
  flex-direction: column;
  align-items: center;
  gap: 0.25rem;
  padding: 0.3rem;
  border: 2px solid transparent;
  border-radius: 10px;
  background: transparent;
  color: var(--color-brown);
  cursor: pointer;
}

.camera-screen.camera-screen--paper:not(.kiosk-laid-out) .paper-thumb.is-on {
  border-color: var(--color-brown-dark);
}

.camera-screen.camera-screen--paper:not(.kiosk-laid-out) .paper-thumb__name {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--font-display);
  font-size: 0.72rem;
  font-weight: 700;
}

.camera-screen.camera-screen--paper:not(.kiosk-laid-out) .paper-thumb :deep(.template-preview-root) {
  width: 4.4rem;
}

.camera-screen.camera-screen--paper:not(.kiosk-laid-out) .strip-preview {
  grid-column: 1;
  grid-row: 2;
}

.camera-screen.camera-screen--paper:not(.kiosk-laid-out) .strip-preview-tilt {
  width: 100%;
  transform: none;
}

.camera-screen.camera-screen--paper:not(.kiosk-laid-out) .camera-container {
  display: contents;
}

.camera-screen.camera-screen--paper:not(.kiosk-laid-out) .camera-stage {
  top: 0;
  width: 960px;
  height: 640px;
  flex: none;
  aspect-ratio: auto;
  pointer-events: none;
}

.camera-screen.camera-screen--paper:not(.kiosk-laid-out) .action-area {
  flex-direction: row;
  justify-content: center;
  gap: 1rem;
}

.camera-screen.camera-screen--paper:not(.kiosk-laid-out) .start-btn {
  width: 92px;
  border-width: 5px;
  font-size: 1.15rem;
}

.paper-countdown,
.paper-review {
  position: absolute;
  inset: 0;
  z-index: 4;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  pointer-events: none;
}

.paper-countdown {
  background: rgba(0, 0, 0, 0.45);
  gap: 0.75rem;
}

.paper-strike-pose {
  font-family: var(--font-display);
  font-size: clamp(1.6rem, 4vw, 2.8rem);
  font-weight: 800;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #fff8e7;
  text-shadow:
    0 3px 12px rgba(0, 0, 0, 0.9),
    0 0 24px rgba(201, 162, 39, 0.65);
}

.paper-review {
  justify-content: flex-end;
  padding-bottom: 1.25rem;
  gap: 0.45rem;
  background: linear-gradient(transparent, rgba(0, 0, 0, 0.35));
}

.paper-review__msg {
  margin: 0;
  padding: 0.35rem 0.9rem;
  border-radius: 999px;
  background: rgba(28, 20, 14, 0.78);
  color: #fff8e7;
  font-family: var(--font-display);
  font-size: 1.05rem;
  font-weight: 700;
  letter-spacing: 0.02em;
  text-align: center;
  text-shadow: 0 2px 6px rgba(0, 0, 0, 0.7);
}

.paper-review .retake-btn {
  pointer-events: auto;
}
.camera-screen.camera-screen--polaroid.kiosk-laid-out .polaroid-filter-bar {
  bottom: auto;
  transform: none;
  max-width: none;
}

.polaroid-filter-bar {
  position: absolute;
  left: 50%;
  bottom: 2rem;
  transform: translateX(-50%);
  z-index: 30;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 0.9rem;
  max-width: 90%;
}

.polaroid-filter-btn {
  min-width: 104px;
  padding: 0.45rem 1.25rem;
  border: 2px solid transparent;
  border-radius: 2px;
  background: #9b856b;
  color: #141414;
  font-family: Arial, Helvetica, sans-serif;
  font-size: 0.95rem;
  font-weight: 800;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  cursor: pointer;
  transition: transform 0.12s ease, box-shadow 0.12s ease, opacity 0.12s ease;
}

.polaroid-filter-btn.tone-bw {
  background: #b5b5b5;
}

.polaroid-filter-btn.tone-original,
.polaroid-filter-btn.tone-fujifilm {
  background: #efd08a;
}

.polaroid-filter-btn.tone-sepia {
  background: #9b856b;
}

.polaroid-filter-btn.is-active {
  border-color: #ffffff;
  box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.5);
  transform: translateY(-1px);
}

.polaroid-filter-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
</style>
