<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from "vue";
import { storeToRefs } from "pinia";
import { usePhotoboothStore } from "@/stores/photobooth";
import { fixedPolaroidFrameUrl } from "@/utils/polaroidFrame";
import { useDashboardStore } from "@/stores/dashboard";
import type {
  Template,
  TemplateCell,
  CameraFrameStyle,
  TemplatePrinterSlot,
  CameraFilter,
  FilterOverlay,
  FilterMediaOverlay,
  FilterAdjustments,
  BlendMode,
} from "@/stores/photobooth";
import {
  BLEND_MODES,
  MAX_RETAKES_PER_SESSION,
  filterMediaOverlays,
} from "@/stores/photobooth";
import { BOOTH_MODES, boothModeShort, type BoothMode } from "@/stores/galleryEvents";
import { applyBoothConfig, saveBoothConfig } from "@/lib/boothConfig";
import {
  boothCloud,
  initializeBoothCloud,
  syncBoothDeviceDetails,
  updateBoothName,
} from "@/services/boothCloud";
import {
  getPaperSizePx,
  resolveTemplatePaper,
  isPaperSize,
  paperFamilyOf,
  paperOrientationOf,
  paperSizeFromFamily,
  PAPER_FAMILY_OPTIONS,
  NEWSPAPER_PAPER_SIZE,
} from "@/utils/printLayout";
import type {
  PaperSize,
  PaperFamily,
  PaperOrientation,
} from "@/utils/printLayout";
import { prepareFrameCanvas } from "@/utils/pngAlpha";
import {
  listVideoInputs,
  openVideoStream,
  stopWebcamTracks,
  webcamErrorMessage,
} from "@/utils/openCamera";
import TemplatePreview from "@/components/TemplatePreview.vue";
import TemplateLayoutEditor from "@/components/TemplateLayoutEditor.vue";
import AdminFormModal from "@/components/AdminFormModal.vue";
import { confirmDelete } from "@/composables/useConfirmDialog";
import FilterLivePreview from "@/components/FilterLivePreview.vue";
import MediaOverlayList from "@/components/MediaOverlayList.vue";
import type { MediaOverlayPatch, MediaOverlayRow } from "@/components/MediaOverlayList.vue";
import { parseCubeText } from "@/utils/lut";
import {
  FONT_FILE_ACCEPT,
  isFontFile,
  cssFontFamilyForImported,
} from "@/utils/customFonts";
import {
  downloadPhotoLayoutFile,
  draftTemplateFromLayoutPng,
  // Including PNG on export — hidden for now
  // embedImageAsDataUrl,
  layoutFileSlug,
  parsePhotoLayoutDocumentJson,
  serializePhotoLayout,
  stampCellShots,
  templateShotCount,
} from "@/utils/photoLayoutFile";
import {
  decodeXmpFile,
  importLightroomXmp,
} from "@/utils/lightroomXmp";

const store = usePhotoboothStore();
const dashboardStore = useDashboardStore();
const { cameraFrameStyle, cameraFrameColor, cameraFrameSvgUrl } =
  storeToRefs(store);

// General section modals
const showLogoModal = ref(false);
const showPaymentQrModal = ref(false);
const showTitleBgModal = ref(false);
const showFontsModal = ref(false);
const showFiltersModal = ref(false);
const showTemplatesModal = ref(false);
const showCameraFrameModal = ref(false);
const showPrinterModal = ref(false);
const showSecurityModal = ref(false);
const showTimingModal = ref(false);

// ── Booth identity (per machine, runtime) ──────────────────────────────
// Not a build-time value: one build ships to the whole fleet, so a baked-in
// kiosk id would make every booth report as the same one.
const pocketBaseInput = ref("");
const boothNameInput = ref("");
const firebaseBoothId = ref("");
const boothDeviceLabel = ref("");
const boothSaved = ref(false);
const boothSaveError = ref("");

onMounted(async () => {
  const cfg = await applyBoothConfig();
  pocketBaseInput.value = cfg.pocketBaseUrl;
  const cloud = await initializeBoothCloud();
  firebaseBoothId.value = cloud.id;
  boothNameInput.value = cloud.name || cfg.boothName || "";
  boothDeviceLabel.value = (await syncBoothDeviceDetails()) || boothCloud.value.fingerprint;
});

async function saveBooth() {
  boothSaved.value = false;
  boothSaveError.value = "";
  if (!boothNameInput.value.trim()) {
    boothSaveError.value = "Booth name is required.";
    return;
  }
  if (window.electronAPI?.setBoothConfig) {
    const ok = await saveBoothConfig({
      pocketBaseUrl: pocketBaseInput.value,
      boothName: boothNameInput.value,
    });
    if (!ok) {
      boothSaveError.value = "Could not save booth settings. Check the app log.";
      return;
    }
  }
  try {
    const savedName = await updateBoothName(boothNameInput.value);
    boothNameInput.value = savedName;
    firebaseBoothId.value = boothCloud.value.id;
    boothDeviceLabel.value =
      (await syncBoothDeviceDetails()) || boothCloud.value.fingerprint;
    boothSaved.value = true;
    setTimeout(() => (boothSaved.value = false), 2000);
  } catch (error) {
    boothSaveError.value =
      error instanceof Error
        ? error.message
        : "Booth name could not be saved to Firebase.";
  }
}

// Admin PIN
const pinDraft = ref("");
const pinConfirmDraft = ref("");
const pinFormError = ref("");

function openSecurityModal() {
  pinDraft.value = "";
  pinConfirmDraft.value = "";
  pinFormError.value = "";
  showSecurityModal.value = true;
}

function saveAdminPin() {
  const digits = pinDraft.value.replace(/\D/g, "");
  if (digits.length < 4) {
    pinFormError.value = "PIN must be at least 4 digits.";
    return;
  }
  if (digits !== pinConfirmDraft.value.replace(/\D/g, "")) {
    pinFormError.value = "PINs don't match.";
    return;
  }
  store.setAdminPin(digits);
  pinFormError.value = "";
  showSecurityModal.value = false;
}

async function resetAdminPin() {
  const ok = await confirmDelete({
    title: "Reset admin PIN?",
    message: "Reset the admin PIN to the default (1234)?",
    confirmLabel: "Reset",
  });
  if (!ok) return;
  store.clearAdminPin();
  showSecurityModal.value = false;
}

// Timing (countdowns)
function updateShootingFirstCountdown(e: Event) {
  const val = parseInt((e.target as HTMLInputElement).value, 10);
  if (!isNaN(val)) store.setShootingFirstCountdown(val);
}
function updateShootingSubsequentCountdown(e: Event) {
  const val = parseInt((e.target as HTMLInputElement).value, 10);
  if (!isNaN(val)) store.setShootingSubsequentCountdown(val);
}
function updateShootingPreviewCountdown(e: Event) {
  const val = parseInt((e.target as HTMLInputElement).value, 10);
  if (!isNaN(val)) store.setShootingPreviewCountdown(val);
}
function updateRetakeCountdown(e: Event) {
  const val = parseInt((e.target as HTMLInputElement).value, 10);
  if (!isNaN(val)) store.setRetakeCountdown(val);
}
function updatePrintingCountdown(e: Event) {
  const val = parseInt((e.target as HTMLInputElement).value, 10);
  if (!isNaN(val)) store.setPrintingCountdown(val);
}
function updateQrCountdown(e: Event) {
  const val = parseInt((e.target as HTMLInputElement).value, 10);
  if (!isNaN(val)) store.setQrCountdown(val);
}
function toggleQrAutoAdvance() {
  store.setQrAutoAdvanceEnabled(!store.qrAutoAdvanceEnabled);
}

function toggleCameraDetection(e: Event) {
  store.setCameraDetectionEnabled((e.target as HTMLInputElement).checked);
}

const showWebcamModal = ref(false);
const webcamDevices = ref<{ id: string; label: string }[]>([]);
const webcamListError = ref("");
const webcamPreviewError = ref("");
const webcamLoading = ref(false);
const webcamPreviewRef = ref<HTMLVideoElement | null>(null);
let webcamPreviewStream: MediaStream | null = null;
let webcamPreviewGen = 0;
let webcamOpenChain: Promise<void> = Promise.resolve();

function stopWebcamPreview() {
  stopWebcamTracks(webcamPreviewStream);
  webcamPreviewStream = null;
  if (webcamPreviewRef.value) webcamPreviewRef.value.srcObject = null;
}

async function refreshWebcams() {
  await webcamOpenChain;
  stopWebcamPreview();
  webcamLoading.value = true;
  webcamListError.value = "";
  try {
    const cams = await listVideoInputs();
    webcamDevices.value = cams.map((cam, index) => ({
      id: cam.deviceId,
      label: cam.label || `Camera ${index + 1}`,
    }));
    if (!cams.length) {
      webcamListError.value = "No webcam was found on this computer.";
    }
  } catch (err) {
    webcamListError.value = webcamErrorMessage(err);
  } finally {
    webcamLoading.value = false;
  }
}

function startWebcamPreview(): Promise<void> {
  const gen = ++webcamPreviewGen;
  webcamPreviewError.value = "";
  const run = webcamOpenChain.then(async () => {
    if (gen !== webcamPreviewGen) return;
    stopWebcamPreview();
    webcamPreviewError.value = "";
    const chosen = store.webcamDeviceId;
    try {
      const media = await openVideoStream(null, chosen || undefined, !chosen);
      if (gen !== webcamPreviewGen) {
        stopWebcamTracks(media);
        return;
      }
      webcamPreviewStream = media;
      await nextTick();
      const el = webcamPreviewRef.value;
      if (!el || gen !== webcamPreviewGen) {
        stopWebcamTracks(media);
        webcamPreviewStream = null;
        return;
      }
      el.srcObject = media;
      el.muted = true;
      await el.play().catch(() => {});
    } catch (err) {
      if (gen !== webcamPreviewGen) return;
      webcamPreviewError.value = webcamErrorMessage(err);
    }
  });
  webcamOpenChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function onRefreshWebcams() {
  await refreshWebcams();
  await startWebcamPreview();
}

function onWebcamChange(event: Event) {
  const id = (event.target as HTMLSelectElement).value;
  const found = webcamDevices.value.find((device) => device.id === id);
  store.setWebcamDevice(id, found?.label || "");
  void startWebcamPreview();
}

function toggleWebcamMirror(event: Event) {
  store.setMirror((event.target as HTMLInputElement).checked);
}

watch(showWebcamModal, (open) => {
  if (!open) {
    stopWebcamPreview();
    return;
  }
  void (async () => {
    await refreshWebcams();
    await startWebcamPreview();
  })();
});

function togglePaymentEnabled(e: Event) {
  store.setPaymentEnabled((e.target as HTMLInputElement).checked);
}

// ── Payment middleware status ──────────────────────────────────────
// The middleware is a SEPARATE Windows program, so its own window can't
// be drawn inside this page. What staff actually need is proof the link
// is alive — that's what this panel shows.
const bridge = ref<PaymentBridgeStatus | null>(null);
const launchMsg = ref("");
let unsubscribeBridge: (() => void) | null = null;

const bridgeState = computed(() => {
  const b = bridge.value;
  if (!b) return { label: "Checking…", tone: "idle" };
  if (b.error) return { label: "Blocked", tone: "bad" };
  if (!b.listening) return { label: "Not running", tone: "bad" };
  if (b.signalCount > 0) return { label: "Connected", tone: "good" };
  return { label: "Ready — waiting for first payment", tone: "warn" };
});

// One-line current values for the settings list.
const FRAME_LABELS: Record<CameraFrameStyle, string> = {
  wooden: "Wooden",
  blur: "Blur",
  color: "Solid color",
  svg: "Custom image",
  none: "No border",
};

const summary = computed(() => {
  const activeFilters = store.filters.filter((f) => f.isActive).length;
  const copies = store.printCopies;
  return {
    payment: store.paymentEnabled
      ? "Guests pay before shooting"
      : "Free — payment screen skipped",
    countdowns: `Shoot ${store.shootingFirstCountdownSeconds}s · Print ${store.printingCountdownSeconds}s · QR ${
      store.qrAutoAdvanceEnabled ? `${store.qrCountdownSeconds}s` : "off"
    }`,
    templates: `${store.activeTemplates.length} of ${store.templates.length} active`,
    retakes: store.retakesPerSession
      ? `${store.retakesPerSession} per session · ${store.retakeCountdownSeconds}s countdown`
      : "Off — no retakes",
    filters: `${activeFilters} of ${store.filters.length} on`,
    logo: store.customLogoUrl ? "Custom logo" : "Default logo",
    titleBg: store.titleBackgroundUrl
      ? store.titleBackgroundType === "video"
        ? "Custom video"
        : "Custom image"
      : "Default",
    paymentBg: store.paymentBackgroundUrl ? "Custom background" : "Film strips",
    paymentQr: store.paymentQrUrl ? "QR uploaded" : "Not set — shows the amount",
    frame: FRAME_LABELS[cameraFrameStyle.value] ?? "Wooden",
    camera: store.cameraDetectionEnabled ? "Canon, then webcam" : "Webcam only",
    webcam: store.webcamDeviceLabel || "System default",
    printer: `${store.primaryPrinterName || "System default"}${
      store.secondaryPrinterName ? ` + ${store.secondaryPrinterName}` : ""
    } · ${copies} ${copies === 1 ? "copy" : "copies"}`,
    pin: `${store.adminPin.length}-digit PIN`,
  };
});

const middlewareSummary = computed(() => {
  const b = bridge.value;
  if (!b) return "Checking connection…";
  const port = b.port ? `127.0.0.1:${b.port}` : "Not listening";
  const n = b.signalCount ?? 0;
  return `${port} · ${n} payment${n === 1 ? "" : "s"}`;
});

function formatSignalTime(ts: number | null) {
  if (!ts) return "—";
  return new Date(ts).toLocaleString();
}

async function launchMiddleware() {
  launchMsg.value = "";
  const res = await window.electronAPI?.launchMiddleware?.();
  if (!res) return;
  launchMsg.value = res.success
    ? `Started: ${res.path}`
    : res.error || "Could not start the middleware.";
  if (res.success) setTimeout(() => void startMiddlewareView(), 2500);
}

// ── Live view of the middleware's own window ───────────────────────
// Streams the real window into the page. It is a VIEW: Windows does not
// let one program host another's window, so clicks are not forwarded —
// "Open controls" brings the real window forward to interact with.
const middlewareVideo = ref<HTMLVideoElement | null>(null);
const middlewareStream = ref<MediaStream | null>(null);
const middlewareViewError = ref("");
const middlewareWindowName = ref("");

async function startMiddlewareView() {
  middlewareViewError.value = "";
  try {
    const list = await window.electronAPI?.listMiddlewareWindows?.();
    const match = list?.matches?.[0];
    if (!match) {
      middlewareViewError.value =
        "Middleware window not found. Start it with “Open middleware app”, then try again.";
      return;
    }
    middlewareWindowName.value = match.name;
    stopMiddlewareView();
    // Main routes this at the middleware window (see
    // setDisplayMediaRequestHandler) so no picker appears.
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: false,
    });
    middlewareStream.value = stream;
    await nextTick();
    if (middlewareVideo.value) {
      middlewareVideo.value.srcObject = stream;
      await middlewareVideo.value.play().catch(() => {});
    }
  } catch (e) {
    middlewareViewError.value =
      e instanceof Error ? e.message : "Could not open the live view.";
  }
}

function stopMiddlewareView() {
  middlewareStream.value?.getTracks().forEach((t) => t.stop());
  middlewareStream.value = null;
  if (middlewareVideo.value) middlewareVideo.value.srcObject = null;
}

async function focusMiddleware() {
  const res = await window.electronAPI?.focusMiddlewareWindow?.();
  if (res && !res.success) middlewareViewError.value = res.error || "Could not focus the window.";
}

onMounted(async () => {
  bridge.value = (await window.electronAPI?.getPaymentBridgeStatus?.()) ?? null;
  unsubscribeBridge =
    window.electronAPI?.onPaymentBridgeStatus?.((s) => {
      bridge.value = s;
    }) ?? null;
});

onUnmounted(() => {
  unsubscribeBridge?.();
  unsubscribeBridge = null;
  stopWebcamPreview();
  // Never leave a screen-capture stream running behind the admin panel.
  stopMiddlewareView();
});

// Printer settings
interface PrinterInfo { name: string; displayName: string; isDefault: boolean; status: number; }
const availablePrinters = ref<PrinterInfo[]>([]);
const printerLoading = ref(false);
const printerError = ref("");

async function loadPrinters() {
  if (!window.electronAPI?.getPrinters) return;
  printerLoading.value = true;
  printerError.value = "";
  try {
    const result = await window.electronAPI.getPrinters();
    if (result.success) {
      availablePrinters.value = result.printers;
    } else {
      printerError.value = result.error || "Could not load printers";
    }
  } catch (e: unknown) {
    printerError.value = e instanceof Error ? e.message : "Error loading printers";
  } finally {
    printerLoading.value = false;
  }
}

function openPrinterModal() {
  showPrinterModal.value = true;
  loadPrinters();
}

function selectPrimaryPrinter(name: string) {
  store.setPrimaryPrinter(name);
}

function selectSecondaryPrinter(name: string) {
  store.setSecondaryPrinter(name);
}

/** @deprecated — use selectPrimaryPrinter */
function selectPrinter(name: string) {
  selectPrimaryPrinter(name);
}

function updateCopies(e: Event) {
  const val = parseInt((e.target as HTMLInputElement).value, 10);
  if (!isNaN(val)) store.setPrintCopies(val);
}

function onPrimaryPrinterChange(e: Event) {
  selectPrimaryPrinter((e.target as HTMLSelectElement).value);
}

function onSecondaryPrinterChange(e: Event) {
  selectSecondaryPrinter((e.target as HTMLSelectElement).value);
}

// Opens Windows Printing Preferences for the chosen slot's printer.
const openingPrinterProps = ref<"primary" | "secondary" | null>(null);
const openPrinterError = ref("");
async function configurePrinterSlot(slot: "primary" | "secondary") {
  if (!window.electronAPI?.openPrinterProperties) {
    openPrinterError.value = "Printer preferences not supported in this build.";
    return;
  }
  const name =
    slot === "secondary"
      ? store.secondaryPrinterName ||
        store.primaryPrinterName ||
        store.selectedPrinterName ||
        ""
      : store.primaryPrinterName || store.selectedPrinterName || "";
  openingPrinterProps.value = slot;
  openPrinterError.value = "";
  try {
    const res = await window.electronAPI.openPrinterProperties(name);
    if (!res.success) {
      openPrinterError.value =
        res.error || "Could not open printer preferences.";
    }
  } catch (e) {
    openPrinterError.value =
      e instanceof Error ? e.message : "Error opening printer preferences.";
  } finally {
    openingPrinterProps.value = null;
  }
}

// Customize: logo and title screen background
const logoInputRef = ref<HTMLInputElement | null>(null);
const titleBgImageInputRef = ref<HTMLInputElement | null>(null);
const titleBgVideoInputRef = ref<HTMLInputElement | null>(null);
const titleBgMediaChoice = ref<"image" | "video">("image");

function triggerLogoInput() {
  logoInputRef.value?.click();
}
function triggerTitleBgImageInput() {
  titleBgImageInputRef.value?.click();
}
function triggerTitleBgVideoInput() {
  titleBgVideoInputRef.value?.click();
}

function onLogoChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file || !file.type.startsWith("image/")) return;
  const reader = new FileReader();
  reader.onload = () => {
    store.setCustomLogo(reader.result as string);
  };
  reader.readAsDataURL(file);
  input.value = "";
}
async function clearLogo() {
  const ok = await confirmDelete({
    title: "Remove logo?",
    message: "Remove the custom logo? The default logo will be used instead.",
    confirmLabel: "Remove",
  });
  if (!ok) return;
  store.clearCustomLogo();
}

const paymentQrInputRef = ref<HTMLInputElement | null>(null);
function triggerPaymentQrInput() {
  paymentQrInputRef.value?.click();
}
function onPaymentQrChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file || !file.type.startsWith("image/")) return;
  const reader = new FileReader();
  reader.onload = () => {
    store.setPaymentQr(reader.result as string);
  };
  reader.readAsDataURL(file);
  input.value = "";
}
async function clearPaymentQr() {
  const ok = await confirmDelete({
    title: "Remove payment QR?",
    message: "Remove the payment QR image?",
    confirmLabel: "Remove",
  });
  if (!ok) return;
  store.clearPaymentQr();
}

function updateLogoScale(e: Event) {
  store.setTitleLogoScale(parseFloat((e.target as HTMLInputElement).value));
}
function updateQrScale(e: Event) {
  store.setPaymentQrScale(parseFloat((e.target as HTMLInputElement).value));
}
function updateStartBtnScale(e: Event) {
  store.setStartButtonScale(parseFloat((e.target as HTMLInputElement).value));
}

// Shown when an upload is rejected or fails, so a bad file isn't a
// silent no-op (the old handlers just `return`ed).
const titleBgError = ref("");
const titleBgBusy = ref(false);

async function handleTitleBgFile(kind: "image" | "video", event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = ""; // let the same file be re-picked after an error
  titleBgError.value = "";
  if (!file) return;

  // Some systems report .mov as an empty type; fall back to extension.
  const looksRight =
    file.type.startsWith(`${kind}/`) ||
    (kind === "video" && /\.(mp4|webm|ogg|ogv|mov|m4v)$/i.test(file.name)) ||
    (kind === "image" && /\.(png|jpe?g|webp|gif|svg)$/i.test(file.name));
  if (!looksRight) {
    titleBgError.value = `That file doesn't look like ${kind === "video" ? "a video" : "an image"} (${file.name}).`;
    return;
  }

  titleBgBusy.value = true;
  try {
    const ok = await store.setTitleBackgroundFile(kind, file);
    if (!ok) titleBgError.value = "Couldn't save the background. Check the app log for details.";
  } catch (e) {
    console.error("[Settings] Title background upload failed:", e);
    titleBgError.value = e instanceof Error ? e.message : "Upload failed.";
  } finally {
    titleBgBusy.value = false;
  }
}

const onTitleBgImageChange = (e: Event) => handleTitleBgFile("image", e);
const onTitleBgVideoChange = (e: Event) => handleTitleBgFile("video", e);

// ── Payment screen background (same mechanism, 'payment' slot) ──────
const showPaymentBgModal = ref(false);
const paymentBgVideoInputRef = ref<HTMLInputElement | null>(null);
const paymentBgError = ref("");
const paymentBgBusy = ref(false);

function triggerPaymentBgInput() {
  paymentBgVideoInputRef.value?.click();
}

async function onPaymentBgChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  paymentBgError.value = "";
  if (!file) return;
  const isVideo =
    file.type.startsWith("video/") || /\.(mp4|webm|ogv|mov|m4v)$/i.test(file.name);
  const isImage =
    file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif)$/i.test(file.name);
  if (!isVideo && !isImage) {
    paymentBgError.value = `That file isn't a video or image (${file.name}).`;
    return;
  }
  paymentBgBusy.value = true;
  try {
    const ok = await store.setPaymentBackgroundFile(isVideo ? "video" : "image", file);
    if (!ok) paymentBgError.value = "Couldn't save the background. Check the app log.";
  } catch (e) {
    console.error("[Settings] Payment background upload failed:", e);
    paymentBgError.value = e instanceof Error ? e.message : "Upload failed.";
  } finally {
    paymentBgBusy.value = false;
  }
}

async function clearPaymentBackground() {
  const ok = await confirmDelete({
    title: "Remove payment background?",
    message:
      "Remove the payment screen background? The default background will be used instead.",
    confirmLabel: "Remove",
  });
  if (!ok) return;
  store.clearPaymentBackground();
}
async function clearTitleBackground() {
  const ok = await confirmDelete({
    title: "Remove title background?",
    message:
      "Remove the title screen background? The default background will be used instead.",
    confirmLabel: "Remove",
  });
  if (!ok) return;
  store.clearTitleBackground();
}

watch(showTitleBgModal, (open) => {
  if (open) {
    titleBgMediaChoice.value = store.titleBackgroundType === "video" ? "video" : "image";
  }
});

// Custom fonts
const displayFontInputRef = ref<HTMLInputElement | null>(null);
const bodyFontInputRef = ref<HTMLInputElement | null>(null);
const libraryFontInputRef = ref<HTMLInputElement | null>(null);
const fontLibraryError = ref("");
const FONT_ACCEPT = FONT_FILE_ACCEPT;

function triggerDisplayFontInput() {
  displayFontInputRef.value?.click();
}
function triggerBodyFontInput() {
  bodyFontInputRef.value?.click();
}
function onDisplayFontChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  if (!isFontFile(file)) return;
  const reader = new FileReader();
  reader.onload = () => {
    store.setCustomDisplayFont(reader.result as string);
  };
  reader.readAsDataURL(file);
  input.value = "";
}
function onBodyFontChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  if (!isFontFile(file)) return;
  const reader = new FileReader();
  reader.onload = () => {
    store.setCustomBodyFont(reader.result as string);
  };
  reader.readAsDataURL(file);
  input.value = "";
}

function triggerLibraryFontInput() {
  fontLibraryError.value = "";
  libraryFontInputRef.value?.click();
}

function onLibraryFontChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file || !isFontFile(file)) return;
  const reader = new FileReader();
  reader.onload = () => {
    const font = store.addImportedFont(file.name, reader.result as string);
    fontLibraryError.value = font
      ? ""
      : "Could not save this font. It may be too large for local storage.";
  };
  reader.readAsDataURL(file);
}

async function clearCustomDisplayFont() {
  const ok = await confirmDelete({
    title: "Remove display font?",
    message: "Remove the custom display font? The default font will be used instead.",
    confirmLabel: "Remove",
  });
  if (!ok) return;
  store.clearCustomDisplayFont();
}

async function clearCustomBodyFont() {
  const ok = await confirmDelete({
    title: "Remove body font?",
    message: "Remove the custom body font? The default font will be used instead.",
    confirmLabel: "Remove",
  });
  if (!ok) return;
  store.clearCustomBodyFont();
}

async function removeImportedFont(font: { id: string; family: string }) {
  const ok = await confirmDelete({
    title: "Remove font?",
    message: `Remove “${font.family}”? Text using it will fall back to a default font.`,
    confirmLabel: "Remove",
  });
  if (!ok) return;
  store.removeImportedFont(font.id);
}

// Filters (camera): add via .cube LUT or Lightroom .xmp; toggle On/Off per filter
async function removeFilter(id: string) {
  const name = store.filters.find((f) => f.id === id)?.name ?? "this filter";
  const ok = await confirmDelete({
    title: "Delete filter?",
    message: `Delete “${name}”? This cannot be undone.`,
  });
  if (!ok) return;
  store.removeFilter(id);
}

/**
 * Colour overlay — a Photoshop fill layer in effect: pick a colour, a blend
 * mode and an opacity, and it composites over the photo. Switching it on
 * seeds a sensible default so the operator sees something immediately
 * rather than a no-op at 0%.
 */
function toggleFilterOverlay(f: CameraFilter, event: Event) {
  const on = (event.target as HTMLInputElement).checked;
  store.setFilterOverlay(f.id, on ? { ...store.DEFAULT_OVERLAY } : null);
}

function updateOverlay(f: CameraFilter, patch: Partial<FilterOverlay>) {
  if (!f.overlay) return;
  store.setFilterOverlay(f.id, { ...f.overlay, ...patch });
}

const FILTER_MEDIA_ACCEPT =
  ".png,.jpg,.jpeg,.webp,.gif,.mp4,.mov,.m4v,.webm,video/mp4,video/quicktime,video/webm";
const filterMediaInputRef = ref<HTMLInputElement | null>(null);
const filterMediaError = ref("");
const filterMediaBusy = ref(false);

const editingOverlayRows = computed<MediaOverlayRow[]>(() => {
  const f = editingFilter.value;
  if (!f) return [];
  return filterMediaOverlays(f).map((layer) => ({
    id: layer.id,
    name: layer.mediaName,
    blendMode: layer.blendMode,
    opacity: layer.opacity,
    kind: store.overlayMediaFor(f.id, layer.id)?.type ?? layer.mediaType,
    previewUrl: store.overlayMediaFor(f.id, layer.id)?.url ?? null,
  }));
});

function triggerFilterMediaUpload() {
  if (filterMediaBusy.value) return;
  filterMediaInputRef.value?.click();
}

function onFilterMediaVideoError() {
  filterMediaError.value =
    "This MOV won't play in the booth. Export H.264 (not ProRes/Animation) as MP4 or MOV and try again.";
}

async function onFilterMediaChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = [...(input.files ?? [])];
  input.value = "";
  filterMediaError.value = "";
  const f = editingFilter.value;
  if (!files.length || !f) return;
  filterMediaBusy.value = true;
  try {
    for (const file of files) {
      const looksRight =
        file.type.startsWith("image/") ||
        file.type.startsWith("video/") ||
        /\.(png|jpe?g|webp|gif|mp4|mov|m4v|webm)$/i.test(file.name);
      if (!looksRight) {
        filterMediaError.value = `Use a PNG, JPEG, MP4, or MOV file (${file.name}).`;
        continue;
      }
      const ok = await store.addFilterMediaOverlayFile(f.id, file);
      if (!ok) filterMediaError.value = `Couldn't save ${file.name}.`;
    }
  } catch (e) {
    console.error("[Settings] Filter overlay media upload failed:", e);
    filterMediaError.value = e instanceof Error ? e.message : "Upload failed.";
  } finally {
    filterMediaBusy.value = false;
  }
}

function updateMediaOverlay(
  f: CameraFilter,
  overlayId: string,
  patch: Partial<FilterMediaOverlay>,
) {
  store.updateFilterMediaOverlay(f.id, overlayId, patch);
}

async function removeFilterMedia(f: CameraFilter | null, overlayId: string, name: string) {
  if (!f) return;
  const ok = await confirmDelete({
    title: "Delete overlay?",
    message: `Delete “${name}” from “${f.name}”?`,
    confirmLabel: "Delete",
  });
  if (!ok) return;
  filterMediaError.value = "";
  void store.removeFilterMediaOverlay(f.id, overlayId);
}

async function removeAllFilterMedia(f: CameraFilter | null) {
  if (!f) return;
  const layers = filterMediaOverlays(f);
  if (!layers.length) return;
  const ok = await confirmDelete({
    title: "Delete all overlays?",
    message: `Delete all ${layers.length} overlays from “${f.name}”?`,
    confirmLabel: "Delete",
  });
  if (!ok) return;
  filterMediaError.value = "";
  void store.clearFilterMediaOverlay(f.id);
}
function toggleFilterActive(id: string) {
  store.toggleFilterActive(id);
}
function toggleFilterGrain(id: string, event: Event) {
  const checked = (event.target as HTMLInputElement).checked;
  store.setFilterGrain(id, checked);
}

const editingFilterId = ref("");
const filterPreviewMode = ref<"wide" | "full">("wide");
const filterPreviewRef = ref<{
  runTestShot: () => void;
  testShotBusy: boolean;
  canTestShot: boolean;
} | null>(null);
const editingFilter = computed(
  () =>
    store.filters.find((f) => f.id === editingFilterId.value) ??
    store.filters[0] ??
    null,
);
const editingAdj = computed(() =>
  editingFilter.value
    ? store.resolvedAdjustments(editingFilter.value)
    : store.DEFAULT_ADJUSTMENTS,
);

function exitFilterFullscreen() {
  filterPreviewMode.value = "wide";
}

function onFilterFullscreenKey(e: KeyboardEvent) {
  if (e.key !== "Escape") return;
  if (!showFiltersModal.value || filterPreviewMode.value !== "full") return;
  e.preventDefault();
  e.stopPropagation();
  exitFilterFullscreen();
}

watch(showFiltersModal, (open) => {
  if (open && store.filters[0] && !editingFilterId.value) {
    editingFilterId.value = store.filters[0].id;
  }
  if (!open) {
    filterMediaError.value = "";
    filterPreviewMode.value = "wide";
  }
});

watch(
  () => showFiltersModal.value && filterPreviewMode.value === "full",
  (active) => {
    if (active) {
      window.addEventListener("keydown", onFilterFullscreenKey, true);
    } else {
      window.removeEventListener("keydown", onFilterFullscreenKey, true);
    }
  },
);

onUnmounted(() => {
  window.removeEventListener("keydown", onFilterFullscreenKey, true);
});

watch(editingFilterId, () => {
  filterMediaError.value = "";
});

function selectFilterRow(id: string) {
  editingFilterId.value = id;
}

function renameFilter(id: string, event: Event) {
  const input = event.target as HTMLInputElement;
  const next = input.value.trim();
  const current = store.filters.find((f) => f.id === id);
  if (!next || store.filters.some((f) => f.id !== id && f.name.trim().toLowerCase() === next.toLowerCase())) {
    input.value = current?.name ?? "";
    return;
  }
  store.updateFilterName(id, next);
}

function updateAdjustment(key: keyof FilterAdjustments, value: number) {
  const f = editingFilter.value;
  if (!f) return;
  store.setFilterAdjustments(f.id, { [key]: value });
}

/** Clamp a typed number into the slider range (NaN → leave unchanged). */
function updateAdjustmentFromInput(
  key: keyof FilterAdjustments,
  raw: string,
  min: number,
  max: number,
) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return;
  const clamped = Math.min(max, Math.max(min, n));
  updateAdjustment(key, clamped);
}

function overlayFieldPatch(patch: MediaOverlayPatch): Partial<FilterMediaOverlay> {
  return {
    ...(patch.name !== undefined ? { mediaName: patch.name } : {}),
    ...(patch.blendMode !== undefined ? { blendMode: patch.blendMode } : {}),
    ...(patch.opacity !== undefined ? { opacity: patch.opacity } : {}),
  };
}

function onEditingOverlayUpdate(id: string, patch: MediaOverlayPatch) {
  const f = editingFilter.value;
  if (!f) return;
  updateMediaOverlay(f, id, overlayFieldPatch(patch));
}

function onEditingOverlayDelete(row: MediaOverlayRow) {
  void removeFilterMedia(editingFilter.value, row.id, row.name);
}

function adjPct(value: number, min: number, max: number) {
  return `${((value - min) / (max - min)) * 100}%`;
}

// Camera frame: style (wooden | color | svg), color picker, custom image upload
const cameraFrameSvgInputRef = ref<HTMLInputElement | null>(null);
const CAMERA_FRAME_OPTIONS: { value: CameraFrameStyle; label: string }[] = [
  { value: "wooden", label: "Wooden" },
  { value: "blur", label: "Blur (live feed as border)" },
  { value: "color", label: "Color" },
  { value: "svg", label: "Custom" },
  { value: "none", label: "No border" },
];
function triggerCameraFrameSvgInput() {
  cameraFrameSvgInputRef.value?.click();
}
function onCameraFrameSvgChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (
    !file ||
    (!file.type.startsWith("image/") && file.type !== "image/svg+xml")
  )
    return;
  const reader = new FileReader();
  reader.onload = () => {
    store.setCameraFrameSvgUrl(reader.result as string);
  };
  reader.readAsDataURL(file);
}
async function clearCameraFrameSvg() {
  const ok = await confirmDelete({
    title: "Remove camera frame?",
    message: "Remove the custom camera frame?",
    confirmLabel: "Remove",
  });
  if (!ok) return;
  store.setCameraFrameSvgUrl(null);
  if (cameraFrameSvgInputRef.value) cameraFrameSvgInputRef.value.value = "";
}

const filterCubeInputRef = ref<HTMLInputElement | null>(null);
const filterXmpInputRef = ref<HTMLInputElement | null>(null);
const filterLutInputRef = ref<HTMLInputElement | null>(null);
const newFilterName = ref("");
const newFilterActive = ref(true);
const newFilterGrain = ref(false);
const filterFormStatus = ref<"" | "idle" | "success" | "error">("idle");
const filterFormMessage = ref("");

function clearFilterFormStatus() {
  filterFormStatus.value = "idle";
  filterFormMessage.value = "";
}

function triggerCubeUpload() {
  clearFilterFormStatus();
  filterCubeInputRef.value?.click();
}

function triggerXmpUpload() {
  clearFilterFormStatus();
  filterXmpInputRef.value?.click();
}

function triggerLutUpload() {
  clearFilterFormStatus();
  filterLutInputRef.value?.click();
}

async function commitImportedFilter(
  name: string,
  cubeData: string,
  extras?: {
    adjustments?: FilterAdjustments;
    lrSpatial?: Parameters<typeof store.setFilterLrSpatial>[1];
    fromXmp?: boolean;
  },
) {
  parseCubeText(cubeData);
  if (store.filters.some((f) => f.name.trim().toLowerCase() === name.trim().toLowerCase())) {
    return;
  }
  const added = await store.addFilter(name, cubeData, newFilterActive.value);
  if (!added) return;
  if (extras?.fromXmp) {
    if (extras.adjustments) store.setFilterAdjustments(added.id, extras.adjustments);
    if (extras.lrSpatial) store.setFilterLrSpatial(added.id, extras.lrSpatial);
  } else {
    store.setFilterGrain(added.id, newFilterGrain.value);
  }
  filterFormStatus.value = "success";
  filterFormMessage.value = extras?.fromXmp
    ? `Added Lightroom look "${name}".`
    : `Added filter "${name}".`;
  newFilterName.value = "";
  newFilterActive.value = true;
  newFilterGrain.value = false;
}

function onFilterLutFileChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  const isCube = /\.cube$/i.test(file.name);
  const isXmp = /\.xmp$/i.test(file.name);
  if (!isCube && !isXmp) {
    filterFormStatus.value = "error";
    filterFormMessage.value =
      "Please upload a .cube LUT or a Lightroom .xmp preset.";
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const text = decodeXmpFile(reader.result as ArrayBuffer);
      if (isXmp) {
        const fallback = file.name.replace(/\.xmp$/i, "") || "Lightroom preset";
        const imported = importLightroomXmp(text, fallback);
        const name = newFilterName.value.trim() || imported.name || fallback;
        commitImportedFilter(name, imported.cubeData, {
          adjustments: imported.adjustments,
          lrSpatial: imported.spatial,
          fromXmp: true,
        });
        return;
      }
      const name =
        newFilterName.value.trim() ||
        file.name.replace(/\.cube$/i, "") ||
        "Custom LUT";
      commitImportedFilter(name, text);
    } catch (err) {
      filterFormStatus.value = "error";
      filterFormMessage.value =
        err instanceof Error ? err.message : "Failed to add filter.";
    }
  };
  reader.onerror = () => {
    filterFormStatus.value = "error";
    filterFormMessage.value = "Could not read file.";
  };
  reader.readAsArrayBuffer(file);
}

// ── Template uploads ────────────────────────────────────────────────
// Custom templates are user-defined: any rows × cols grid, on any of
// the printer's paper shapes, with an OPTIONAL frame image (a
// frameless grid renders fine on its own — see drawPhotosIntoArea in
// PrintingView.vue). Previously the rows/cols fields were hidden
// unless a frame image was uploaded, which meant a "just give me a
// custom grid" template couldn't actually be made — fixed below by
// always showing the grid fields and always deriving photoCount from
// them (rows × cols), instead of a separately-typed, easily-mismatched
// photo count.
const TEMPLATE_UPLOAD_ENABLED = true;

// Add template modal
const showAddTemplateModal = ref(false);

// ── Layout editor (LumaBooth-style direct placement of photo slots) ──
// Edits are held locally and only written to the store on Save, so
// Cancel genuinely discards — important because this changes what
// prints.
const layoutEditorTemplate = ref<Template | null>(null);
const layoutEditorCells = ref<TemplateCell[]>([]);
const layoutEditorIsNew = ref(false);
const layoutEditorPrice = ref(0);
const templateImportError = ref("");

function cloneTemplate(t: Template): Template {
  return JSON.parse(JSON.stringify(t)) as Template;
}

function fillAddTemplateForm(partial: {
  name?: string;
  paperSize?: PaperSize;
  paperWidthIn?: number;
  paperHeightIn?: number;
  price?: number;
  frameImageUrl?: string;
  sheetBackgroundUrl?: string;
  frameRows?: number;
  frameCols?: number;
  photoCount?: number;
  maxShots?: number;
  cellMargin?: number;
  cellGap?: number;
  cellZoom?: number;
  fitMode?: "cover" | "contain";
  cellOffsetX?: number;
  cellOffsetY?: number;
  thumbnailDefaultUrl?: string;
  thumbnailActiveUrl?: string;
  cells?: TemplateCell[];
  printerSlot?: TemplatePrinterSlot;
  mediaOverlays?: FilterMediaOverlay[];
  boothModes?: BoothMode[];
}) {
  if (partial.name !== undefined) newTemplateName.value = partial.name;
  if (partial.boothModes) newTemplateBoothModes.value = [...partial.boothModes];
  if (partial.paperSize) {
    applyPaperSizeToForm(
      partial.paperSize,
      partial.paperWidthIn,
      partial.paperHeightIn,
    );
  } else if (
    partial.paperWidthIn !== undefined ||
    partial.paperHeightIn !== undefined
  ) {
    if (partial.paperWidthIn !== undefined) {
      newTemplatePaperWidthIn.value = partial.paperWidthIn;
    }
    if (partial.paperHeightIn !== undefined) {
      newTemplatePaperHeightIn.value = partial.paperHeightIn;
    }
  }
  if (partial.price !== undefined) newTemplatePrice.value = partial.price;
  if (partial.frameImageUrl !== undefined) {
    newTemplateFrameImageUrl.value = partial.frameImageUrl;
  }
  if (partial.sheetBackgroundUrl !== undefined) {
    newTemplateBackgroundUrl.value = partial.sheetBackgroundUrl;
  }
  if (partial.mediaOverlays) {
    layoutMediaOverlays.value = partial.mediaOverlays.map((layer) => ({ ...layer }));
  }
  if (partial.frameRows) newTemplateFrameRows.value = partial.frameRows;
  if (partial.frameCols) newTemplateFrameCols.value = partial.frameCols;
  if (partial.photoCount) newTemplateShots.value = partial.photoCount;
  if (partial.maxShots) newTemplateMaxShots.value = partial.maxShots;
  if (partial.cellMargin !== undefined) newTemplateCellMargin.value = partial.cellMargin;
  if (partial.cellGap !== undefined) newTemplateCellGap.value = partial.cellGap;
  if (partial.cellZoom !== undefined) newTemplateCellZoom.value = partial.cellZoom;
  if (partial.fitMode) newTemplateFitMode.value = partial.fitMode;
  if (partial.cellOffsetX !== undefined) newTemplateOffsetX.value = partial.cellOffsetX;
  if (partial.cellOffsetY !== undefined) newTemplateOffsetY.value = partial.cellOffsetY;
  if (partial.thumbnailDefaultUrl !== undefined) {
    newTemplateThumbnailDefaultUrl.value = partial.thumbnailDefaultUrl;
  }
  if (partial.thumbnailActiveUrl !== undefined) {
    newTemplateThumbnailActiveUrl.value = partial.thumbnailActiveUrl;
  }
  if (partial.cells) newTemplateCells.value = JSON.parse(JSON.stringify(partial.cells));
  if (partial.printerSlot === "secondary") {
    newTemplatePrinterSlot.value = "secondary";
  } else if (partial.printerSlot !== undefined) {
    newTemplatePrinterSlot.value = "primary";
  }
}

function openLayoutEditor(t: Template) {
  openAddTemplateModal();
  addTemplateEditId.value = t.id;
  fillAddTemplateForm({
    name: t.name,
    paperSize: t.paperSize || "4x6-portrait",
    paperWidthIn: t.paperWidthIn,
    paperHeightIn: t.paperHeightIn,
    price: dashboardStore.priceByTemplateId[t.id] ?? 0,
    frameImageUrl: t.frameImageUrl || "",
    sheetBackgroundUrl: t.sheetBackgroundUrl || "",
    frameRows: t.frameRows || 2,
    frameCols: t.frameCols || 2,
    photoCount: t.photoCount,
    maxShots: t.maxShots ?? t.photoCount,
    cellMargin: t.cellMargin ?? 24,
    cellGap: t.cellGap ?? 24,
    cellZoom: t.cellZoom ?? 1,
    fitMode: t.fitMode || "contain",
    cellOffsetX: t.cellOffsetX ?? 0,
    cellOffsetY: t.cellOffsetY ?? 0,
    thumbnailDefaultUrl: t.thumbnailDefaultUrl || "",
    thumbnailActiveUrl: t.thumbnailActiveUrl || "",
    cells: t.cells || [],
    printerSlot: t.printerSlot === "secondary" ? "secondary" : "primary",
    mediaOverlays: t.mediaOverlays || [],
    boothModes: t.boothModes ?? [],
  });
}

function closeLayoutEditor() {
  layoutEditorTemplate.value = null;
  layoutEditorCells.value = [];
  layoutEditorIsNew.value = false;
  layoutEditorPrice.value = 0;
}

const templatePackageInputRef = ref<HTMLInputElement | null>(null);
const layoutPngInputRef = ref<HTMLInputElement | null>(null);

function triggerTemplatePackageImport() {
  templateImportError.value = "";
  templatePackageInputRef.value?.click();
}

function triggerLayoutPngImport() {
  templateImportError.value = "";
  layoutPngInputRef.value?.click();
}

async function exportTemplatePackage(t: Template) {
  templateImportError.value = "";
  // Including PNG on export — hidden for now
  // let frameImage: string | undefined;
  // try {
  //   frameImage = await embedImageAsDataUrl(t.frameImageUrl);
  // } catch {
  //   frameImage = undefined;
  // }
  const cells = t.cells ?? [];
  if (!cells.length) {
    templateImportError.value =
      "Nothing to export yet — edit the photo layout first.";
    return;
  }
  const payload = serializePhotoLayout({
    name: t.name,
    photoCount: t.photoCount,
    paperSize: t.paperSize,
    paperWidthIn: t.paperWidthIn,
    paperHeightIn: t.paperHeightIn,
    cells,
    // frameImage,
    layout: t.layout,
    frameRows: t.frameRows,
    frameCols: t.frameCols,
    cellMargin: t.cellMargin,
    cellGap: t.cellGap,
    cellZoom: t.cellZoom,
    fitMode: t.fitMode,
    cellOffsetX: t.cellOffsetX,
    cellOffsetY: t.cellOffsetY,
    // thumbnailDefault: await embedImageAsDataUrl(t.thumbnailDefaultUrl).catch(
    //   () => undefined,
    // ),
    // thumbnailActive: await embedImageAsDataUrl(t.thumbnailActiveUrl).catch(
    //   () => undefined,
    // ),
  });
  downloadPhotoLayoutFile(
    payload,
    `${layoutFileSlug(t.name || "photo-layout")}.photo-layout.json`,
  );
}

async function onTemplatePackageImport(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  templateImportError.value = "";
  try {
    const imported = parsePhotoLayoutDocumentJson(await file.text());
    const name =
      imported.name ||
      file.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ").trim() ||
      "Imported template";
    const photoCount = Math.max(
      1,
      imported.photoCount || imported.cells.length || 4,
    );
    const frameRows = Math.max(1, Math.min(8, imported.frameRows || 2));
    const frameCols = Math.max(1, Math.min(8, imported.frameCols || 2));
    const paperSize: PaperSize = isPaperSize(imported.paperSize)
      ? imported.paperSize
      : "4x6-portrait";
    openAddTemplateModal();
    fillAddTemplateForm({
      name,
      paperSize,
      paperWidthIn: imported.paperWidthIn,
      paperHeightIn: imported.paperHeightIn,
      // Including PNG on import — hidden for now
      // frameImageUrl: imported.frameImage || "",
      frameImageUrl: "",
      frameRows,
      frameCols,
      photoCount,
      cellMargin: imported.cellMargin,
      cellGap: imported.cellGap,
      cellZoom: imported.cellZoom,
      fitMode: imported.fitMode,
      cellOffsetX: imported.cellOffsetX,
      cellOffsetY: imported.cellOffsetY,
      // thumbnailDefaultUrl: imported.thumbnailDefault || "",
      // thumbnailActiveUrl: imported.thumbnailActive || "",
      thumbnailDefaultUrl: "",
      thumbnailActiveUrl: "",
      cells: imported.cells,
    });
  } catch (err) {
    templateImportError.value =
      err instanceof Error ? err.message : "Could not import that template.";
  }
}

async function onLayoutPngImport(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  if (!file.type.startsWith("image/") && !/\.(png|jpe?g|webp)$/i.test(file.name)) {
    templateImportError.value = "Choose a PNG or JPEG layout image.";
    return;
  }
  templateImportError.value = "";
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const dataUrl = String(reader.result || "");
      if (!dataUrl.startsWith("data:image/")) {
        templateImportError.value = "Could not read that layout image.";
        return;
      }
      const name =
        file.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ").trim() ||
        "New template";
      const draft = await draftTemplateFromLayoutPng(dataUrl, name);
      openAddTemplateModal();
      fillAddTemplateForm({
        name: draft.name,
        paperSize: draft.paperSize,
        frameImageUrl: draft.frameImageUrl,
        frameRows: draft.frameRows,
        frameCols: draft.frameCols,
        photoCount: draft.photoCount,
        cellMargin: draft.cellMargin,
        cellGap: draft.cellGap,
        fitMode: draft.fitMode,
        cells: draft.cells || [],
      });
    } catch (err) {
      templateImportError.value =
        err instanceof Error ? err.message : "Could not add that layout PNG.";
    }
  };
  reader.onerror = () => {
    templateImportError.value = "Could not read that layout image.";
  };
  reader.readAsDataURL(file);
}

async function saveLayoutEditor() {
  const t = layoutEditorTemplate.value;
  if (!t) return;
  const name = t.name.trim() || "New layout";
  const cells = stampCellShots(
    layoutEditorCells.value,
    templateShotCount({
      photoCount: t.photoCount,
      cells: layoutEditorCells.value,
      frameRows: t.frameRows,
      frameCols: t.frameCols,
    }),
  );
  const photoCount = templateShotCount({
    photoCount: t.photoCount,
    cells,
    frameRows: t.frameRows,
    frameCols: t.frameCols,
  });
  const paperSize = t.paperSize || "4x6-portrait";
  const layout: "vertical" | "horizontal" =
    paperOrientationOf(paperSize, t.paperWidthIn, t.paperHeightIn) ===
    "landscape"
      ? "horizontal"
      : "vertical";
  if (layoutEditorIsNew.value || !t.id) {
    const added = store.addTemplate({
      name,
      layout,
      photoCount,
      paperSize,
      paperWidthIn: paperSize === "custom" ? t.paperWidthIn : undefined,
      paperHeightIn: paperSize === "custom" ? t.paperHeightIn : undefined,
      frameImageUrl: t.frameImageUrl,
      cells: cells.length ? cells : undefined,
      fitMode: t.fitMode || "contain",
      cellMargin: t.cellMargin ?? 0,
      cellGap: t.cellGap ?? 0,
      cellZoom: t.cellZoom,
      cellOffsetX: t.cellOffsetX,
      cellOffsetY: t.cellOffsetY,
      thumbnailDefaultUrl: t.thumbnailDefaultUrl,
      thumbnailActiveUrl: t.thumbnailActiveUrl,
      isActive: true,
    });
    const price = Number(layoutEditorPrice.value);
    if (added && !Number.isNaN(price) && price >= 0) {
      dashboardStore.setPricePerTemplate(added.id, price);
    }
  } else {
    await store.updateTemplate(t.id, {
      name,
      photoCount,
      paperSize,
      paperWidthIn: paperSize === "custom" ? t.paperWidthIn : undefined,
      paperHeightIn: paperSize === "custom" ? t.paperHeightIn : undefined,
      frameImageUrl: t.frameImageUrl,
      cells: cells.length ? cells : undefined,
      layout,
    });
  }
  closeLayoutEditor();
}

/** Drops hand-placed slots, reverting to auto-detected windows. */
async function clearLayoutEditor() {
  const t = layoutEditorTemplate.value;
  if (!t) return;
  await store.setTemplateCells(t.id, null);
  closeLayoutEditor();
}
const newTemplateName = ref("");
const newTemplateFrameImageUrl = ref("");
const newTemplateBackgroundUrl = ref("");

type LayoutMediaDraft = FilterMediaOverlay & { previewUrl?: string };
const layoutMediaOverlays = ref<LayoutMediaDraft[]>([]);
const layoutMediaInputRef = ref<HTMLInputElement | null>(null);
const layoutMediaBusy = ref(false);
const layoutMediaError = ref("");
const pendingLayoutMediaFiles = new Map<string, File>();
const removedLayoutMediaIds = new Set<string>();

function resetLayoutMediaDrafts() {
  for (const layer of layoutMediaOverlays.value) {
    if (layer.previewUrl?.startsWith("blob:")) URL.revokeObjectURL(layer.previewUrl);
  }
  pendingLayoutMediaFiles.clear();
  removedLayoutMediaIds.clear();
  layoutMediaOverlays.value = [];
  layoutMediaError.value = "";
}

function layoutMediaPayload(): FilterMediaOverlay[] {
  return layoutMediaOverlays.value.map((layer) => ({
    id: layer.id,
    blendMode: layer.blendMode,
    opacity: layer.opacity,
    mediaType: layer.mediaType,
    mediaName: layer.mediaName.trim() || "overlay",
    ...(layer.src ? { src: layer.src } : {}),
  }));
}

async function flushLayoutMediaFiles(templateId: string) {
  for (const [overlayId, file] of pendingLayoutMediaFiles) {
    const ok = await store.saveLayoutOverlayFile(templateId, overlayId, file);
    if (!ok) layoutMediaError.value = `Couldn't save ${file.name}.`;
  }
  for (const overlayId of removedLayoutMediaIds) {
    await store.clearLayoutOverlayFile(templateId, overlayId);
  }
  pendingLayoutMediaFiles.clear();
  removedLayoutMediaIds.clear();
}

function layoutMediaPreview(layer: LayoutMediaDraft): string {
  if (layer.previewUrl) return layer.previewUrl;
  if (layer.src) return layer.src;
  const id = addTemplateEditId.value;
  if (!id) return "";
  return store.overlayMediaFor(store.layoutOverlayOwner(id), layer.id)?.url ?? "";
}

const layoutOverlayRows = computed<MediaOverlayRow[]>(() =>
  layoutMediaOverlays.value.map((layer) => ({
    id: layer.id,
    name: layer.mediaName,
    blendMode: layer.blendMode,
    opacity: layer.opacity,
    kind: layer.mediaType,
    previewUrl: layoutMediaPreview(layer) || null,
  })),
);

function onLayoutOverlayUpdate(id: string, patch: MediaOverlayPatch) {
  updateLayoutMedia(id, overlayFieldPatch(patch));
}

function onLayoutOverlayDelete(row: MediaOverlayRow) {
  const layer = layoutMediaOverlays.value.find((item) => item.id === row.id);
  if (layer) void removeLayoutMedia(layer);
}

function triggerLayoutMediaUpload() {
  if (layoutMediaBusy.value) return;
  layoutMediaInputRef.value?.click();
}

function readFileDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

async function onLayoutMediaChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = [...(input.files ?? [])];
  input.value = "";
  layoutMediaError.value = "";
  if (!files.length) return;
  layoutMediaBusy.value = true;
  try {
    for (const file of files) {
      const isVideo =
        file.type.startsWith("video/") ||
        /\.(mp4|mov|m4v|webm)$/i.test(file.name);
      const isImage =
        file.type.startsWith("image/") ||
        /\.(png|jpe?g|webp|gif)$/i.test(file.name);
      if (!isVideo && !isImage) {
        layoutMediaError.value = `Use a PNG, JPEG, MP4, or MOV file (${file.name}).`;
        continue;
      }
      const id = `ovl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      if (isVideo) {
        pendingLayoutMediaFiles.set(id, file);
        layoutMediaOverlays.value.push({
          id,
          blendMode: "normal",
          opacity: 1,
          mediaType: "video",
          mediaName: file.name,
          previewUrl: URL.createObjectURL(file),
        });
      } else {
        const src = await readFileDataUrl(file);
        layoutMediaOverlays.value.push({
          id,
          blendMode: "normal",
          opacity: 1,
          mediaType: "image",
          mediaName: file.name,
          src,
          previewUrl: src,
        });
      }
    }
  } catch (e) {
    layoutMediaError.value = e instanceof Error ? e.message : "Upload failed.";
  } finally {
    layoutMediaBusy.value = false;
  }
}

function updateLayoutMedia(id: string, patch: Partial<LayoutMediaDraft>) {
  layoutMediaOverlays.value = layoutMediaOverlays.value.map((layer) =>
    layer.id === id ? { ...layer, ...patch } : layer,
  );
}

function dropLayoutMediaDraft(layer: LayoutMediaDraft) {
  const pending = pendingLayoutMediaFiles.get(layer.id);
  if (pending) pendingLayoutMediaFiles.delete(layer.id);
  else removedLayoutMediaIds.add(layer.id);
  if (layer.previewUrl?.startsWith("blob:")) URL.revokeObjectURL(layer.previewUrl);
}

async function removeLayoutMedia(layer: LayoutMediaDraft) {
  const ok = await confirmDelete({
    title: "Delete overlay?",
    message: `Delete “${layer.mediaName}” from this layout?`,
    confirmLabel: "Delete",
  });
  if (!ok) return;
  dropLayoutMediaDraft(layer);
  layoutMediaOverlays.value = layoutMediaOverlays.value.filter(
    (item) => item.id !== layer.id,
  );
}

async function removeAllLayoutMedia() {
  const layers = [...layoutMediaOverlays.value];
  if (!layers.length) return;
  const ok = await confirmDelete({
    title: "Delete all overlays?",
    message: `Delete all ${layers.length} overlays from this layout?`,
    confirmLabel: "Delete",
  });
  if (!ok) return;
  for (const layer of layers) dropLayoutMediaDraft(layer);
  layoutMediaOverlays.value = [];
}
const newTemplateCells = ref<TemplateCell[]>([]);
const addTemplateEditId = ref<string | null>(null);
const frameImageInputRef = ref<HTMLInputElement | null>(null);

const newTemplateThumbnailDefaultUrl = ref("");
const newTemplateThumbnailActiveUrl = ref("");
const thumbnailDefaultInputRef = ref<HTMLInputElement | null>(null);
const thumbnailActiveInputRef = ref<HTMLInputElement | null>(null);
// Grid — the actual "how dynamic can it be" knobs. Always required now
// (no more empty = "let the frame image decide"): every template,
// framed or not, needs a defined rows×cols grid to render.
const newTemplateFrameRows = ref<number>(2);
const newTemplateFrameCols = ref<number>(2);
// How many photos the guest actually SHOOTS. May be fewer than the grid
// has cells, in which case the shots repeat across the sheet — e.g. a
// 4x3 grid with 4 shots prints "4 shots, 3 copies". 0/empty means "one
// shot per cell" (shots = rows x cols).
const newTemplateShots = ref<number | null>(null);
/** Polaroid session length. Guest shots follow this, not the cell count. */
const newTemplateMaxShots = ref(4);
const polaroidTemplate = computed(() =>
  newTemplateBoothModes.value.includes("polaroid"),
);
// How captures sit in each window. "contain" shows the whole photo
// (letterboxed); "cover" fills the window but crops. Defaults to
// contain so no one's face is silently cut off.
const newTemplateFitMode = ref<"cover" | "contain">("contain");
// Nudge the photo inside its window, as a % of the window. Lets the
// operator pick which part of a zoomed-in photo stays visible.
const newTemplateOffsetX = ref<number>(0);
const newTemplateOffsetY = ref<number>(0);
/** Offsets are a % of the window; beyond ±50 the photo leaves it. */
const clampOffset = (n: number) =>
  Math.max(-50, Math.min(50, Number.isFinite(n) ? n : 0));

/**
 * Shots the guest takes. Comes from the numbers painted on the layout
 * (the highest slot number). Not typed — a 1–12 sheet is 12 shots.
 */
const shotPlan = computed(() => {
  const rows = Math.max(1, Math.min(GRID_AXIS_MAX, newTemplateFrameRows.value || 1));
  const cols = Math.max(1, Math.min(GRID_AXIS_MAX, newTemplateFrameCols.value || 1));
  const gridCells = rows * cols;
  const placed = newTemplateCells.value.length;
  const shots = templateShotCount({
    photoCount:
      newTemplateShots.value != null && newTemplateShots.value > 0
        ? newTemplateShots.value
        : undefined,
    cells: newTemplateCells.value,
    frameRows: rows,
    frameCols: cols,
  });
  // Hand-placed slots define the sheet; only fall back to rows×cols when
  // the editor is still empty (otherwise a 1-slot layout looks like 4).
  const cells = placed > 0 ? placed : gridCells;
  const copies = shots > 0 ? cells / shots : 1;
  return { cells, shots, copies, even: Number.isInteger(copies) };
});
const newTemplatePaperSize = ref<PaperSize>("4x6-portrait");
const newTemplatePaperFamily = ref<PaperFamily>("4x6");
const newTemplatePaperOrientation = ref<PaperOrientation>("portrait");
const newTemplatePaperWidthIn = ref(4);
const newTemplatePaperHeightIn = ref(6);
const newTemplatePrinterSlot = ref<TemplatePrinterSlot>("primary");
/** Booth types offering this template; empty = every type. */
const newTemplateBoothModes = ref<BoothMode[]>([]);

function toggleTemplateBoothMode(mode: BoothMode | null) {
  if (!mode) {
    newTemplateBoothModes.value = [];
    return;
  }
  const picked = new Set(newTemplateBoothModes.value);
  if (picked.has(mode)) picked.delete(mode);
  else picked.add(mode);
  const next = BOOTH_MODES.map((m) => m.id).filter((id) => picked.has(id));
  newTemplateBoothModes.value = next.length === BOOTH_MODES.length ? [] : next;
  if (
    newTemplateBoothModes.value.length === 1 &&
    newTemplateBoothModes.value[0] === "newspaper" &&
    newTemplatePaperFamily.value !== "a3"
  ) {
    applyPaperSizeToForm(NEWSPAPER_PAPER_SIZE);
  }
}

function templateBoothLabel(t: Pick<Template, "boothModes">): string {
  const modes = t.boothModes ?? [];
  if (!modes.length) return "Enclose";
  return modes.map((m) => boothModeShort(m)).join(", ");
}

const templatePaperNote = computed((): { text: string; warn: boolean } | null => {
  const newspaperOnly =
    newTemplateBoothModes.value.length === 1 &&
    newTemplateBoothModes.value[0] === "newspaper";
  if (newTemplatePaperFamily.value === "a3") {
    return {
      text: "Prints on A3 — choose the A3 printer under Print on and load A3 paper.",
      warn: false,
    };
  }
  if (newspaperOnly) {
    return { text: "Newspaper templates print on A3. Pick A3 as the size.", warn: true };
  }
  return null;
});

const templateBoothHint = computed(() => {
  const modes = newTemplateBoothModes.value;
  if (!modes.length) return "Guests see it on the enclose booth. Tag Receipt, Newspaper, or Polaroid to show it there.";
  const names = modes.map((m) => boothModeShort(m));
  const list =
    names.length > 1
      ? `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`
      : names[0];
  return `Guests only see it when the booth runs as ${list}.`;
});

function applyPaperSizeToForm(
  size: PaperSize,
  widthIn?: number,
  heightIn?: number,
) {
  newTemplatePaperSize.value = size;
  newTemplatePaperFamily.value = paperFamilyOf(size);
  newTemplatePaperOrientation.value = paperOrientationOf(
    size,
    widthIn,
    heightIn,
  );
  if (size === "custom") {
    newTemplatePaperWidthIn.value = widthIn ?? 4;
    newTemplatePaperHeightIn.value = heightIn ?? 6;
  } else {
    const spec = getPaperSizePx(size);
    newTemplatePaperWidthIn.value = spec.inchesWide;
    newTemplatePaperHeightIn.value = spec.inchesTall;
  }
}

function selectPaperFamily(family: PaperFamily) {
  newTemplatePaperFamily.value = family;
  if (family === "2x6") {
    newTemplatePaperOrientation.value = "portrait";
  }
  if (family === "custom") {
    newTemplatePaperSize.value = "custom";
    return;
  }
  const size = paperSizeFromFamily(family, newTemplatePaperOrientation.value);
  applyPaperSizeToForm(size);
}

function selectPaperOrientation(orientation: PaperOrientation) {
  if (newTemplatePaperFamily.value === "2x6") return;
  newTemplatePaperOrientation.value = orientation;
  if (newTemplatePaperFamily.value === "custom") {
    const w = newTemplatePaperWidthIn.value;
    const h = newTemplatePaperHeightIn.value;
    const isLandscape = w >= h;
    if (orientation === "landscape" && !isLandscape) {
      newTemplatePaperWidthIn.value = h;
      newTemplatePaperHeightIn.value = w;
    } else if (orientation === "portrait" && isLandscape) {
      newTemplatePaperWidthIn.value = h;
      newTemplatePaperHeightIn.value = w;
    }
    newTemplatePaperSize.value = "custom";
    return;
  }
  const size = paperSizeFromFamily(
    newTemplatePaperFamily.value,
    orientation,
  );
  applyPaperSizeToForm(size);
}

function onCustomSizeInput() {
  newTemplatePaperFamily.value = "custom";
  newTemplatePaperSize.value = "custom";
  const w = Number(newTemplatePaperWidthIn.value);
  const h = Number(newTemplatePaperHeightIn.value);
  if (!Number.isFinite(w) || !Number.isFinite(h)) return;
  newTemplatePaperWidthIn.value = Math.min(24, Math.max(0.5, w));
  newTemplatePaperHeightIn.value = Math.min(24, Math.max(0.5, h));
  newTemplatePaperOrientation.value =
    newTemplatePaperWidthIn.value >= newTemplatePaperHeightIn.value
      ? "landscape"
      : "portrait";
}

const currentTemplatePaperSpec = computed(() =>
  resolveTemplatePaper({
    paperSize: newTemplatePaperSize.value,
    paperWidthIn: newTemplatePaperWidthIn.value,
    paperHeightIn: newTemplatePaperHeightIn.value,
  }),
);
const newTemplateCellMargin = ref<number>(24);
const newTemplateCellGap = ref<number>(24);
const newTemplateCellZoom = ref<number>(1);
/** -1 means Zoom, Across, and Down still apply to every slot that has no value of its own. */
const slotZoomState = ref({ index: -1, zoom: 1, offsetX: 0, offsetY: 0 });
const layoutEditorRef = ref<{
  setSelectedZoom: (zoom: number) => void;
  setSelectedOffset: (axis: "x" | "y", value: number) => void;
  beginZoomUndo: () => void;
  endZoomUndo: () => void;
} | null>(null);

const templateZoomValue = computed(() =>
  slotZoomState.value.index >= 0
    ? slotZoomState.value.zoom
    : newTemplateCellZoom.value,
);

const templateZoomLabel = computed(() =>
  slotZoomState.value.index >= 0
    ? `Slot ${slotZoomState.value.index + 1} zoom (${templateZoomValue.value.toFixed(2)}×)`
    : `Zoom all (${newTemplateCellZoom.value.toFixed(2)}×)`,
);

const templateOffsetXValue = computed(() =>
  slotZoomState.value.index >= 0
    ? slotZoomState.value.offsetX
    : newTemplateOffsetX.value,
);
const templateOffsetYValue = computed(() =>
  slotZoomState.value.index >= 0
    ? slotZoomState.value.offsetY
    : newTemplateOffsetY.value,
);

const templateAcrossLabel = computed(() =>
  slotZoomState.value.index >= 0
    ? `Slot ${slotZoomState.value.index + 1} across ${templateOffsetXValue.value}%`
    : `Across all ${newTemplateOffsetX.value}%`,
);
const templateDownLabel = computed(() =>
  slotZoomState.value.index >= 0
    ? `Slot ${slotZoomState.value.index + 1} down ${templateOffsetYValue.value}%`
    : `Down all ${newTemplateOffsetY.value}%`,
);

function onSlotZoomState(state: {
  index: number;
  zoom: number;
  offsetX: number;
  offsetY: number;
}) {
  slotZoomState.value = state;
}

function onTemplateZoomPointerDown() {
  if (slotZoomState.value.index >= 0) layoutEditorRef.value?.beginZoomUndo();
}

function onTemplateZoomPointerUp() {
  if (slotZoomState.value.index >= 0) layoutEditorRef.value?.endZoomUndo();
}

function onTemplateZoomInput(event: Event) {
  const value = Number((event.target as HTMLInputElement).value);
  if (!Number.isFinite(value)) return;
  if (slotZoomState.value.index >= 0) {
    slotZoomState.value = { ...slotZoomState.value, zoom: value };
    layoutEditorRef.value?.setSelectedZoom(value);
    return;
  }
  newTemplateCellZoom.value = value;
}

function onTemplateOffsetInput(axis: "x" | "y", event: Event) {
  const value = Number((event.target as HTMLInputElement).value);
  if (!Number.isFinite(value)) return;
  if (slotZoomState.value.index >= 0) {
    slotZoomState.value = {
      ...slotZoomState.value,
      ...(axis === "x" ? { offsetX: value } : { offsetY: value }),
    };
    layoutEditorRef.value?.setSelectedOffset(axis, value);
    return;
  }
  if (axis === "x") newTemplateOffsetX.value = value;
  else newTemplateOffsetY.value = value;
}
const newTemplatePrice = ref<number>(0);

// ── Live preview canvas (the "sandbox, brought into the form") ──────
// Renders the ACTUAL sheet size + grid + (optional) frame image, with
// a sample photo cover-fit into every cell using the exact same math
// PrintingView.vue uses at print time (see drawCoverFitCell below,
// copied from its drawPhotosIntoArea/frame-path logic) — so what the
// admin sees here is what will really print, not an approximation.
// A generated placeholder stands in until/unless the admin uploads a
// real sample photo to preview against.
const templatePreviewCanvasRef = ref<HTMLCanvasElement | null>(null);
const newTemplatePreviewPhotoUrl = ref("");
const previewPhotoInputRef = ref<HTMLInputElement | null>(null);
let placeholderCanvasEl: HTMLCanvasElement | null = null;

function getPlaceholderSampleImage(): HTMLCanvasElement {
  if (placeholderCanvasEl) return placeholderCanvasEl;
  const c = document.createElement("canvas");
  c.width = 900;
  c.height = 600; // 3:2 — matches the camera's actual capture aspect
  const cx = c.getContext("2d")!;
  const grad = cx.createLinearGradient(0, 0, 900, 600);
  grad.addColorStop(0, "#d8c8b0");
  grad.addColorStop(1, "#b0a184");
  cx.fillStyle = grad;
  cx.fillRect(0, 0, 900, 600);
  cx.fillStyle = "rgba(75,44,31,0.35)";
  cx.beginPath();
  cx.ellipse(450, 250, 110, 140, 0, 0, Math.PI * 2);
  cx.fill();
  cx.fillRect(330, 370, 240, 230);
  cx.fillStyle = "rgba(75,44,31,0.55)";
  cx.font = "bold 42px sans-serif";
  cx.textAlign = "center";
  cx.fillText("SAMPLE PHOTO", 450, 560);
  placeholderCanvasEl = c;
  return c;
}

function loadImageEl(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

// Mirrors PrintingView.vue's cover-fit-into-cell math exactly (see
// drawPhotosIntoArea) — same centring, same zoom application, same
// clip — so this preview is a true WYSIWYG of what prints.
function drawCoverFitCell(
  ctx: CanvasRenderingContext2D,
  img: CanvasImageSource & { naturalWidth?: number; naturalHeight?: number; width?: number; height?: number },
  cellX: number,
  cellY: number,
  cellW: number,
  cellH: number,
  zoom: number,
) {
  const iw = img.naturalWidth || img.width || 1;
  const ih = img.naturalHeight || img.height || 1;
  const imgAspect = iw / ih;
  const cAspect = cellW / cellH;
  // Mirrors PrintingView exactly, including fit mode and offset —
  // otherwise the admin's WYSIWYG would promise a different result from
  // the print.
  const fit = newTemplateFitMode.value;
  let baseW: number, baseH: number;
  const fillsWidthFirst = fit === "contain" ? imgAspect > cAspect : imgAspect <= cAspect;
  if (fillsWidthFirst) {
    baseW = cellW;
    baseH = cellW / imgAspect;
  } else {
    baseH = cellH;
    baseW = cellH * imgAspect;
  }
  const dw = baseW * zoom;
  const dh = baseH * zoom;
  const dx =
    cellX + (cellW - dw) / 2 + (cellW * clampOffset(newTemplateOffsetX.value)) / 100;
  const dy =
    cellY + (cellH - dh) / 2 + (cellH * clampOffset(newTemplateOffsetY.value)) / 100;
  ctx.save();
  ctx.beginPath();
  ctx.rect(cellX, cellY, cellW, cellH);
  ctx.clip();
  ctx.drawImage(img, 0, 0, iw, ih, dx, dy, dw, dh);
  ctx.restore();
}

let previewRedrawToken = 0;
async function redrawTemplatePreview() {
  const myToken = ++previewRedrawToken;
  const canvas = templatePreviewCanvasRef.value;
  if (!canvas) return;

  const [frameImg, backgroundImg, sampleImg] = await Promise.all([
    newTemplateFrameImageUrl.value && !newTemplateBackgroundUrl.value
      ? loadImageEl(newTemplateFrameImageUrl.value).catch(() => null)
      : Promise.resolve(null),
    newTemplateBackgroundUrl.value
      ? loadImageEl(newTemplateBackgroundUrl.value).catch(() => null)
      : Promise.resolve(null),
    newTemplatePreviewPhotoUrl.value
      ? loadImageEl(newTemplatePreviewPhotoUrl.value).catch(() => getPlaceholderSampleImage())
      : Promise.resolve(getPlaceholderSampleImage()),
  ]);
  // A newer redraw started while these images were loading — drop this
  // stale one so fast typing/uploads can't paint out of order.
  if (myToken !== previewRedrawToken) return;
  if (!templatePreviewCanvasRef.value) return;

  const sheet = currentTemplatePaperSpec.value;
  canvas.width = sheet.width;
  canvas.height = sheet.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (backgroundImg) {
    ctx.drawImage(backgroundImg, 0, 0, canvas.width, canvas.height);
  } else if (!frameImg) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }

  const rows = Math.max(1, Math.min(GRID_AXIS_MAX, newTemplateFrameRows.value || 1));
  const cols = Math.max(1, Math.min(GRID_AXIS_MAX, newTemplateFrameCols.value || 1));
  const margin = Math.max(0, newTemplateCellMargin.value || 0);
  const gap = Math.max(0, newTemplateCellGap.value || 0);
  const zoom = Math.max(0.1, newTemplateCellZoom.value || 1);
  const innerW = sheet.width - margin * 2 - gap * (cols - 1);
  const innerH = sheet.height - margin * 2 - gap * (rows - 1);
  if (innerW <= 0 || innerH <= 0) return; // matches cellPreview.broken — nothing sane to draw

  const cellW = innerW / cols;
  const cellH = innerH / rows;
  for (let i = 0; i < rows * cols; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const cellX = margin + col * (cellW + gap);
    const cellY = margin + row * (cellH + gap);
    drawCoverFitCell(ctx, sampleImg, cellX, cellY, cellW, cellH, zoom);
  }

  // Frame drawn on top, filling the whole sheet — matches the
  // frame-PNG print path. (This single-sheet preview doesn't model the
  // 2×6 cut's full-sheet-vs-per-strip duplication — see PrintingView's
  // frameIsFullSheet — since that's a print-time concern, not a design
  // one: either way, this shows the ONE strip's design faithfully.)
  if (newTemplateFrameImageUrl.value && !newTemplateBackgroundUrl.value) {
    const prepared = await prepareFrameCanvas(newTemplateFrameImageUrl.value).catch(
      () => null,
    );
    if (myToken !== previewRedrawToken) return;
    if (prepared) {
      ctx.drawImage(prepared, 0, 0, canvas.width, canvas.height);
    }
  }
}

function scheduleTemplatePreviewRedraw() {
  nextTick(() => {
    void redrawTemplatePreview();
  });
}

watch(
  [
    newTemplateFrameRows,
    newTemplateFrameCols,
    newTemplateCellMargin,
    newTemplateCellGap,
    newTemplatePaperSize,
    newTemplatePaperWidthIn,
    newTemplatePaperHeightIn,
    newTemplateCellZoom,
    newTemplateFitMode,
    newTemplateOffsetX,
    newTemplateOffsetY,
    newTemplateFrameImageUrl,
    newTemplateBackgroundUrl,
    newTemplatePreviewPhotoUrl,
  ],
  () => {
    if (showAddTemplateModal.value) scheduleTemplatePreviewRedraw();
  },
);

watch(
  [newTemplateFrameRows, newTemplateFrameCols],
  ([rows, cols], [prevRows, prevCols]) => {
    const n = Math.max(1, rows || 1) * Math.max(1, cols || 1);
    const prevN = Math.max(1, prevRows || 1) * Math.max(1, prevCols || 1);
    if (
      newTemplateShots.value == null ||
      newTemplateShots.value === prevN ||
      newTemplateShots.value > n
    ) {
      newTemplateShots.value = null;
    }
  },
);

function onPreviewPhotoChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file || !file.type.startsWith("image/")) return;
  const reader = new FileReader();
  reader.onload = () => {
    newTemplatePreviewPhotoUrl.value = reader.result as string;
  };
  reader.readAsDataURL(file);
}

function clearPreviewPhoto() {
  newTemplatePreviewPhotoUrl.value = "";
  if (previewPhotoInputRef.value) previewPhotoInputRef.value.value = "";
}

function triggerPreviewPhotoInput() {
  previewPhotoInputRef.value?.click();
}

// Rows/cols are only clamped enough to keep the print math from
// collapsing (see cellPreview below for the REAL, quality-based
// ceiling) — 8×8 is already far past anything usable, just a safety
// backstop so a typo can't produce a zero/negative cell size.
const GRID_AXIS_MAX = 8;

// Live "will this actually look OK when printed?" preview. Cell size
// comes straight from the same math PrintingView.vue uses
// (sheet size − margins − gaps, divided across the grid), so this
// reflects the true printed size, not a guess.
const cellPreview = computed(() => {
  const sheet = currentTemplatePaperSpec.value;
  const rows = Math.max(1, Math.min(GRID_AXIS_MAX, newTemplateFrameRows.value || 1));
  const cols = Math.max(1, Math.min(GRID_AXIS_MAX, newTemplateFrameCols.value || 1));
  const margin = Math.max(0, newTemplateCellMargin.value || 0);
  const gap = Math.max(0, newTemplateCellGap.value || 0);
  const innerW = sheet.width - margin * 2 - gap * (cols - 1);
  const innerH = sheet.height - margin * 2 - gap * (rows - 1);
  const cellWpx = innerW / cols;
  const cellHpx = innerH / rows;
  // DS-RX1 imageable area is ~307 DPI on every paper size (see
  // src/utils/printLayout.ts) — dividing px by that gives real inches.
  const DPI = 307;
  return {
    rows,
    cols,
    totalCells: rows * cols,
    cellWIn: cellWpx / DPI,
    cellHIn: cellHpx / DPI,
    broken: innerW <= 0 || innerH <= 0,
  };
});

// Soft, non-blocking guidance — not a hard cap. Thresholds come from
// what actually reads as a recognizable keepsake photo at this
// printer's ~307 DPI: a 2×6 strip only has 1844px of height to divide,
// so it gets a stricter photo-count warning than a full 4×6 sheet.
const cellSizeWarning = computed(() => {
  const p = cellPreview.value;
  if (p.broken) {
    return "This grid doesn't fit on the sheet with the current margin/gap — reduce rows, cols, margin, or gap.";
  }
  const smallestSideIn = Math.min(p.cellWIn, p.cellHIn);
  if (smallestSideIn < 0.9) {
    return `Each photo will print at only ~${p.cellWIn.toFixed(1)}"×${p.cellHIn.toFixed(1)}" — likely too small to make out faces clearly.`;
  }
  const stripLimit = newTemplatePaperSize.value === "2x6-portrait" ? 5 : 16;
  if (p.totalCells > stripLimit) {
    return `${p.totalCells} photos on this sheet is a lot — recommended max is around ${stripLimit} for this paper size before quality suffers.`;
  }
  return "";
});

function openPhotoLayoutFromAddForm() {
  const name = newTemplateName.value.trim() || "New layout";
  const frameRows = Math.max(1, Math.min(GRID_AXIS_MAX, newTemplateFrameRows.value || 1));
  const frameCols = Math.max(1, Math.min(GRID_AXIS_MAX, newTemplateFrameCols.value || 1));
  const photoCount = shotPlan.value.shots;
  const layout: "vertical" | "horizontal" =
    frameCols > frameRows ? "horizontal" : "vertical";
  showAddTemplateModal.value = false;
  layoutEditorIsNew.value = true;
  layoutEditorPrice.value = Number(newTemplatePrice.value) || 0;
  layoutEditorTemplate.value = {
    id: "",
    name,
    photoCount,
    layout,
    paperSize: newTemplatePaperSize.value,
    paperWidthIn:
      newTemplatePaperSize.value === "custom"
        ? newTemplatePaperWidthIn.value
        : undefined,
    paperHeightIn:
      newTemplatePaperSize.value === "custom"
        ? newTemplatePaperHeightIn.value
        : undefined,
    frameImageUrl: newTemplateFrameImageUrl.value.trim() || undefined,
    sheetBackgroundUrl: newTemplateBackgroundUrl.value.trim() || undefined,
    frameRows,
    frameCols,
    cellMargin: Math.max(0, newTemplateCellMargin.value || 0),
    cellGap: Math.max(0, newTemplateCellGap.value || 0),
    cellZoom: Math.max(0.1, newTemplateCellZoom.value || 1),
    fitMode: newTemplateFitMode.value,
    cellOffsetX: clampOffset(newTemplateOffsetX.value),
    cellOffsetY: clampOffset(newTemplateOffsetY.value),
    thumbnailDefaultUrl: newTemplateThumbnailDefaultUrl.value.trim() || undefined,
    thumbnailActiveUrl: newTemplateThumbnailActiveUrl.value.trim() || undefined,
    isActive: true,
  };
  layoutEditorCells.value = [];
}

function openAddTemplateModal() {
  resetLayoutMediaDrafts();
  addTemplateEditId.value = null;
  newTemplateName.value = "";
  newTemplateFrameImageUrl.value = "";
  newTemplateBackgroundUrl.value = "";
  newTemplateCells.value = [];
  newTemplateShots.value = null;
  newTemplateMaxShots.value = 4;
  newTemplateFitMode.value = "contain";
  newTemplateOffsetX.value = 0;
  newTemplateOffsetY.value = 0;
  newTemplateFrameRows.value = 2;
  newTemplateFrameCols.value = 2;
  applyPaperSizeToForm("4x6-portrait");
  newTemplatePrinterSlot.value = "primary";
  newTemplateBoothModes.value = [];
  newTemplateCellMargin.value = 24;
  newTemplateCellGap.value = 24;
  newTemplateCellZoom.value = 1;
  newTemplatePreviewPhotoUrl.value = "";
  newTemplateThumbnailDefaultUrl.value = "";
  newTemplateThumbnailActiveUrl.value = "";
  newTemplatePrice.value = 0;
  showAddTemplateModal.value = true;
  scheduleTemplatePreviewRedraw();
}

function onFrameImageChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file || !file.type.startsWith("image/")) return;
  const reader = new FileReader();
  reader.onload = () => {
    const url = reader.result as string;
    if (newTemplatePaperOrientation.value === "portrait") {
      newTemplateBackgroundUrl.value = url;
      newTemplateFrameImageUrl.value = "";
    } else {
      newTemplateFrameImageUrl.value = url;
    }
  };
  reader.readAsDataURL(file);
}

async function clearFrameImage() {
  const ok = await confirmDelete({
    title: "Remove frame image?",
    message: "Remove the frame image from this template?",
    confirmLabel: "Remove",
  });
  if (!ok) return;
  newTemplateFrameImageUrl.value = "";
  newTemplateBackgroundUrl.value = "";
}

function onThumbnailDefaultChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (
    !file ||
    (!file.type.startsWith("image/") && file.type !== "image/svg+xml")
  )
    return;
  const reader = new FileReader();
  reader.onload = () => {
    newTemplateThumbnailDefaultUrl.value = reader.result as string;
  };
  reader.readAsDataURL(file);
}

function onThumbnailActiveChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (
    !file ||
    (!file.type.startsWith("image/") && file.type !== "image/svg+xml")
  )
    return;
  const reader = new FileReader();
  reader.onload = () => {
    newTemplateThumbnailActiveUrl.value = reader.result as string;
  };
  reader.readAsDataURL(file);
}

async function clearThumbnailDefault() {
  const ok = await confirmDelete({
    title: "Remove thumbnail?",
    message: "Remove the default thumbnail from this template?",
    confirmLabel: "Remove",
  });
  if (!ok) return;
  newTemplateThumbnailDefaultUrl.value = "";
  if (thumbnailDefaultInputRef.value) thumbnailDefaultInputRef.value.value = "";
}

async function clearThumbnailActive() {
  const ok = await confirmDelete({
    title: "Remove thumbnail?",
    message: "Remove the selected thumbnail from this template?",
    confirmLabel: "Remove",
  });
  if (!ok) return;
  newTemplateThumbnailActiveUrl.value = "";
  if (thumbnailActiveInputRef.value) thumbnailActiveInputRef.value.value = "";
}

function triggerFrameInput() {
  frameImageInputRef.value?.click();
}
function triggerThumbnailDefaultInput() {
  thumbnailDefaultInputRef.value?.click();
}
function triggerThumbnailActiveInput() {
  thumbnailActiveInputRef.value?.click();
}

function closeAddTemplateModal() {
  showAddTemplateModal.value = false;
  addTemplateEditId.value = null;
}

async function submitAddTemplate() {
  const name = newTemplateName.value.trim();
  if (!name) return;

  const frameRows = Math.max(1, Math.min(GRID_AXIS_MAX, newTemplateFrameRows.value || 1));
  const frameCols = Math.max(1, Math.min(GRID_AXIS_MAX, newTemplateFrameCols.value || 1));
  // Refuse a grid that mathematically doesn't fit (see cellPreview) —
  // this is the one hard stop; everything else is just a warning.
  if (cellPreview.value.broken) return;

  // Shots the guest takes. Defaults to one per cell, but can be fewer —
  // the remaining cells repeat the same shots, which is how "4 shots,
  // 3 copies" on a 4x3 sheet is expressed. The print composite and the
  // shooting preview both index cells with `i % shots`.
  const photoCount = shotPlan.value.shots;
  // layout is only ever consulted for the generic fallback icon when a
  // template has neither a custom thumbnail nor a frame image (see
  // TemplatePreview.vue) — derive it instead of asking for it twice.
  const layout: "vertical" | "horizontal" = frameCols > frameRows ? "horizontal" : "vertical";
  const frameImageUrl = newTemplateBackgroundUrl.value.trim()
    ? undefined
    : newTemplateFrameImageUrl.value.trim() || undefined;
  const thumbnailDefaultUrl =
    newTemplateThumbnailDefaultUrl.value.trim() || undefined;
  const thumbnailActiveUrl =
    newTemplateThumbnailActiveUrl.value.trim() || undefined;
  const cells = newTemplateCells.value.length
    ? stampCellShots(
        JSON.parse(JSON.stringify(newTemplateCells.value)) as TemplateCell[],
        photoCount,
      )
    : undefined;
  const payload = {
    name,
    layout,
    photoCount: cells
      ? templateShotCount({
          photoCount,
          cells,
          frameRows,
          frameCols,
        })
      : photoCount,
    paperSize: newTemplatePaperSize.value,
    paperWidthIn:
      newTemplatePaperSize.value === "custom"
        ? newTemplatePaperWidthIn.value
        : undefined,
    paperHeightIn:
      newTemplatePaperSize.value === "custom"
        ? newTemplatePaperHeightIn.value
        : undefined,
    frameImageUrl,
    sheetBackgroundUrl: newTemplateBackgroundUrl.value.trim() || undefined,
    frameRows,
    frameCols,
    cellMargin: Math.max(0, newTemplateCellMargin.value || 0),
    cellGap: Math.max(0, newTemplateCellGap.value || 0),
    cellZoom: Math.max(0.1, newTemplateCellZoom.value || 1),
    fitMode: newTemplateFitMode.value,
    cellOffsetX: clampOffset(newTemplateOffsetX.value),
    cellOffsetY: clampOffset(newTemplateOffsetY.value),
    thumbnailDefaultUrl,
    thumbnailActiveUrl,
    cells,
    printerSlot: newTemplatePrinterSlot.value,
    mediaOverlays: layoutMediaPayload(),
    boothModes: [...newTemplateBoothModes.value],
    maxShots: newTemplateBoothModes.value.includes("polaroid")
      ? Math.max(1, Math.min(20, Math.floor(Number(newTemplateMaxShots.value) || 1)))
      : undefined,
  };
  const price = Number(newTemplatePrice.value);
  if (addTemplateEditId.value) {
    await store.updateTemplate(addTemplateEditId.value, payload);
    await flushLayoutMediaFiles(addTemplateEditId.value);
    if (!Number.isNaN(price) && price >= 0) {
      dashboardStore.setPricePerTemplate(addTemplateEditId.value, price);
    }
  } else {
    const template = store.addTemplate({ ...payload, isActive: true });
    await flushLayoutMediaFiles(template.id);
    if (!Number.isNaN(price) && price >= 0) {
      dashboardStore.setPricePerTemplate(template.id, price);
    }
  }
  closeAddTemplateModal();
}

function toggleActive(template: Template, event?: Event) {
  event?.stopPropagation();

  const currentStatus = isTemplateActive(template);
  const newStatus = !currentStatus;

  const confirmed = confirm(
    `${newStatus ? "Activate" : "Deactivate"} template "${template.name}"?\n\n` +
      `This template will ${newStatus ? "appear" : "be hidden"} in the template selection screen.`,
  );

  if (confirmed) {
    store.toggleTemplateActive(template.id);
  }
}

function isTemplateActive(template: Template): boolean {
  const foundTemplate = store.templates.find((t) => t.id === template.id);
  return foundTemplate ? foundTemplate.isActive !== false : true;
}

async function handleDeleteTemplate(template: Template, event?: Event) {
  event?.stopPropagation();
  const confirmed = await confirmDelete({
    title: "Delete template?",
    message: `Delete “${template.name}”? This cannot be undone.`,
  });
  if (confirmed) {
    store.removeTemplate(template.id);
    if (addTemplateEditId.value === template.id) {
      closeAddTemplateModal();
    }
  }
}

const addTemplateEditing = computed(() => {
  const id = addTemplateEditId.value;
  if (!id) return null;
  return store.templates.find((t) => t.id === id) ?? null;
});

const addTemplateEditingIsActive = computed(() => {
  const t = addTemplateEditing.value;
  return t ? t.isActive !== false : true;
});

function toggleAddTemplateActive() {
  const t = addTemplateEditing.value;
  if (t) toggleActive(t);
}

function deleteAddTemplate() {
  const t = addTemplateEditing.value;
  if (t) handleDeleteTemplate(t);
}

function templatePriceLabel(id: string): string {
  const n = dashboardStore.priceByTemplateId[id] ?? 0;
  if (!n) return "Free";
  return `₱${Number.isInteger(n) ? String(n) : n.toFixed(2)}`;
}
</script>

<template>
  <div class="tab-content settings-content">
    <div class="set-groups">
      <section class="set-group" aria-labelledby="set-sessions">
        <h2 id="set-sessions" class="set-group__title">Sessions</h2>
        <div class="set-list">
          <label class="set-row set-row--toggle">
            <span class="set-row__text">
              <span class="set-row__title">Charge for sessions</span>
              <span class="set-row__value">{{ summary.payment }}</span>
            </span>
            <input
              type="checkbox"
              class="set-switch"
              role="switch"
              :checked="store.paymentEnabled"
              aria-label="Charge for sessions"
              @change="togglePaymentEnabled"
            />
          </label>
          <button type="button" class="set-row" @click="showTemplatesModal = true">
            <span class="set-row__text">
              <span class="set-row__title">Templates</span>
              <span class="set-row__value">{{ summary.templates }}</span>
            </span>
            <span class="set-row__chev" aria-hidden="true">›</span>
          </button>
          <button type="button" class="set-row" @click="showFiltersModal = true">
            <span class="set-row__text">
              <span class="set-row__title">Filters</span>
              <span class="set-row__value">{{ summary.filters }}</span>
            </span>
            <span class="set-row__chev" aria-hidden="true">›</span>
          </button>
          <button type="button" class="set-row" @click="showTimingModal = true">
            <span class="set-row__text">
              <span class="set-row__title">Countdowns</span>
              <span class="set-row__value">{{ summary.countdowns }}</span>
            </span>
            <span class="set-row__chev" aria-hidden="true">›</span>
          </button>
          <div class="set-row set-row--static">
            <span class="set-row__text">
              <span id="set-retakes-title" class="set-row__title">Retakes</span>
              <span class="set-row__value">{{ summary.retakes }}</span>
            </span>
            <div class="set-stepper" role="group" aria-labelledby="set-retakes-title">
              <button
                type="button"
                aria-label="Fewer retakes"
                :disabled="store.retakesPerSession <= 0"
                @click="store.setRetakesPerSession(store.retakesPerSession - 1)"
              >
                −
              </button>
              <output aria-live="polite">{{ store.retakesPerSession }}</output>
              <button
                type="button"
                aria-label="More retakes"
                :disabled="store.retakesPerSession >= MAX_RETAKES_PER_SESSION"
                @click="store.setRetakesPerSession(store.retakesPerSession + 1)"
              >
                +
              </button>
            </div>
          </div>
        </div>
      </section>

      <section class="set-group" aria-labelledby="set-look">
        <h2 id="set-look" class="set-group__title">Look</h2>
        <div class="set-list">
          <button type="button" class="set-row" @click="showLogoModal = true">
            <span class="set-row__text">
              <span class="set-row__title">Logo</span>
              <span class="set-row__value">{{ summary.logo }}</span>
            </span>
            <span class="set-row__chev" aria-hidden="true">›</span>
          </button>
          <button type="button" class="set-row" @click="showTitleBgModal = true">
            <span class="set-row__text">
              <span class="set-row__title">Title screen background</span>
              <span class="set-row__value">{{ summary.titleBg }}</span>
            </span>
            <span class="set-row__chev" aria-hidden="true">›</span>
          </button>
          <button type="button" class="set-row" @click="showPaymentBgModal = true">
            <span class="set-row__text">
              <span class="set-row__title">Payment screen background</span>
              <span class="set-row__value">{{ summary.paymentBg }}</span>
            </span>
            <span class="set-row__chev" aria-hidden="true">›</span>
          </button>
          <button type="button" class="set-row" @click="showPaymentQrModal = true">
            <span class="set-row__text">
              <span class="set-row__title">Payment QR code</span>
              <span class="set-row__value">{{ summary.paymentQr }}</span>
            </span>
            <span class="set-row__chev" aria-hidden="true">›</span>
          </button>
          <button type="button" class="set-row" @click="showCameraFrameModal = true">
            <span class="set-row__text">
              <span class="set-row__title">Camera frame</span>
              <span class="set-row__value">{{ summary.frame }}</span>
            </span>
            <span class="set-row__chev" aria-hidden="true">›</span>
          </button>
        </div>
      </section>

      <section class="set-group" aria-labelledby="set-hardware">
        <h2 id="set-hardware" class="set-group__title">Hardware</h2>
        <div class="set-list">
          <label class="set-row set-row--toggle">
            <span class="set-row__text">
              <span class="set-row__title">Detect Canon camera</span>
              <span class="set-row__value">{{ summary.camera }}</span>
            </span>
            <input
              type="checkbox"
              class="set-switch"
              role="switch"
              :checked="store.cameraDetectionEnabled"
              aria-label="Detect Canon camera"
              @change="toggleCameraDetection"
            />
          </label>
          <button type="button" class="set-row" @click="showWebcamModal = true">
            <span class="set-row__text">
              <span class="set-row__title">Webcam</span>
              <span class="set-row__value">{{ summary.webcam }}</span>
            </span>
            <span class="set-row__chev" aria-hidden="true">›</span>
          </button>
          <button type="button" class="set-row" @click="openPrinterModal">
            <span class="set-row__text">
              <span class="set-row__title">Printers</span>
              <span class="set-row__value">{{ summary.printer }}</span>
            </span>
            <span class="set-row__chev" aria-hidden="true">›</span>
          </button>

          <!-- The middleware is a separate Windows app; this shows the link
               to it, and a view of its window on request. -->
          <details class="set-details">
            <summary class="set-row">
              <span class="set-row__text">
                <span class="set-row__title">
                  Payment middleware
                  <span class="bridge-pill" :class="`bridge-pill--${bridgeState.tone}`">
                    {{ bridgeState.label }}
                  </span>
                </span>
                <span class="set-row__value">{{ middlewareSummary }}</span>
              </span>
              <span class="set-row__chev set-row__chev--down" aria-hidden="true">›</span>
            </summary>
            <div class="set-details__body">
          <p class="set-hint">
            LumaBooth Middleware runs the bill acceptor and QR payments. It
            connects on its own whenever both apps are open.
          </p>

          <dl class="bridge-facts">
            <div>
              <dt>Listening on</dt>
              <dd>{{ bridge?.port ? `127.0.0.1:${bridge.port}` : "—" }}</dd>
            </div>
            <div>
              <dt>Payments received</dt>
              <dd>{{ bridge?.signalCount ?? 0 }}</dd>
            </div>
            <div>
              <dt>Last signal</dt>
              <dd>{{ formatSignalTime(bridge?.lastSignalAt ?? null) }}</dd>
            </div>
            <div>
              <dt>Detail</dt>
              <dd>{{ bridge?.lastSignalDetail || "No payments yet this session" }}</dd>
            </div>
          </dl>

          <p v-if="bridge?.error" class="form-error">{{ bridge.error }}</p>

          <div class="bridge-actions">
            <button type="button" class="btn-clear-bg" @click="launchMiddleware">
              Open middleware app
            </button>
            <button
              v-if="!middlewareStream"
              type="button"
              class="btn-clear-bg"
              @click="startMiddlewareView"
            >
              Show middleware
            </button>
            <template v-else>
              <button type="button" class="btn-clear-bg" @click="focusMiddleware">
                Open controls
              </button>
              <button type="button" class="btn-clear-bg" @click="stopMiddlewareView">
                Hide
              </button>
            </template>
          </div>
          <p v-if="launchMsg" class="current-setting">{{ launchMsg }}</p>
          <p v-if="middlewareViewError" class="form-error">{{ middlewareViewError }}</p>

          <!-- The middleware's real window, live. Windows won't let one
               program host another's window, so this is a view; use
               "Open controls" to bring the real one forward. -->
          <div v-show="middlewareStream" class="mw-view">
            <div class="mw-view-bar">
              <span class="mw-view-name">{{ middlewareWindowName }}</span>
              <span class="mw-view-note">live — use “Open controls” to interact</span>
            </div>
            <video ref="middlewareVideo" class="mw-view-video" muted playsinline></video>
          </div>

          <ul v-if="bridge?.recent?.length" class="bridge-log">
            <li v-for="(s, i) in bridge.recent.slice(0, 5)" :key="i">
              <span class="bridge-log-kind" :class="`bridge-log-kind--${s.kind}`">{{ s.kind }}</span>
              <span class="bridge-log-time">{{ formatSignalTime(s.at) }}</span>
              <span class="bridge-log-detail">{{ s.detail }}</span>
            </li>
          </ul>
            </div>
          </details>
        </div>
      </section>

      <!-- Every dashboard record is filtered by kiosk id, so two booths
           sharing one id have their sales merged. Set per machine. -->
      <section class="set-group" aria-labelledby="set-booth">
        <h2 id="set-booth" class="set-group__title">This booth</h2>
        <div class="set-list">
          <div class="set-row set-row--form">
            <div class="set-form">
              <label class="booth-field">
                <span>Booth name</span>
                <input
                  v-model="boothNameInput"
                  type="text"
                  placeholder="e.g. SM North Booth"
                  spellcheck="false"
                  @keydown.enter.prevent="saveBooth"
                />
              </label>
              <label class="booth-field">
                <span>Firebase booth ID</span>
                <input
                  :value="firebaseBoothId || 'Created on first launch'"
                  type="text"
                  readonly
                  spellcheck="false"
                />
              </label>
              <label class="booth-field">
                <span>Device fingerprint</span>
                <input
                  :value="boothDeviceLabel || (boothCloud.deviceSynced ? 'Saved' : 'Waiting for this machine')"
                  type="text"
                  readonly
                  spellcheck="false"
                />
              </label>
              <label class="booth-field">
                <span>PocketBase server</span>
                <input
                  v-model="pocketBaseInput"
                  type="text"
                  placeholder="Blank = this machine"
                  spellcheck="false"
                  @keydown.enter.prevent="saveBooth"
                />
              </label>
            </div>
            <div class="set-form__foot">
              <p v-if="boothSaveError" class="booth-warning">{{ boothSaveError }}</p>
              <p v-else-if="boothSaved" class="booth-saved">Saved on this machine.</p>
              <p v-else class="booth-saved">This name appears in the gallery.</p>
              <button
                type="button"
                class="btn btn-primary booth-save-btn"
                @click="saveBooth"
              >
                Save
              </button>
            </div>
          </div>
          <button type="button" class="set-row" @click="openSecurityModal">
            <span class="set-row__text">
              <span class="set-row__title">Admin PIN</span>
              <span class="set-row__value">{{ summary.pin }}</span>
            </span>
            <span class="set-row__chev" aria-hidden="true">›</span>
          </button>
        </div>
      </section>
    </div>

    <!-- Modals -->
    <AdminFormModal
      v-model:open="showPaymentBgModal"
      title="Payment screen background"
      description="Upload an MP4 (or image) to use as the payment screen background. It replaces the animated photo film strips on that screen."
    >
      <div
        class="upload-card upload-card--bg"
        :class="{ 'upload-card--filled': store.paymentBackgroundUrl }"
        @click="triggerPaymentBgInput()"
      >
        <input
          ref="paymentBgVideoInputRef"
          type="file"
          accept="video/mp4,video/webm,video/ogg,video/quicktime,image/*,.mp4,.webm,.ogv,.mov,.m4v"
          class="upload-card-input"
          @change="onPaymentBgChange"
        />
        <template v-if="store.paymentBackgroundUrl">
          <video
            v-if="store.paymentBackgroundType === 'video'"
            :src="store.paymentBackgroundUrl"
            class="upload-card-preview"
            muted
            autoplay
            loop
            playsinline
          />
          <img v-else :src="store.paymentBackgroundUrl" alt="" class="upload-card-preview" />
          <button
            type="button"
            class="upload-card-remove"
            aria-label="Remove"
            @click.stop="clearPaymentBackground"
          >
            ×
          </button>
        </template>
        <template v-else>
          <span class="upload-card-icon">🎬</span>
          <span class="upload-card-text">Upload background</span>
          <span class="upload-card-hint">MP4 (H.264) recommended</span>
        </template>
      </div>
      <p v-if="paymentBgBusy" class="current-setting">Saving background…</p>
      <p v-if="paymentBgError" class="form-error">{{ paymentBgError }}</p>
      <button
        v-if="store.paymentBackgroundUrl"
        type="button"
        class="btn-clear-bg"
        @click="clearPaymentBackground"
      >
        Clear payment background
      </button>
    </AdminFormModal>

    <AdminFormModal
      v-model:open="showPaymentQrModal"
      title="Payment QR code"
      description="Upload the payment QR (e.g. GCash / Maya). It is shown inside the frame on the payment screen. With no QR uploaded, the screen shows the amount and hint instead."
    >
      <div
        class="upload-card upload-card--logo"
        :class="{ 'upload-card--filled': store.paymentQrUrl }"
        @click="triggerPaymentQrInput()"
      >
        <input
          ref="paymentQrInputRef"
          type="file"
          accept="image/png,image/jpeg,image/webp,image/svg+xml"
          class="upload-card-input"
          @change="onPaymentQrChange"
        />
        <template v-if="store.paymentQrUrl">
          <img
            :src="store.paymentQrUrl"
            alt="Payment QR code"
            class="upload-card-preview"
          />
          <button
            type="button"
            class="upload-card-remove"
            aria-label="Remove payment QR"
            @click.stop="clearPaymentQr"
          >
            ×
          </button>
        </template>
        <template v-else>
          <span class="upload-card-icon">+</span>
          <span class="upload-card-text">Upload payment QR</span>
          <span class="upload-card-hint">Crop tight to the QR — PNG, JPEG or WebP</span>
        </template>
      </div>

      <div class="form-row" style="margin-top: 1.25rem">
        <label class="form-label">
          Size — {{ Math.round(store.paymentQrScale * 100) }}%
        </label>
        <p class="form-hint form-hint-block">
          Scales the QR inside the frame on the payment screen. Reduce it if
          your QR export has little white margin of its own.
        </p>
        <input
          type="range"
          min="0.5"
          max="1.5"
          step="0.01"
          :value="store.paymentQrScale"
          class="form-range"
          :style="{ '--range-pct': `${((store.paymentQrScale - 0.5) / 1) * 100}%` }"
          @input="updateQrScale"
        />
      </div>
    </AdminFormModal>

    <AdminFormModal
      v-model:open="showLogoModal"
      title="Logo"
      description="Upload a logo to show on the title screen (replaces the default)."
    >
      <div
        class="upload-card upload-card--logo"
        :class="{ 'upload-card--filled': store.customLogoUrl }"
        @click="triggerLogoInput()"
      >
        <input
          ref="logoInputRef"
          type="file"
          accept="image/png,image/jpeg,image/webp,image/svg+xml"
          class="upload-card-input"
          @change="onLogoChange"
        />
        <template v-if="store.customLogoUrl">
          <img
            :src="store.customLogoUrl"
            alt="Custom logo"
            class="upload-card-preview"
          />
          <button
            type="button"
            class="upload-card-remove"
            aria-label="Remove logo"
            @click.stop="clearLogo"
          >
            ×
          </button>
        </template>
        <template v-else>
          <span class="upload-card-icon">+</span>
          <span class="upload-card-text">Upload logo</span>
          <span class="upload-card-hint">PNG, JPEG, WebP or SVG</span>
        </template>
      </div>

      <div class="form-row" style="margin-top: 1.25rem">
        <label class="form-label">
          Logo size — {{ Math.round(store.titleLogoScale * 100) }}%
        </label>
        <p class="form-hint form-hint-block">
          Scales the logo on the title screen. 100% is the size in the
          approved design.
        </p>
        <input
          type="range"
          min="0.5"
          max="1.5"
          step="0.01"
          :value="store.titleLogoScale"
          class="form-range"
          :style="{ '--range-pct': `${((store.titleLogoScale - 0.5) / 1) * 100}%` }"
          @input="updateLogoScale"
        />
      </div>

      <div class="form-row" style="margin-top: 1.25rem">
        <label class="form-label">
          "Click Here To Start" button — {{ Math.round(store.startButtonScale * 100) }}%
        </label>
        <p class="form-hint form-hint-block">
          100% is the full size from the approved design; it ships at 80%
          because that reads better on a 24" screen.
        </p>
        <input
          type="range"
          min="0.5"
          max="1.5"
          step="0.01"
          :value="store.startButtonScale"
          class="form-range"
          :style="{ '--range-pct': `${((store.startButtonScale - 0.5) / 1) * 100}%` }"
          @input="updateStartBtnScale"
        />
      </div>
    </AdminFormModal>

    <AdminFormModal
      v-model:open="showTitleBgModal"
      title="Title screen background"
      description="Upload an image or video for the title screen background. Setting a background replaces the animated photo film strips."
    >
      <div class="title-bg-choice-row">
        <label class="radio-option">
          <input
            v-model="titleBgMediaChoice"
            type="radio"
            value="image"
            class="radio-input"
          />
          <span class="radio-label">Image</span>
        </label>
        <label class="radio-option">
          <input
            v-model="titleBgMediaChoice"
            type="radio"
            value="video"
            class="radio-input"
          />
          <span class="radio-label">Video</span>
        </label>
      </div>
      <div class="customize-bg-uploads customize-bg-uploads--single">
        <div
          v-show="titleBgMediaChoice === 'image'"
          class="upload-card upload-card--bg"
          :class="{
            'upload-card--filled':
              store.titleBackgroundType === 'image' && store.titleBackgroundUrl,
          }"
          @click="triggerTitleBgImageInput()"
        >
          <input
            ref="titleBgImageInputRef"
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            class="upload-card-input"
            @change="onTitleBgImageChange"
          />
          <template
            v-if="
              store.titleBackgroundType === 'image' && store.titleBackgroundUrl
            "
          >
            <img
              :src="store.titleBackgroundUrl"
              alt="Background"
              class="upload-card-preview"
            />
            <button
              type="button"
              class="upload-card-remove"
              aria-label="Remove"
              @click.stop="clearTitleBackground"
            >
              ×
            </button>
          </template>
          <template v-else>
            <span class="upload-card-icon">🖼️</span>
            <span class="upload-card-text">Upload image</span>
          </template>
        </div>
        <div
          v-show="titleBgMediaChoice === 'video'"
          class="upload-card upload-card--bg"
          :class="{
            'upload-card--filled':
              store.titleBackgroundType === 'video' && store.titleBackgroundUrl,
          }"
          @click="triggerTitleBgVideoInput()"
        >
          <input
            ref="titleBgVideoInputRef"
            type="file"
            accept="video/mp4,video/webm,video/ogg,video/quicktime,.mp4,.webm,.ogv,.mov,.m4v"
            class="upload-card-input"
            @change="onTitleBgVideoChange"
          />
          <template v-if="store.titleBackgroundType === 'video' && store.titleBackgroundUrl">
            <video
              :src="store.titleBackgroundUrl"
              class="upload-card-preview"
              muted
              autoplay
              loop
              playsinline
            />
            <button type="button" class="upload-card-remove" aria-label="Remove" @click.stop="clearTitleBackground">×</button>
          </template>
          <template v-else>
            <span class="upload-card-icon">🎬</span>
            <span class="upload-card-text">Upload video</span>
          </template>
        </div>
      </div>
      <p v-if="titleBgBusy" class="current-setting">Saving background…</p>
      <p v-if="titleBgError" class="form-error">{{ titleBgError }}</p>
      <p class="form-hint form-hint-block">
        MP4 (H.264) plays most reliably. Setting a background replaces the
        animated photo film strips on the title screen.
      </p>
      <button
        v-if="store.titleBackgroundUrl"
        type="button"
        class="btn-clear-bg"
        @click="clearTitleBackground"
      >
        Clear title background
      </button>
    </AdminFormModal>

    <!-- Custom fonts import — hidden for now
    <AdminFormModal
      v-model:open="showFontsModal"
      title="Fonts"
      description="Display and body fonts apply across the booth. Imported fonts can be chosen on individual text layers in the Screen Editor. WOFF2, WOFF, TTF or OTF."
    >
      <div class="fonts-uploads">
        <div class="font-upload-block">
          <label class="form-label">Display font</label>
          <div
            class="upload-card upload-card--font"
            :class="{
              'upload-card--filled': store.customDisplayFontUrl,
            }"
            @click="triggerDisplayFontInput()"
          >
            <input
              ref="displayFontInputRef"
              type="file"
              :accept="FONT_ACCEPT"
              class="upload-card-input"
              @change="onDisplayFontChange"
            />
            <template v-if="store.customDisplayFontUrl">
              <span class="upload-card-text">Display font set</span>
              <button
                type="button"
                class="upload-card-remove"
                aria-label="Remove display font"
                @click.stop="clearCustomDisplayFont"
              >
                ×
              </button>
            </template>
            <template v-else>
              <span class="upload-card-icon">Aa</span>
              <span class="upload-card-text">Upload</span>
              <span class="upload-card-hint">WOFF2, WOFF, TTF, OTF</span>
            </template>
          </div>
        </div>
        <div class="font-upload-block">
          <label class="form-label">Body font</label>
          <div
            class="upload-card upload-card--font"
            :class="{
              'upload-card--filled': store.customBodyFontUrl,
            }"
            @click="triggerBodyFontInput()"
          >
            <input
              ref="bodyFontInputRef"
              type="file"
              :accept="FONT_ACCEPT"
              class="upload-card-input"
              @change="onBodyFontChange"
            />
            <template v-if="store.customBodyFontUrl">
              <span class="upload-card-text">Body font set</span>
              <button
                type="button"
                class="upload-card-remove"
                aria-label="Remove body font"
                @click.stop="clearCustomBodyFont"
              >
                ×
              </button>
            </template>
            <template v-else>
              <span class="upload-card-icon">Aa</span>
              <span class="upload-card-text">Upload</span>
              <span class="upload-card-hint">WOFF2, WOFF, TTF, OTF</span>
            </template>
          </div>
        </div>
      </div>
      <div class="font-library">
        <label class="form-label">Imported fonts</label>
        <p class="font-library__hint">
          These appear in the Screen Editor font list for text and buttons.
        </p>
        <ul v-if="store.importedFonts.length" class="font-library__list">
          <li
            v-for="font in store.importedFonts"
            :key="font.id"
            class="font-library__item"
          >
            <span
              class="font-library__name"
              :style="{ fontFamily: cssFontFamilyForImported(font.family) }"
            >
              {{ font.family }}
            </span>
            <button
              type="button"
              class="upload-card-remove"
              :aria-label="`Remove ${font.family}`"
              @click="removeImportedFont(font)"
            >
              ×
            </button>
          </li>
        </ul>
        <button
          type="button"
          class="font-library__add"
          @click="triggerLibraryFontInput"
        >
          Import font
        </button>
        <input
          ref="libraryFontInputRef"
          type="file"
          :accept="FONT_ACCEPT"
          class="upload-card-input"
          @change="onLibraryFontChange"
        />
        <p v-if="fontLibraryError" class="form-error">{{ fontLibraryError }}</p>
      </div>
    </AdminFormModal>
    -->

    <AdminFormModal
      v-model:open="showSecurityModal"
      title="Admin PIN"
      description="The hidden 3-tap admin gesture on the title screen, and the X key on the keyboard, always ask for this PIN before opening the admin panel. Defaults to 1234."
    >
      <div class="pin-settings-form">
        <div class="current-setting" style="margin-bottom: 1rem;">
          A PIN is currently set ({{ store.adminPin.length }} digits).
        </div>
        <div class="form-row">
          <label class="form-label">New PIN (4–8 digits)</label>
          <input
            v-model="pinDraft"
            type="password"
            inputmode="numeric"
            maxlength="8"
            class="form-input"
            placeholder="Enter new PIN"
          />
        </div>
        <div class="form-row">
          <label class="form-label">Confirm PIN</label>
          <input
            v-model="pinConfirmDraft"
            type="password"
            inputmode="numeric"
            maxlength="8"
            class="form-input"
            placeholder="Re-enter new PIN"
          />
        </div>
        <p v-if="pinFormError" class="form-error">{{ pinFormError }}</p>
        <div class="pin-settings-actions">
          <button type="button" class="btn-primary" @click="saveAdminPin">
            Save PIN
          </button>
          <button
            type="button"
            class="btn-clear-bg"
            @click="resetAdminPin"
          >
            Reset to default (1234)
          </button>
        </div>
      </div>
    </AdminFormModal>

    <AdminFormModal
      v-model:open="showTimingModal"
      title="Countdowns"
      description="Controls how long each screen waits before advancing automatically."
    >
      <div class="timing-settings-form">
        <h3 class="subsection-title">Shooting</h3>
        <div class="form-row">
          <label class="form-label">First photo countdown (seconds)</label>
          <input
            type="number"
            min="1"
            max="60"
            :value="store.shootingFirstCountdownSeconds"
            class="form-input form-input--short"
            @change="updateShootingFirstCountdown"
          />
        </div>
        <div class="form-row">
          <label class="form-label">Following photos countdown (seconds)</label>
          <input
            type="number"
            min="1"
            max="60"
            :value="store.shootingSubsequentCountdownSeconds"
            class="form-input form-input--short"
            @change="updateShootingSubsequentCountdown"
          />
        </div>
        <div class="form-row">
          <label class="form-label">Shot preview countdown (seconds)</label>
          <input
            type="number"
            min="1"
            max="30"
            :value="store.shootingPreviewCountdownSeconds"
            class="form-input form-input--short"
            @change="updateShootingPreviewCountdown"
          />
        </div>
        <div class="form-row">
          <label class="form-label">Retake countdown (seconds)</label>
          <input
            type="number"
            min="1"
            max="30"
            :value="store.retakeCountdownSeconds"
            class="form-input form-input--short"
            @change="updateRetakeCountdown"
          />
        </div>

        <h3 class="subsection-title" style="margin-top: 1.5rem;">Printing</h3>
        <div class="form-row">
          <label class="form-label">Auto-advance to QR screen (seconds)</label>
          <input
            type="number"
            min="1"
            max="120"
            :value="store.printingCountdownSeconds"
            class="form-input form-input--short"
            @change="updatePrintingCountdown"
          />
        </div>

        <h3 class="subsection-title" style="margin-top: 1.5rem;">QR Code</h3>
        <div class="form-row">
          <label class="filters-table-status">
            <input
              type="checkbox"
              :checked="store.qrAutoAdvanceEnabled"
              aria-label="Auto-return to title screen"
              @change="toggleQrAutoAdvance"
            />
            <span>Auto-return to title screen</span>
          </label>
        </div>
        <div v-if="store.qrAutoAdvanceEnabled" class="form-row">
          <label class="form-label">Countdown (seconds)</label>
          <input
            type="number"
            min="1"
            max="120"
            :value="store.qrCountdownSeconds"
            class="form-input form-input--short"
            @change="updateQrCountdown"
          />
        </div>
      </div>
    </AdminFormModal>

    <AdminFormModal
      v-model:open="showFiltersModal"
      title="Filters"
      description="LUT or Lightroom .xmp. Captures apply the develop look (tone, HSL, grain, sharpen, and more)."
      size="wide"
    >
      <div
        class="filters-studio"
        :class="'filters-studio--' + filterPreviewMode"
      >
      <div class="filters-preview-bar">
        <div class="filters-view-toggle" role="tablist" aria-label="Preview size">
          <button
            type="button"
            role="tab"
            class="filters-view-toggle__btn"
            :class="{ 'filters-view-toggle__btn--on': filterPreviewMode === 'wide' }"
            :aria-selected="filterPreviewMode === 'wide'"
            @click="filterPreviewMode = 'wide'"
          >
            Wide Preview
          </button>
          <button
            type="button"
            role="tab"
            class="filters-view-toggle__btn"
            :class="{ 'filters-view-toggle__btn--on': filterPreviewMode === 'full' }"
            :aria-selected="filterPreviewMode === 'full'"
            @click="filterPreviewMode = 'full'"
          >
            Full Screen
          </button>
        </div>
        <button
          type="button"
          class="filters-test-shot"
          :disabled="!filterPreviewRef?.canTestShot || filterPreviewRef?.testShotBusy"
          @click="filterPreviewRef?.runTestShot()"
        >
          {{ filterPreviewRef?.testShotBusy ? "Testing…" : "Test Shot" }}
        </button>
        <p class="filters-preview-bar-hint">Edit with controls visible.</p>
      </div>
      <Teleport to="body" :disabled="filterPreviewMode !== 'full'">
        <div
          class="filters-studio-preview"
          :class="{ 'filters-studio-preview--fullscreen': filterPreviewMode === 'full' }"
        >
          <button
            v-if="filterPreviewMode === 'full'"
            type="button"
            class="filters-test-shot filters-test-shot--fullscreen"
            :disabled="!filterPreviewRef?.canTestShot || filterPreviewRef?.testShotBusy"
            @click="filterPreviewRef?.runTestShot()"
          >
            {{ filterPreviewRef?.testShotBusy ? "Testing…" : "Test Shot" }}
          </button>
          <button
            v-if="filterPreviewMode === 'full'"
            type="button"
            class="filters-fullscreen-close"
            aria-label="Exit full screen"
            @click="exitFilterFullscreen"
          >
            ×
          </button>
          <FilterLivePreview
            v-if="showFiltersModal"
            ref="filterPreviewRef"
            fill
            :chrome="filterPreviewMode !== 'full'"
            :filter="editingFilter"
          />
        </div>
      </Teleport>
      <div class="filters-add-form">
        <fieldset class="filters-add-fieldset">
          <legend class="filters-add-legend">Add filter</legend>
          <div class="filters-add-bar">
            <input
              id="filter-name-input"
              v-model="newFilterName"
              type="text"
              class="filters-name-input"
              placeholder="Name (e.g. Vintage Warm)"
              aria-label="Filter name (optional, defaults to filename)"
            />
            <label class="filters-table-status">
              <input
                id="filter-status-input"
                v-model="newFilterActive"
                type="checkbox"
                aria-label="Set filter active on camera"
              />
              <span>Active</span>
            </label>
            <label class="filters-table-status">
              <input
                id="filter-grain-input"
                v-model="newFilterGrain"
                type="checkbox"
                aria-label="Bake film grain into captures with this filter"
              />
              <span>Grain</span>
            </label>
            <input
              ref="filterLutInputRef"
              id="filter-lut-file"
              type="file"
              accept=".cube,.xmp"
              class="upload-card-input"
              aria-label="Choose .cube LUT or Lightroom .xmp preset"
              @change="onFilterLutFileChange"
            />
            <input
              ref="filterCubeInputRef"
              id="filter-cube-file"
              type="file"
              accept=".cube"
              class="upload-card-input"
              aria-label="Choose .cube LUT file"
              @change="onFilterLutFileChange"
            />
            <input
              ref="filterXmpInputRef"
              id="filter-xmp-file"
              type="file"
              accept=".xmp,application/rdf+xml,text/xml"
              class="upload-card-input"
              aria-label="Choose Lightroom .xmp preset"
              @change="onFilterLutFileChange"
            />
            <button
              type="button"
              class="filters-file-btn"
              @click="triggerCubeUpload"
            >
              .cube
            </button>
            <button
              type="button"
              class="filters-file-btn"
              @click="triggerXmpUpload"
            >
              .xmp
            </button>
            <button
              type="button"
              class="btn btn-primary filters-add-btn"
              @click="triggerLutUpload"
            >
              Add
            </button>
          </div>
          <p
            v-if="filterFormMessage"
            class="filters-form-status"
            :class="{
              'filters-form-status--success': filterFormStatus === 'success',
              'filters-form-status--error': filterFormStatus === 'error',
            }"
            role="status"
            aria-live="polite"
          >
            {{ filterFormMessage }}
          </p>
        </fieldset>
      </div>
      <div class="filters-table-wrap">
        <table class="filters-table" role="table">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Status</th>
              <th scope="col">Grain</th>
              <th scope="col">Overlay</th>
              <th scope="col">Action</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="f in store.filters"
              :key="f.id"
              :class="{
                'filters-table-row--inactive': !f.isActive,
                'filters-table-row--selected': editingFilter?.id === f.id,
              }"
              @click="selectFilterRow(f.id)"
            >
              <td class="filters-table-name" @click.stop>
                <input
                  type="text"
                  class="filters-table-name-input"
                  :value="f.name"
                  :aria-label="`Rename filter ${f.name}`"
                  @change="renameFilter(f.id, $event)"
                  @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
                />
                <span v-if="f.boothModes?.length" class="filters-table-modes">
                  {{ f.boothModes.map((mode) => boothModeShort(mode)).join(", ") }} only
                </span>
              </td>
              <td>
                <label class="filters-table-status">
                  <input
                    type="checkbox"
                    :checked="f.isActive"
                    aria-label="Toggle filter on camera"
                    @change="toggleFilterActive(f.id)"
                  />
                  <span>{{ f.isActive ? "Active" : "Disabled" }}</span>
                </label>
              </td>
              <td>
                <label class="filters-table-status">
                  <input
                    type="checkbox"
                    :checked="store.filterWantsGrain(f)"
                    aria-label="Toggle film grain for this filter"
                    @change="toggleFilterGrain(f.id, $event)"
                  />
                  <span>{{ store.filterWantsGrain(f) ? "On" : "Off" }}</span>
                </label>
              </td>
              <!-- Colour wash, the equivalent of a Photoshop fill layer set
                   to a blend mode. Applies on top of whatever this filter's
                   effect already did, so it works on its own or combined
                   with sepia / B&W / a LUT. -->
              <td>
                <div class="filter-overlay-cell">
                  <label class="filters-table-status">
                    <input
                      type="checkbox"
                      :checked="!!f.overlay"
                      aria-label="Toggle colour overlay for this filter"
                      @change="toggleFilterOverlay(f, $event)"
                    />
                    <span>{{ f.overlay ? "On" : "Off" }}</span>
                  </label>

                  <template v-if="f.overlay">
                    <input
                      type="color"
                      class="filter-overlay-color"
                      :value="f.overlay.color"
                      aria-label="Overlay colour"
                      @input="updateOverlay(f, { color: ($event.target as HTMLInputElement).value })"
                    />
                    <select
                      class="filter-overlay-mode"
                      :value="f.overlay.blendMode"
                      aria-label="Overlay blend mode"
                      @change="updateOverlay(f, { blendMode: ($event.target as HTMLSelectElement).value as BlendMode })"
                    >
                      <option v-for="m in BLEND_MODES" :key="m.value" :value="m.value">
                        {{ m.label }}
                      </option>
                    </select>
                    <label class="filter-overlay-opacity">
                      <input
                        type="range"
                        min="0"
                        max="100"
                        step="1"
                        :value="Math.round(f.overlay.opacity * 100)"
                        :style="{ '--range-pct': `${Math.round(f.overlay.opacity * 100)}%` }"
                        aria-label="Overlay opacity"
                        @input="updateOverlay(f, { opacity: Number(($event.target as HTMLInputElement).value) / 100 })"
                      />
                      <span class="filter-overlay-opacity-value">
                        {{ Math.round(f.overlay.opacity * 100) }}%
                      </span>
                    </label>
                  </template>
                  <span
                    v-if="filterMediaOverlays(f).length"
                    class="filter-overlay-media-tag"
                    :title="filterMediaOverlays(f).map((layer) => layer.mediaName).join(', ')"
                  >
                    {{ filterMediaOverlays(f).length }} overlay{{ filterMediaOverlays(f).length === 1 ? "" : "s" }}
                  </span>
                </div>
              </td>
              <td>
                <button
                  v-if="!store.isDefaultFilter(f.id)"
                  type="button"
                  class="filters-table-delete"
                  aria-label="Delete filter"
                  title="Delete"
                  @click="removeFilter(f.id)"
                >
                  ×
                </button>
                <span v-else class="filters-table-action-placeholder">—</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <aside class="filters-studio-side">
        <div v-if="editingFilter" class="filter-adjust">
          <h3 class="filter-adjust-title">Filter</h3>
          <div class="filter-adjust-row filter-adjust-row--available">
            <span>Available for</span>
            <div class="filter-available-pills">
              <button
                type="button"
                class="filter-pill"
                :class="{ 'filter-pill--on': !editingFilter.boothModes?.length }"
                @click="store.setFilterBoothModes(editingFilter.id, [])"
              >
                All types
              </button>
              <button
                v-for="mode in (['enclose', 'newspaper', 'receipt', 'polaroid'] as const)"
                :key="mode"
                type="button"
                class="filter-pill"
                :class="{ 'filter-pill--on': editingFilter.boothModes?.includes(mode) }"
                @click="
                  (() => {
                    const cur = editingFilter.boothModes ?? [];
                    const next = cur.includes(mode)
                      ? cur.filter((m) => m !== mode)
                      : [...cur, mode];
                    store.setFilterBoothModes(editingFilter.id, next);
                  })()
                "
              >
                {{ mode.charAt(0).toUpperCase() + mode.slice(1) }}
              </button>
            </div>
          </div>
        </div>
        <div v-if="editingFilter" class="filter-adjust">
          <MediaOverlayList
            title="Media overlays"
            :rows="editingOverlayRows"
            @update="onEditingOverlayUpdate"
            @delete="onEditingOverlayDelete"
            @delete-all="removeAllFilterMedia(editingFilter)"
            @video-error="onFilterMediaVideoError"
          />
          <div
            class="upload-card upload-card--thumb"
            :class="{ 'upload-card--busy': filterMediaBusy }"
            role="button"
            tabindex="0"
            aria-label="Add PNG, JPEG, MP4, or MOV overlays"
            @click="triggerFilterMediaUpload"
            @keydown.enter.prevent="triggerFilterMediaUpload"
            @keydown.space.prevent="triggerFilterMediaUpload"
          >
            <input
              ref="filterMediaInputRef"
              type="file"
              multiple
              :accept="FILTER_MEDIA_ACCEPT"
              class="upload-card-input"
              aria-hidden="true"
              tabindex="-1"
              @change="onFilterMediaChange"
              @click.stop
            />
            <span class="upload-card-text">
              {{ filterMediaBusy ? "Saving…" : "PNG / JPEG / MP4 / MOV" }}
            </span>
          </div>
          <p v-if="filterMediaError" class="booth-warning">{{ filterMediaError }}</p>
        </div>
        <div v-if="editingFilter" class="filter-adjust">
          <h3 class="filter-adjust-title">Adjustments</h3>
          <label class="filter-adjust-row">
            <span>Grain</span>
            <input
              type="range"
              min="0"
              max="100"
              step="1"
              :value="editingAdj.grain"
              :style="{ '--range-pct': adjPct(editingAdj.grain, 0, 100) }"
              @input="updateAdjustment('grain', Number(($event.target as HTMLInputElement).value))"
            />
            <input
              type="number"
              class="filter-adjust-value-input"
              min="0"
              max="100"
              step="1"
              :value="editingAdj.grain"
              aria-label="Grain value"
              @change="updateAdjustmentFromInput('grain', ($event.target as HTMLInputElement).value, 0, 100)"
              @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
            />
          </label>
          <label class="filter-adjust-row">
            <span>Exposure</span>
            <input
              type="range"
              min="-4"
              max="4"
              step="0.05"
              :value="editingAdj.exposure"
              :style="{ '--range-pct': adjPct(editingAdj.exposure, -4, 4) }"
              @input="updateAdjustment('exposure', Number(($event.target as HTMLInputElement).value))"
            />
            <input
              type="number"
              class="filter-adjust-value-input"
              min="-4"
              max="4"
              step="0.05"
              :value="editingAdj.exposure"
              aria-label="Exposure value"
              @change="updateAdjustmentFromInput('exposure', ($event.target as HTMLInputElement).value, -4, 4)"
              @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
            />
          </label>
          <label class="filter-adjust-row">
            <span>Levels</span>
            <input
              type="range"
              min="-100"
              max="100"
              step="1"
              :value="editingAdj.levels"
              :style="{ '--range-pct': adjPct(editingAdj.levels, -100, 100) }"
              @input="updateAdjustment('levels', Number(($event.target as HTMLInputElement).value))"
            />
            <input
              type="number"
              class="filter-adjust-value-input"
              min="-100"
              max="100"
              step="1"
              :value="editingAdj.levels"
              aria-label="Levels value"
              @change="updateAdjustmentFromInput('levels', ($event.target as HTMLInputElement).value, -100, 100)"
              @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
            />
          </label>
          <label class="filter-adjust-row">
            <span>Contrast</span>
            <input
              type="range"
              min="-100"
              max="100"
              step="1"
              :value="editingAdj.contrast"
              :style="{ '--range-pct': adjPct(editingAdj.contrast, -100, 100) }"
              @input="updateAdjustment('contrast', Number(($event.target as HTMLInputElement).value))"
            />
            <input
              type="number"
              class="filter-adjust-value-input"
              min="-100"
              max="100"
              step="1"
              :value="editingAdj.contrast"
              aria-label="Contrast value"
              @change="updateAdjustmentFromInput('contrast', ($event.target as HTMLInputElement).value, -100, 100)"
              @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
            />
          </label>
          <label class="filter-adjust-row">
            <span>Shadows</span>
            <input
              type="range"
              min="-100"
              max="100"
              step="1"
              :value="editingAdj.shadows"
              :style="{ '--range-pct': adjPct(editingAdj.shadows, -100, 100) }"
              @input="updateAdjustment('shadows', Number(($event.target as HTMLInputElement).value))"
            />
            <input
              type="number"
              class="filter-adjust-value-input"
              min="-100"
              max="100"
              step="1"
              :value="editingAdj.shadows"
              aria-label="Shadows value"
              @change="updateAdjustmentFromInput('shadows', ($event.target as HTMLInputElement).value, -100, 100)"
              @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
            />
          </label>
          <label class="filter-adjust-row">
            <span>Saturation</span>
            <input
              type="range"
              min="-100"
              max="100"
              step="1"
              :value="editingAdj.saturation"
              :style="{ '--range-pct': adjPct(editingAdj.saturation, -100, 100) }"
              @input="updateAdjustment('saturation', Number(($event.target as HTMLInputElement).value))"
            />
            <input
              type="number"
              class="filter-adjust-value-input"
              min="-100"
              max="100"
              step="1"
              :value="editingAdj.saturation"
              aria-label="Saturation value"
              @change="updateAdjustmentFromInput('saturation', ($event.target as HTMLInputElement).value, -100, 100)"
              @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
            />
          </label>
          <label class="filter-adjust-row">
            <span>Vignette</span>
            <input
              type="range"
              min="-100"
              max="100"
              step="1"
              :value="editingAdj.vignette"
              :style="{ '--range-pct': adjPct(editingAdj.vignette, -100, 100) }"
              @input="updateAdjustment('vignette', Number(($event.target as HTMLInputElement).value))"
            />
            <input
              type="number"
              class="filter-adjust-value-input"
              min="-100"
              max="100"
              step="1"
              :value="editingAdj.vignette"
              aria-label="Vignette value"
              @change="updateAdjustmentFromInput('vignette', ($event.target as HTMLInputElement).value, -100, 100)"
              @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
            />
          </label>
          <label class="filter-adjust-row">
            <span>Glow</span>
            <input
              type="range"
              min="0"
              max="100"
              step="1"
              :value="editingAdj.glow"
              :style="{ '--range-pct': adjPct(editingAdj.glow, 0, 100) }"
              @input="updateAdjustment('glow', Number(($event.target as HTMLInputElement).value))"
            />
            <input
              type="number"
              class="filter-adjust-value-input"
              min="0"
              max="100"
              step="1"
              :value="editingAdj.glow"
              aria-label="Glow value"
              @change="updateAdjustmentFromInput('glow', ($event.target as HTMLInputElement).value, 0, 100)"
              @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
            />
          </label>
          <div class="filter-adjust-row filter-adjust-row--available">
            <span>Available for</span>
            <div class="filter-available-pills">
              <button
                type="button"
                class="filter-pill"
                :class="{ 'filter-pill--on': !editingFilter.boothModes?.length }"
                @click="store.setFilterBoothModes(editingFilter.id, [])"
              >
                All types
              </button>
              <button
                v-for="mode in (['enclose', 'newspaper', 'receipt', 'polaroid'] as const)"
                :key="mode"
                type="button"
                class="filter-pill"
                :class="{ 'filter-pill--on': editingFilter.boothModes?.includes(mode) }"
                @click="
                  (() => {
                    const cur = editingFilter.boothModes ?? [];
                    const next = cur.includes(mode)
                      ? cur.filter((m) => m !== mode)
                      : [...cur, mode];
                    store.setFilterBoothModes(editingFilter.id, next);
                  })()
                "
              >
                {{ mode.charAt(0).toUpperCase() + mode.slice(1) }}
              </button>
            </div>
          </div>
        </div>
      </aside>
      </div>
    </AdminFormModal>

    <AdminFormModal
      v-model:open="showCameraFrameModal"
      title="Camera frame"
      description="Choose the border style: Wooden, Blur (live feed as border), Color, Custom, or No border."
    >
      <div class="camera-frame-options">
        <!-- Camera preview first, centered -->
        <div class="camera-frame-preview-wrap">
          <span class="camera-frame-preview-label">Preview</span>
          <div
            class="camera-frame-preview"
            :class="{
              'camera-frame--wooden': cameraFrameStyle === 'wooden',
              'camera-frame--blur': cameraFrameStyle === 'blur',
              'camera-frame--color': cameraFrameStyle === 'color',
              'camera-frame--svg': cameraFrameStyle === 'svg',
              'camera-frame--none': cameraFrameStyle === 'none',
            }"
            :style="
              cameraFrameStyle === 'color'
                ? { '--camera-frame-color': cameraFrameColor }
                : cameraFrameStyle === 'svg' && cameraFrameSvgUrl
                  ? { '--camera-frame-bg-image': `url(${cameraFrameSvgUrl})` }
                  : {}
            "
          >
            <div class="camera-frame-preview-inner"></div>
          </div>
        </div>

        <div class="camera-frame-dropdown-row">
          <label class="form-label" for="camera-frame-style">Frame style</label>
          <select
            id="camera-frame-style"
            class="form-select camera-frame-select"
            :value="cameraFrameStyle"
            @change="
              store.setCameraFrameStyle(
                ($event.target as HTMLSelectElement).value as CameraFrameStyle,
              )
            "
          >
            <option
              v-for="opt in CAMERA_FRAME_OPTIONS"
              :key="opt.value"
              :value="opt.value"
            >
              {{ opt.label }}
            </option>
          </select>
        </div>

        <div v-if="cameraFrameStyle === 'color'" class="camera-frame-color-row">
          <label class="form-label" for="camera-frame-color"
            >Border color</label
          >
          <div class="camera-frame-color-input-wrap">
            <input
              id="camera-frame-color"
              type="color"
              :value="cameraFrameColor"
              class="camera-frame-color-picker"
              @input="
                store.setCameraFrameColor(
                  ($event.target as HTMLInputElement).value,
                )
              "
            />
            <input
              type="text"
              :value="cameraFrameColor"
              class="camera-frame-color-text"
              placeholder="#8B7355"
              @input="
                store.setCameraFrameColor(
                  ($event.target as HTMLInputElement).value,
                )
              "
            />
          </div>
        </div>

        <div v-if="cameraFrameStyle === 'svg'" class="camera-frame-svg-row">
          <label class="form-label">Custom border image</label>
          <p class="form-hint form-hint-block">
            Upload an image or SVG to use as the camera frame border
            (tiled/repeated).
          </p>
          <div
            class="upload-card upload-card--frame-svg"
            :class="{ 'upload-card--filled': cameraFrameSvgUrl }"
            @click="triggerCameraFrameSvgInput()"
          >
            <input
              ref="cameraFrameSvgInputRef"
              type="file"
              accept="image/png,image/jpeg,image/webp,image/svg+xml"
              class="upload-card-input"
              @change="onCameraFrameSvgChange"
            />
            <template v-if="cameraFrameSvgUrl">
              <img
                :src="cameraFrameSvgUrl"
                alt="Frame"
                class="upload-card-preview"
              />
              <button
                type="button"
                class="upload-card-remove"
                aria-label="Remove"
                @click.stop="clearCameraFrameSvg"
              >
                ×
              </button>
            </template>
            <template v-else>
              <span class="upload-card-icon">+</span>
              <span class="upload-card-text">Upload image</span>
              <span class="upload-card-hint">PNG, JPEG, WebP, SVG</span>
            </template>
          </div>
        </div>
      </div>
    </AdminFormModal>

    <AdminFormModal
      v-model:open="showWebcamModal"
      title="Webcam"
      description="Choose the computer camera used when Canon detection is off, or when no Canon camera is connected."
    >
      <div class="webcam-settings">
        <video
          ref="webcamPreviewRef"
          class="webcam-preview"
          :class="{ 'webcam-preview--mirror': store.mirrorMode }"
          autoplay
          muted
          playsinline
        />
        <p v-if="webcamPreviewError" class="form-error">{{ webcamPreviewError }}</p>

        <label class="form-label" for="webcam-device">Camera</label>
        <div v-if="webcamLoading" class="printer-loading">Looking for cameras…</div>
        <select
          v-else
          id="webcam-device"
          class="form-select"
          :value="store.webcamDeviceId"
          @change="onWebcamChange"
        >
          <option value="">System default</option>
          <option
            v-for="device in webcamDevices"
            :key="device.id"
            :value="device.id"
          >
            {{ device.label }}
          </option>
        </select>
        <p v-if="webcamListError" class="form-error">{{ webcamListError }}</p>
        <p
          v-else-if="store.webcamDeviceId && !webcamDevices.some((d) => d.id === store.webcamDeviceId)"
          class="form-hint form-hint-block"
        >
          The saved camera is not connected. Choose another, or use the system default.
        </p>

        <div class="webcam-settings__actions">
          <button type="button" class="btn-clear-bg" @click="onRefreshWebcams">
            Refresh cameras
          </button>
        </div>

        <label class="set-row set-row--toggle webcam-settings__mirror">
          <span class="set-row__text">
            <span class="set-row__title">Mirror preview</span>
            <span class="set-row__value">Flip the live image left to right</span>
          </span>
          <input
            type="checkbox"
            class="set-switch"
            role="switch"
            :checked="store.mirrorMode"
            aria-label="Mirror webcam preview"
            @change="toggleWebcamMirror"
          />
        </label>
      </div>
    </AdminFormModal>

    <!-- Printer modal -->
    <AdminFormModal
      v-model:open="showPrinterModal"
      title="Printer settings"
      description="Pick primary and secondary printers. Use Configure printer to open Windows printing preferences for each slot."
      size="large"
    >
      <div class="printer-settings">
        <div class="form-row printer-settings__copies">
          <label class="form-label">Copies per session</label>
          <input
            type="number"
            min="1"
            max="10"
            :value="store.printCopies"
            class="form-input form-input--short"
            @change="updateCopies"
          />
        </div>

        <div v-if="printerLoading" class="printer-loading">Loading printers…</div>
        <div v-else-if="printerError" class="printer-error">{{ printerError }}</div>
        <template v-else>
          <div class="printer-slots-grid">
            <!-- Primary slot -->
            <div class="printer-slot-card">
              <h4 class="printer-slot-card__title">Primary</h4>
              <p class="form-hint form-hint-block">
                Default slot for templates. Can be the same device as Secondary.
              </p>
              <label class="form-sublabel">Printer</label>
              <select
                class="form-select printer-slot-select"
                :value="store.primaryPrinterName"
                @change="onPrimaryPrinterChange"
              >
                <option value="">System default printer</option>
                <option
                  v-for="p in availablePrinters"
                  :key="'primary-' + p.name"
                  :value="p.name"
                >
                  {{ p.displayName || p.name }}{{ p.isDefault ? " (default)" : "" }}
                </option>
              </select>

              <div class="printer-configure-row">
                <button
                  type="button"
                  class="open-printer-props-btn"
                  :disabled="openingPrinterProps !== null"
                  @click="configurePrinterSlot('primary')"
                >
                  {{
                    openingPrinterProps === "primary"
                      ? "Opening…"
                      : "Configure printer"
                  }}
                </button>
              <p class="form-hint form-hint-block">
                Opens Windows printing preferences for this printer.
              </p>
            </div>
          </div>

            <!-- Secondary slot -->
            <div class="printer-slot-card">
              <h4 class="printer-slot-card__title">Secondary</h4>
              <p class="form-hint form-hint-block">
                Same printer as Primary is fine, or another device / queue with
                different preferences.
              </p>
              <label class="form-sublabel">Printer</label>
              <select
                class="form-select printer-slot-select"
                :value="store.secondaryPrinterName"
                @change="onSecondaryPrinterChange"
              >
                <option value="">Same as primary</option>
                <option
                  v-for="p in availablePrinters"
                  :key="'secondary-' + p.name"
                  :value="p.name"
                >
                  {{ p.displayName || p.name }}{{ p.isDefault ? " (default)" : "" }}
                </option>
              </select>

              <div class="printer-configure-row">
                <button
                  type="button"
                  class="open-printer-props-btn"
                  :disabled="openingPrinterProps !== null"
                  @click="configurePrinterSlot('secondary')"
                >
                  {{
                    openingPrinterProps === "secondary"
                      ? "Opening…"
                      : "Configure printer"
                  }}
                </button>
                <p class="form-hint form-hint-block">
                  Opens Windows printing preferences for this printer.
                </p>
              </div>
            </div>
          </div>

          <div class="printer-settings__footer">
            <p v-if="openPrinterError" class="printer-error">{{ openPrinterError }}</p>
            <p v-if="availablePrinters.length === 0" class="printer-empty">
              No printers found. Make sure a printer is installed on this machine.
            </p>
            <button type="button" class="btn-refresh" @click="loadPrinters">
              ↻ Refresh
            </button>
          </div>
        </template>
      </div>
    </AdminFormModal>

    <AdminFormModal
      v-model:open="showTemplatesModal"
      title="Templates"
      description="Click a template to edit it in the same layout as adding a new one. Add new template to create a layout."
      size="large"
    >
      <div class="templates-grid">
        <div
          v-for="t in store.templates"
          :key="t.id"
          class="template-card template-card--custom"
          :class="{ 'template-card--inactive': t.isActive === false }"
          @click="openLayoutEditor(t)"
        >
          <TemplatePreview :template="t" size="mini" prefer-active-thumbnail />
          <p class="template-label">{{ t.name }}</p>
          <p class="template-meta">
            {{ templatePriceLabel(t.id) }} · {{ t.photoCount }} shot{{
              t.photoCount === 1 ? "" : "s"
            }}
          </p>
          <p class="template-booths">{{ templateBoothLabel(t) }}</p>

          <div
            class="template-status-badge"
            :class="{
              'status-active': t.isActive !== false,
              'status-inactive': t.isActive === false,
            }"
          >
            <span class="status-dot"></span>
            <span class="status-text">{{
              t.isActive !== false ? "Active" : "Inactive"
            }}</span>
          </div>
        </div>

        <!-- LumaBooth Print Layout: add a PNG overlay, place photo boxes,
             Import / Export on that same screen. -->
        <div v-if="TEMPLATE_UPLOAD_ENABLED" class="add-template-cluster">
          <div
            class="template-card add-template-card"
            @click="openAddTemplateModal"
          >
            <div class="add-template-placeholder">
              <span class="add-icon">+</span>
              <span class="add-text">Add new template</span>
            </div>
          </div>
        </div>
      </div>
      <p v-if="templateImportError" class="form-error">{{ templateImportError }}</p>

      <!-- Add / edit template: layout canvas beside a grouped settings
           panel; stacks into one column on narrow or portrait screens. -->
      <div
        v-if="TEMPLATE_UPLOAD_ENABLED && showAddTemplateModal"
        class="modal-overlay"
        @click.self="closeAddTemplateModal"
      >
        <div
          class="modal add-template-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="tpl-edit-title"
          @keydown.esc="closeAddTemplateModal"
        >
          <header class="tpl-head">
            <div class="tpl-head__titles">
              <h3 id="tpl-edit-title" class="tpl-head__title">
                {{ addTemplateEditId ? "Edit template" : "New template" }}
              </h3>
              <p class="tpl-head__meta">
                {{ shotPlan.shots }} shot{{ shotPlan.shots === 1 ? "" : "s" }}
                · {{ currentTemplatePaperSpec.label }}
                · {{ templateBoothLabel({ boothModes: newTemplateBoothModes }) }}
              </p>
            </div>
            <button
              type="button"
              class="tpl-head__close"
              aria-label="Close"
              @click="closeAddTemplateModal"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true">
                <path d="M6 6l12 12M18 6L6 18" stroke-linecap="round" />
              </svg>
            </button>
          </header>

          <form
            id="add-template-form"
            class="add-template-form tpl-body"
            @submit.prevent="submitAddTemplate"
          >
            <div class="tpl-stage">
              <TemplateLayoutEditor
                :key="addTemplateEditId || 'new-template'"
                ref="layoutEditorRef"
                v-model="newTemplateCells"
                :photo-count="shotPlan.shots"
                :frame-image-url="
                  newTemplateBackgroundUrl
                    ? undefined
                    : newTemplateFrameImageUrl ||
                      fixedPolaroidFrameUrl({
                        boothModes: newTemplateBoothModes,
                        layout:
                          newTemplatePaperOrientation === 'landscape'
                            ? 'horizontal'
                            : 'vertical',
                        paperSize: newTemplatePaperSize,
                        paperWidthIn: newTemplatePaperWidthIn,
                        paperHeightIn: newTemplatePaperHeightIn,
                      }) ||
                      undefined
                "
                :sheet-background-url="newTemplateBackgroundUrl || undefined"
                :paper-size="newTemplatePaperSize"
                :paper-width-in="newTemplatePaperWidthIn"
                :paper-height-in="newTemplatePaperHeightIn"
                :frame-rows="newTemplateFrameRows"
                :frame-cols="newTemplateFrameCols"
                :layout-name="newTemplateName"
                :cell-margin="newTemplateCellMargin"
                :cell-gap="newTemplateCellGap"
                :cell-zoom="newTemplateCellZoom"
                :cell-offset-x="newTemplateOffsetX"
                :cell-offset-y="newTemplateOffsetY"
                :fit-mode="newTemplateFitMode"
                embedded
                @slot-zoom-state="onSlotZoomState"
                @update:frame-image-url="(url) => { newTemplateFrameImageUrl = url; }"
                @update:background-image-url="(url) => { newTemplateBackgroundUrl = url; if (url) newTemplateFrameImageUrl = ''; }"
                @update:paper-size="(size) => { applyPaperSizeToForm(size); }"
                @update:photo-count="(n) => { newTemplateShots = n; }"
                @update:layout-name="(n) => { if (n) newTemplateName = n; }"
              />
            </div>

            <div class="tpl-panel">
              <section class="tpl-sec" aria-labelledby="tpl-sec-details">
                <h4 id="tpl-sec-details" class="tpl-sec__title">Details</h4>
                <div class="tpl-grid tpl-grid--name">
                  <label class="tpl-field">
                    <span class="tpl-label">Name</span>
                    <input
                      id="template-name-input"
                      v-model="newTemplateName"
                      type="text"
                      class="form-input"
                      placeholder="e.g. My Strip 5"
                      required
                    />
                  </label>
                  <label class="tpl-field">
                    <span class="tpl-label">Price (₱)</span>
                    <input
                      v-model.number="newTemplatePrice"
                      type="number"
                      class="form-input"
                      min="0"
                      step="0.01"
                      placeholder="0"
                    />
                  </label>
                </div>
                <div class="tpl-field">
                  <span id="tpl-booth-label" class="tpl-label">Available for</span>
                  <div class="tpl-chips" role="group" aria-labelledby="tpl-booth-label">
                    <button
                      type="button"
                      class="tpl-chip"
                      :class="{ 'is-on': !newTemplateBoothModes.length }"
                      :aria-pressed="!newTemplateBoothModes.length"
                      @click="toggleTemplateBoothMode(null)"
                    >
                      All types
                    </button>
                    <button
                      v-for="m in BOOTH_MODES"
                      :key="m.id"
                      type="button"
                      class="tpl-chip"
                      :class="{ 'is-on': newTemplateBoothModes.includes(m.id) }"
                      :aria-pressed="newTemplateBoothModes.includes(m.id)"
                      :title="m.label"
                      @click="toggleTemplateBoothMode(m.id)"
                    >
                      {{ m.short }}
                    </button>
                  </div>
                  <p class="tpl-hint">{{ templateBoothHint }}</p>
                </div>
                <label v-if="polaroidTemplate" class="tpl-field">
                  <span class="tpl-label">Maximum shots</span>
                  <input
                    v-model.number="newTemplateMaxShots"
                    type="number"
                    class="form-input"
                    min="1"
                    max="20"
                    step="1"
                    aria-label="Maximum polaroid shots"
                  />
                  <p class="tpl-hint">
                    Polaroid shooting uses this count, not the number of cells.
                  </p>
                </label>
              </section>

              <section class="tpl-sec" aria-labelledby="tpl-sec-paper">
                <h4 id="tpl-sec-paper" class="tpl-sec__title">
                  Paper
                  <span class="tpl-sec__aside">
                    {{ currentTemplatePaperSpec.width }}×{{ currentTemplatePaperSpec.height }}px
                  </span>
                </h4>
                <div class="tpl-grid tpl-grid--2">
                  <label class="tpl-field">
                    <span class="tpl-label">Size</span>
                    <select
                      class="form-select"
                      :value="newTemplatePaperFamily"
                      aria-label="Default template size"
                      @change="
                        selectPaperFamily(
                          ($event.target as HTMLSelectElement).value as PaperFamily,
                        )
                      "
                    >
                      <option
                        v-for="opt in PAPER_FAMILY_OPTIONS"
                        :key="opt.value"
                        :value="opt.value"
                      >
                        {{ opt.hint ? `${opt.label} — ${opt.hint}` : opt.label }}
                      </option>
                    </select>
                  </label>
                  <label class="tpl-field">
                    <span class="tpl-label">Orientation</span>
                    <select
                      class="form-select"
                      :value="newTemplatePaperOrientation"
                      :disabled="newTemplatePaperFamily === '2x6'"
                      aria-label="Template orientation"
                      @change="
                        selectPaperOrientation(
                          ($event.target as HTMLSelectElement).value as PaperOrientation,
                        )
                      "
                    >
                      <option value="portrait">Portrait</option>
                      <option value="landscape">Landscape</option>
                    </select>
                  </label>
                </div>
                <div class="tpl-grid tpl-grid--size">
                  <label class="tpl-field">
                    <span class="tpl-label">Width (in)</span>
                    <input
                      v-model.number="newTemplatePaperWidthIn"
                      type="number"
                      class="form-input"
                      min="0.5"
                      max="24"
                      step="0.01"
                      aria-label="Template width in inches"
                      @change="onCustomSizeInput"
                    />
                  </label>
                  <span class="tpl-x" aria-hidden="true">×</span>
                  <label class="tpl-field">
                    <span class="tpl-label">Height (in)</span>
                    <input
                      v-model.number="newTemplatePaperHeightIn"
                      type="number"
                      class="form-input"
                      min="0.5"
                      max="24"
                      step="0.01"
                      aria-label="Template height in inches"
                      @change="onCustomSizeInput"
                    />
                  </label>
                </div>
                <label class="tpl-field">
                  <span class="tpl-label">Print on</span>
                  <select
                    v-model="newTemplatePrinterSlot"
                    class="form-select"
                    aria-label="Printer for this template"
                  >
                    <option value="primary">
                      Primary — {{ store.primaryPrinterName || "System default" }}
                    </option>
                    <option value="secondary">
                      Secondary —
                      {{ store.secondaryPrinterName || "Falls back to primary" }}
                    </option>
                  </select>
                </label>
                <p
                  v-if="templatePaperNote"
                  class="tpl-hint"
                  :class="{ 'tpl-hint--warn': templatePaperNote.warn }"
                >
                  {{ templatePaperNote.text }}
                </p>
              </section>

              <section class="tpl-sec" aria-labelledby="tpl-sec-photos">
                <h4 id="tpl-sec-photos" class="tpl-sec__title">
                  Photos
                  <span class="tpl-sec__aside">
                    {{ shotPlan.shots }} shot{{ shotPlan.shots === 1 ? "" : "s" }}<template
                      v-if="shotPlan.cells > shotPlan.shots"
                    > · {{ shotPlan.cells }} windows</template>
                  </span>
                </h4>
                <div class="tpl-grid tpl-grid--4">
                  <label class="tpl-field">
                    <span class="tpl-label">Rows</span>
                    <input
                      v-model.number="newTemplateFrameRows"
                      type="number"
                      class="form-input"
                      min="1"
                      :max="GRID_AXIS_MAX"
                    />
                  </label>
                  <label class="tpl-field">
                    <span class="tpl-label">Cols</span>
                    <input
                      v-model.number="newTemplateFrameCols"
                      type="number"
                      class="form-input"
                      min="1"
                      :max="GRID_AXIS_MAX"
                    />
                  </label>
                  <label class="tpl-field">
                    <span class="tpl-label">Margin</span>
                    <input
                      v-model.number="newTemplateCellMargin"
                      type="number"
                      class="form-input"
                      min="0"
                      aria-label="Margin in pixels"
                    />
                  </label>
                  <label class="tpl-field">
                    <span class="tpl-label">Gap</span>
                    <input
                      v-model.number="newTemplateCellGap"
                      type="number"
                      class="form-input"
                      min="0"
                      aria-label="Gap in pixels"
                    />
                  </label>
                </div>
                <div class="tpl-field">
                  <span id="tpl-fit-label" class="tpl-label">Photo fit</span>
                  <div class="tpl-seg" role="group" aria-labelledby="tpl-fit-label">
                    <button
                      type="button"
                      :class="{ 'is-on': newTemplateFitMode === 'contain' }"
                      :aria-pressed="newTemplateFitMode === 'contain'"
                      @click="newTemplateFitMode = 'contain'"
                    >
                      Whole photo
                    </button>
                    <button
                      type="button"
                      :class="{ 'is-on': newTemplateFitMode === 'cover' }"
                      :aria-pressed="newTemplateFitMode === 'cover'"
                      @click="newTemplateFitMode = 'cover'"
                    >
                      Fill window
                    </button>
                  </div>
                </div>
                <label class="tpl-field">
                  <span class="tpl-label">{{ templateZoomLabel }}</span>
                  <input
                    :value="templateZoomValue"
                    type="range"
                    class="form-range"
                    min="0.5"
                    max="2"
                    step="0.01"
                    :style="{ '--range-pct': `${((templateZoomValue - 0.5) / 1.5) * 100}%` }"
                    @pointerdown="onTemplateZoomPointerDown"
                    @pointerup="onTemplateZoomPointerUp"
                    @pointercancel="onTemplateZoomPointerUp"
                    @input="onTemplateZoomInput"
                  />
                </label>
                <div class="tpl-grid tpl-grid--2">
                  <label class="tpl-field">
                    <span class="tpl-label">{{ templateAcrossLabel }}</span>
                    <input
                      :value="templateOffsetXValue"
                      type="range"
                      class="form-range"
                      min="-50"
                      max="50"
                      step="1"
                      :style="{ '--range-pct': `${templateOffsetXValue + 50}%` }"
                      @pointerdown="onTemplateZoomPointerDown"
                      @pointerup="onTemplateZoomPointerUp"
                      @pointercancel="onTemplateZoomPointerUp"
                      @input="onTemplateOffsetInput('x', $event)"
                    />
                  </label>
                  <label class="tpl-field">
                    <span class="tpl-label">{{ templateDownLabel }}</span>
                    <input
                      :value="templateOffsetYValue"
                      type="range"
                      class="form-range"
                      min="-50"
                      max="50"
                      step="1"
                      :style="{ '--range-pct': `${templateOffsetYValue + 50}%` }"
                      @pointerdown="onTemplateZoomPointerDown"
                      @pointerup="onTemplateZoomPointerUp"
                      @pointercancel="onTemplateZoomPointerUp"
                      @input="onTemplateOffsetInput('y', $event)"
                    />
                  </label>
                </div>
                <p class="cell-preview" :class="{ 'cell-preview--warn': cellSizeWarning }">
                  Each photo prints ~{{ cellPreview.cellWIn.toFixed(1) }}" ×
                  {{ cellPreview.cellHIn.toFixed(1) }}".
                  <template v-if="cellSizeWarning"> {{ cellSizeWarning }}</template>
                </p>
              </section>

              <section class="tpl-sec" aria-labelledby="tpl-sec-art">
                <h4 id="tpl-sec-art" class="tpl-sec__title">Artwork</h4>
                <div class="tpl-art">
                  <div class="tpl-art__item">
                    <span class="tpl-label">{{
                      newTemplatePaperOrientation === "portrait" ? "Background" : "Frame"
                    }}</span>
                    <div
                      class="upload-card tpl-tile"
                      :class="{
                        'upload-card--filled':
                          newTemplatePaperOrientation === 'portrait'
                            ? newTemplateBackgroundUrl
                            : newTemplateFrameImageUrl,
                      }"
                      role="button"
                      tabindex="0"
                      :aria-label="
                        newTemplatePaperOrientation === 'portrait'
                          ? 'Background photo for the portrait sheet'
                          : 'Frame image, PNG with transparent windows'
                      "
                      @click="triggerFrameInput()"
                      @keydown.enter.prevent="triggerFrameInput()"
                    >
                      <input
                        ref="frameImageInputRef"
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/svg+xml"
                        class="upload-card-input"
                        @change="onFrameImageChange"
                      />
                      <template v-if="newTemplatePaperOrientation === 'portrait' ? newTemplateBackgroundUrl : newTemplateFrameImageUrl">
                        <img
                          :src="newTemplatePaperOrientation === 'portrait' ? newTemplateBackgroundUrl : newTemplateFrameImageUrl"
                          alt="Sheet artwork"
                          class="upload-card-preview"
                        />
                        <button
                          type="button"
                          class="upload-card-remove"
                          aria-label="Remove frame image"
                          @click.stop="clearFrameImage"
                        >
                          ×
                        </button>
                      </template>
                      <template v-else>
                        <span class="upload-card-icon">+</span>
                        <span class="upload-card-hint">Transparent PNG</span>
                      </template>
                    </div>
                  </div>
                  <div class="tpl-art__item">
                    <span class="tpl-label">Thumbnail</span>
                    <div
                      class="upload-card tpl-tile"
                      :class="{ 'upload-card--filled': newTemplateThumbnailDefaultUrl }"
                      role="button"
                      tabindex="0"
                      aria-label="Thumbnail shown on the template screen"
                      @click="triggerThumbnailDefaultInput()"
                      @keydown.enter.prevent="triggerThumbnailDefaultInput()"
                    >
                      <input
                        ref="thumbnailDefaultInputRef"
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/svg+xml"
                        class="upload-card-input"
                        @change="onThumbnailDefaultChange"
                      />
                      <template v-if="newTemplateThumbnailDefaultUrl">
                        <img :src="newTemplateThumbnailDefaultUrl" alt="Default" class="upload-card-preview" />
                        <button
                          type="button"
                          class="upload-card-remove"
                          aria-label="Remove thumbnail"
                          @click.stop="clearThumbnailDefault"
                        >
                          ×
                        </button>
                      </template>
                      <template v-else>
                        <span class="upload-card-icon">+</span>
                        <span class="upload-card-hint">Default</span>
                      </template>
                    </div>
                  </div>
                  <div class="tpl-art__item">
                    <span class="tpl-label">Selected</span>
                    <div
                      class="upload-card tpl-tile"
                      :class="{ 'upload-card--filled': newTemplateThumbnailActiveUrl }"
                      role="button"
                      tabindex="0"
                      aria-label="Thumbnail shown when the template is selected"
                      @click="triggerThumbnailActiveInput()"
                      @keydown.enter.prevent="triggerThumbnailActiveInput()"
                    >
                      <input
                        ref="thumbnailActiveInputRef"
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/svg+xml"
                        class="upload-card-input"
                        @change="onThumbnailActiveChange"
                      />
                      <template v-if="newTemplateThumbnailActiveUrl">
                        <img :src="newTemplateThumbnailActiveUrl" alt="Active" class="upload-card-preview" />
                        <button
                          type="button"
                          class="upload-card-remove"
                          aria-label="Remove selected thumbnail"
                          @click.stop="clearThumbnailActive"
                        >
                          ×
                        </button>
                      </template>
                      <template v-else>
                        <span class="upload-card-icon">+</span>
                        <span class="upload-card-hint">Active</span>
                      </template>
                    </div>
                  </div>
                </div>

                <MediaOverlayList
                  variant="field"
                  title="Media overlays"
                  :rows="layoutOverlayRows"
                  @update="onLayoutOverlayUpdate"
                  @delete="onLayoutOverlayDelete"
                  @delete-all="removeAllLayoutMedia"
                />
                <button
                  type="button"
                  class="tpl-add-overlay"
                  :disabled="layoutMediaBusy"
                  @click="triggerLayoutMediaUpload"
                >
                  {{ layoutMediaBusy ? "Saving…" : "+ Add overlay" }}
                  <span class="tpl-add-overlay__hint">PNG, JPEG, MP4, MOV</span>
                </button>
                <input
                  ref="layoutMediaInputRef"
                  type="file"
                  multiple
                  accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/quicktime,video/webm,.png,.jpg,.jpeg,.webp,.gif,.mp4,.mov,.m4v,.webm"
                  class="upload-card-input"
                  aria-hidden="true"
                  tabindex="-1"
                  @change="onLayoutMediaChange"
                />
                <p v-if="layoutMediaError" class="booth-warning">{{ layoutMediaError }}</p>
              </section>
            </div>
          </form>

          <footer class="tpl-foot">
            <div class="tpl-foot__side">
              <button
                v-if="addTemplateEditing"
                type="button"
                class="btn btn-secondary"
                @click="toggleAddTemplateActive"
              >
                {{ addTemplateEditingIsActive ? "Set inactive" : "Set active" }}
              </button>
              <button
                v-if="addTemplateEditing && !store.isBuiltinTemplate(addTemplateEditing.id)"
                type="button"
                class="btn btn-danger"
                @click="deleteAddTemplate"
              >
                Delete
              </button>
            </div>
            <div class="tpl-foot__main">
              <button type="button" class="btn btn-secondary" @click="closeAddTemplateModal">
                Cancel
              </button>
              <button type="submit" form="add-template-form" class="btn btn-primary">
                {{ addTemplateEditId ? "Save template" : "Add template" }}
              </button>
            </div>
          </footer>
        </div>
      </div>
    </AdminFormModal>

  </div>
</template>

<style scoped>
.tab-content {
  flex: 1;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 1.5rem;
}

.section {
  background: transparent;
  border-radius: 12px;
  padding: 1.25rem;
}

.section-title {
  font-family: var(--font-display);
  font-size: 1.25rem;
  font-weight: 600;
  color: var(--color-brown-dark);
  margin: 0 0 0.5rem 0;
}

.section-desc {
  font-family: var(--font-body);
  font-size: 0.9rem;
  color: var(--color-brown-light);
  margin: 0 0 1rem 0;
}

.general-container {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.general-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 1rem;
}

.fonts-uploads {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.75rem;
}

@media (max-width: 500px) {
  .fonts-uploads {
    grid-template-columns: 1fr;
  }
}

.font-library {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
  margin-top: 1rem;
}

.font-library__hint {
  margin: 0;
  font-family: var(--font-body);
  font-size: 0.8rem;
  color: var(--color-brown);
}

.font-library__list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}

.font-library__item {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  min-width: 0;
  padding: 0.35rem 0.5rem;
  background: var(--color-cream);
  border: 1px solid var(--color-brown-light);
  border-radius: 8px;
}

.font-library__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-brown-dark);
}

.font-library__add {
  align-self: flex-start;
  padding: 0.4rem 0.75rem;
  font-family: var(--font-display);
  font-size: 0.85rem;
  font-weight: 600;
  color: var(--color-brown-dark);
  background: var(--color-cream);
  border: 2px solid var(--color-brown-light);
  border-radius: 8px;
  cursor: pointer;
}

.font-library__add:hover {
  border-color: var(--color-brown);
}

@media (max-width: 1100px) {
  .general-grid {
    grid-template-columns: repeat(3, 1fr);
  }
}

@media (max-width: 900px) {
  .general-grid {
    grid-template-columns: repeat(2, 1fr);
  }
}

@media (max-width: 500px) {
  .general-grid {
    grid-template-columns: 1fr;
  }
}

/* Live view of the middleware's own window */
.mw-view {
  margin-top: 0.9rem;
  border: 1px solid var(--color-cream-dark);
  border-radius: 8px;
  overflow: hidden;
  background: #1c1c1c;
}
.mw-view-bar {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.4rem 0.7rem;
  background: #2a2622;
  color: #efe7db;
  font-size: 0.75rem;
}
.mw-view-name {
  font-weight: 700;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.mw-view-note {
  opacity: 0.7;
  white-space: nowrap;
}
.mw-view-video {
  display: block;
  width: 100%;
  max-height: 460px;
  object-fit: contain;
  background: #101010;
}

/* ── Payment middleware status panel ── */
.bridge-pill {
  display: inline-block;
  margin-left: 0.6rem;
  padding: 0.15rem 0.55rem;
  border-radius: 999px;
  font-size: 0.72rem;
  font-weight: 700;
  letter-spacing: 0.03em;
  text-transform: uppercase;
  vertical-align: middle;
}
.bridge-pill--good { background: #e0f0e2; color: #2f6b39; }
.bridge-pill--warn { background: #fdf0d8; color: #8a6318; }
.bridge-pill--bad { background: #f8e2e0; color: #9a3b32; }
.bridge-pill--idle { background: #eceae4; color: #6b6157; }

.bridge-facts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 0.6rem 1rem;
  margin: 0.9rem 0 0.6rem;
}
.bridge-facts dt {
  font-size: 0.7rem;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--color-brown-light);
  font-weight: 700;
}
.bridge-facts dd {
  margin: 0.15rem 0 0;
  font-size: 0.9rem;
  color: var(--color-brown-dark);
  word-break: break-word;
}

.bridge-actions {
  display: flex;
  gap: 0.6rem;
  margin-top: 0.6rem;
}

.bridge-log {
  list-style: none;
  margin: 0.9rem 0 0;
  padding: 0.6rem 0 0;
  border-top: 1px solid var(--color-cream-dark);
  font-size: 0.82rem;
}
.bridge-log li {
  display: flex;
  gap: 0.6rem;
  align-items: baseline;
  padding: 0.2rem 0;
}
.bridge-log-kind {
  min-width: 54px;
  font-weight: 700;
  text-transform: uppercase;
  font-size: 0.68rem;
}
.bridge-log-kind--paid { color: #2f6b39; }
.bridge-log-kind--partial { color: #8a6318; }
.bridge-log-kind--failed { color: #9a3b32; }
.bridge-log-kind--other { color: var(--color-brown-light); }
.bridge-log-time { color: var(--color-brown-light); }
.bridge-log-detail { color: var(--color-brown-dark); }

.general-card {
  background: var(--color-cream);
  border: 2px solid var(--color-brown-light);
  border-radius: 12px;
  padding: 1.25rem;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  min-width: 0;
}

.general-card--clickable {
  cursor: pointer;
  text-align: left;
  font: inherit;
  color: inherit;
  transition:
    border-color 0.2s ease,
    background 0.2s ease;
}

.general-card--clickable:hover {
  border-color: var(--color-brown);
  background: var(--color-cream-dark);
}

.general-card--clickable .subsection-title {
  margin: 0 0 0.25rem 0;
}

.general-card--clickable .section-desc {
  margin: 0;
  font-size: 0.85rem;
}

.customize-bg-uploads--stacked {
  grid-template-columns: 1fr;
}

.subsection-title {
  font-family: var(--font-display);
  font-size: 1.1rem;
  font-weight: 600;
  color: var(--color-brown-dark);
  margin: 0 0 0.25rem 0;
}

.title-bg-choice-row {
  display: flex;
  gap: 1.5rem;
  margin-bottom: 1rem;
}

.radio-option {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  cursor: pointer;
  font-family: var(--font-body);
  font-size: 1rem;
  color: var(--color-brown-dark);
}

.radio-input {
  width: 1.1rem;
  height: 1.1rem;
  accent-color: var(--color-brown);
  cursor: pointer;
}

.radio-label {
  user-select: none;
}

.customize-bg-uploads {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 1rem;
  margin-bottom: 0.75rem;
}

.customize-bg-uploads--single {
  grid-template-columns: 1fr;
}

.upload-card--logo {
  width: 100%;
  height: 100%;
  margin: 0 auto;
}

.upload-card--bg {
  min-height: 100px;
}

.upload-card--bg .upload-card-preview {
  object-fit: cover;
}

.upload-card--bg video.upload-card-preview {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.btn-clear-bg {
  font-family: var(--font-body);
  font-size: 0.9rem;
  color: var(--color-brown);
  background: transparent;
  border: 1px solid var(--color-brown-light);
  border-radius: 8px;
  padding: 0.4rem 0.75rem;
  cursor: pointer;
  transition: all 0.2s ease;
}

.btn-clear-bg:hover {
  background: var(--color-cream);
  border-color: var(--color-brown);
}

.btn-primary {
  padding: 0.5rem 1.25rem;
  font-size: 0.95rem;
  font-family: var(--font-display);
  font-weight: 600;
  border-radius: 8px;
  border: 2px solid var(--color-brown);
  background: linear-gradient(180deg, #e8c872 0%, #c9a227 50%, #a68520 100%);
  color: var(--color-brown-dark);
  cursor: pointer;
  transition: all 0.2s ease;
}

.btn-primary:hover {
  filter: brightness(1.05);
}

.form-error {
  color: #b23b3b;
  font-family: var(--font-body);
  font-size: 0.85rem;
  margin: 0.25rem 0 0;
}

.pin-settings-form,
.timing-settings-form {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}

.pin-settings-actions {
  display: flex;
  gap: 0.75rem;
  margin-top: 1rem;
}

.font-upload-block {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.upload-card--font {
  min-height: 100px;
}

.upload-card--font .upload-card-icon {
  font-size: 1.5rem;
  font-weight: 700;
  letter-spacing: 0.02em;
}

.filters-add-form {
  grid-area: add;
  min-width: 0;
  overflow: visible;
}

.filters-add-fieldset {
  border: 1px solid var(--color-brown-light);
  border-radius: 8px;
  padding: 0.35rem 0.75rem 0.45rem;
  background: var(--color-cream);
  margin: 0;
}

.filters-add-legend {
  font-family: var(--font-display);
  font-weight: 600;
  font-size: 0.85rem;
  color: var(--color-brown-dark);
  padding: 0 0.4rem;
}

.filters-add-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem 0.7rem;
}

.filters-add-bar .filters-name-input {
  flex: 1 1 12rem;
  max-width: 18rem;
  padding: 0.35rem 0.6rem;
  font-size: 0.88rem;
}

.filters-studio--wide .filters-add-bar .filters-name-input {
  flex: 1 1 100%;
  max-width: none;
}

.filters-studio--wide .filters-add-btn {
  margin-left: 0;
}

.filters-file-btn {
  padding: 0.35rem 0.7rem;
  font-family: var(--font-display);
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--color-brown-dark);
  background: var(--color-cream);
  border: 1.5px dashed var(--color-brown-light);
  border-radius: 7px;
  cursor: pointer;
}

.filters-file-btn:hover {
  border-color: var(--color-brown);
}

.filters-add-btn {
  padding: 0.35rem 0.9rem;
  font-size: 0.88rem;
  font-family: var(--font-display);
  font-weight: 600;
  border-radius: 7px;
  border: 2px solid var(--color-brown);
  background: linear-gradient(180deg, #e8c872 0%, #c9a227 50%, #a68520 100%);
  color: var(--color-brown-dark);
  cursor: pointer;
  margin-left: auto;
}

.filters-add-btn:hover {
  filter: brightness(1.05);
}

.filters-name-input {
  width: 100%;
  max-width: 280px;
  padding: 0.35rem 0.6rem;
  font-family: var(--font-body);
  font-size: 0.88rem;
  border: 1px solid var(--color-brown-light);
  border-radius: 6px;
  background: var(--color-bg);
  color: var(--color-brown-dark);
}

.filters-name-input::placeholder {
  color: var(--color-brown-light);
}

.filters-name-input:focus {
  outline: 2px solid var(--color-gold);
  outline-offset: 2px;
}

.filters-form-status {
  margin: 0.3rem 0 0;
  font-size: 0.8rem;
  color: var(--color-brown-dark);
}

.filters-form-status--success {
  color: #276749;
}

.filters-form-status--error {
  color: #c53030;
}

.filters-table-wrap {
  grid-area: list;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  margin-top: 0;
}

.filters-studio-preview {
  grid-area: preview;
  min-width: 0;
  min-height: 0;
  display: flex;
}

.filters-studio-side {
  grid-area: adjust;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
  touch-action: pan-y;
  padding-right: 0.15rem;
  padding-bottom: 1rem;
}

.filters-studio-side .upload-card {
  min-height: 48px;
  padding: 0.4rem 0.55rem;
}

.filters-studio-side .upload-card-preview {
  min-height: 36px;
  max-height: 48px;
}

.filters-studio-side .upload-card-text {
  font-size: 0.78rem;
}

.filters-studio--full .filters-preview-bar,
.filters-studio--full .filters-add-form,
.filters-studio--full .filters-table-wrap,
.filters-studio--full .filters-studio-side {
  display: none;
}

.filters-studio {
  display: grid;
  gap: 0.5rem 0.85rem;
  flex: 1;
  min-height: 0;
  height: 100%;
}

.filters-studio--wide {
  grid-template-columns: minmax(0, 1fr) minmax(320px, 32vw);
  /* List + adjust both get real height and scroll — auto list rows used
     to eat the panel so Glow sat below the clip with nowhere to scroll. */
  grid-template-rows: auto auto minmax(96px, 0.75fr) minmax(220px, 1.35fr);
  grid-template-areas:
    "bar bar"
    "preview add"
    "preview list"
    "preview adjust";
}

.filters-studio--full {
  grid-template-columns: 1fr;
  grid-template-rows: minmax(0, 1fr);
  grid-template-areas: "preview";
}

.filters-studio-preview--fullscreen {
  position: fixed;
  inset: 0;
  z-index: 2100;
  width: 100vw;
  height: 100vh;
  height: 100dvh;
  background: #000;
  display: flex;
  flex-direction: column;
}

.filters-studio-preview--fullscreen :deep(.flp) {
  flex: 1;
  min-height: 0;
  width: 100%;
  height: 100%;
}

.filters-fullscreen-close {
  position: absolute;
  top: 1rem;
  right: 1rem;
  z-index: 3;
  width: 48px;
  height: 48px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.55);
  color: #fff;
  font-size: 2rem;
  line-height: 1;
  cursor: pointer;
}

.filters-fullscreen-close:hover {
  background: rgba(0, 0, 0, 0.8);
}

.filters-preview-bar {
  grid-area: bar;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.75rem 1rem;
}

.filters-view-toggle {
  display: flex;
  background: var(--color-cream-dark);
  border: 2px solid var(--color-brown-light);
  border-radius: 10px;
  padding: 4px;
}

.filters-view-toggle__btn {
  padding: 0.4rem 0.9rem;
  border: none;
  background: transparent;
  color: var(--color-brown);
  cursor: pointer;
  border-radius: 8px;
  font-size: 0.88rem;
  font-family: var(--font-display);
  font-weight: 600;
}

.filters-view-toggle__btn:hover:not(.filters-view-toggle__btn--on) {
  color: var(--color-brown-dark);
}

.filters-view-toggle__btn--on {
  background: var(--color-brown-dark);
  color: var(--color-cream);
}

.filters-test-shot {
  padding: 0.4rem 0.95rem;
  border: 2px solid var(--color-brown-light);
  border-radius: 10px;
  background: #e8c56b;
  color: #3b2a14;
  cursor: pointer;
  font-size: 0.88rem;
  font-family: var(--font-display);
  font-weight: 700;
  letter-spacing: 0.03em;
}

.filters-test-shot:hover:not(:disabled) {
  background: #f0d27a;
}

.filters-test-shot:disabled {
  opacity: 0.55;
  cursor: default;
}

.filters-test-shot--fullscreen {
  position: absolute;
  top: 1rem;
  right: 4.5rem;
  z-index: 3;
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.4);
}

.filters-preview-bar-hint {
  margin: 0;
  font-size: 0.8rem;
  color: var(--color-brown);
  line-height: 1.35;
}

.filters-table tbody tr {
  cursor: pointer;
}

.filters-table-row--selected {
  background: rgba(201, 162, 39, 0.18);
}

.filters-table-row--selected:hover {
  background: rgba(201, 162, 39, 0.26);
}

.filter-adjust {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  padding: 0.5rem 0.7rem;
  border: 1px solid var(--color-brown-light);
  border-radius: 8px;
  background: var(--color-cream);
}

.filter-adjust-title {
  margin: 0;
  font-family: var(--font-display);
  font-size: 0.85rem;
  font-weight: 700;
  color: var(--color-brown-dark);
}

.filter-adjust-hint {
  margin: 0;
  font-size: 0.72rem;
  color: var(--color-brown);
  line-height: 1.3;
}

.filter-adjust-row {
  display: grid;
  grid-template-columns: 5.6rem 1fr 3.6rem;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--color-brown-dark);
}

.filter-adjust-row--name {
  grid-template-columns: 5.6rem 1fr;
}

.filters-name-input--wide {
  max-width: none;
}

.filter-adjust-row input[type="range"] {
  width: 100%;
}

.filter-adjust-value {
  font-variant-numeric: tabular-nums;
  text-align: right;
  font-weight: 600;
}

.filter-adjust-value-input {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  padding: 0.2rem 0.25rem;
  border: 1px solid color-mix(in srgb, var(--color-brown) 35%, transparent);
  border-radius: 4px;
  background: #fff;
  color: var(--color-brown-dark);
  font: inherit;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  text-align: right;
  -moz-appearance: textfield;
}

.filter-adjust-value-input::-webkit-outer-spin-button,
.filter-adjust-value-input::-webkit-inner-spin-button {
  -webkit-appearance: none;
  margin: 0;
}

.filter-adjust-value-input:focus {
  outline: 2px solid color-mix(in srgb, var(--color-brown) 45%, transparent);
  outline-offset: 1px;
}

@media (max-width: 860px) {
  .filters-studio--wide {
    grid-template-columns: 1fr;
    grid-template-rows: auto auto minmax(96px, 22vh) minmax(160px, 28vh) minmax(220px, 1fr);
    grid-template-areas:
      "bar"
      "add"
      "list"
      "preview"
      "adjust";
  }
}

.filters-table {
  width: 100%;
  border-collapse: collapse;
  font-family: var(--font-body);
  font-size: 0.8rem;
}

.filters-table th,
.filters-table td {
  padding: 0.28rem 0.45rem;
  text-align: left;
  border-bottom: 1px solid var(--color-brown-light);
}

.filters-table th {
  font-family: var(--font-display);
  font-weight: 600;
  color: var(--color-brown-dark);
  background: var(--color-cream);
}

.filters-table tbody tr:hover {
  background: var(--color-cream-dark);
}

.filters-table-row--inactive {
  opacity: 0.75;
}

.filters-table-name {
  font-weight: 600;
  color: var(--color-brown-dark);
  min-width: 8rem;
}

.filters-table-modes {
  display: block;
  margin-top: 0.15rem;
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--color-brown-light);
}

.filters-table-name-input {
  width: 100%;
  min-width: 7rem;
  padding: 0.3rem 0.5rem;
  font-family: var(--font-body);
  font-size: 0.92rem;
  font-weight: 600;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--color-brown-dark);
  box-sizing: border-box;
}

.filters-table-name-input:hover,
.filters-table-name-input:focus {
  border-color: var(--color-brown-light);
  background: var(--color-cream);
  outline: none;
}

.filters-table-name-input:focus {
  border-color: var(--color-gold);
}

/* Colour-overlay controls: colour, blend mode and opacity on one row. */
.booth-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 10px;
  font-size: 0.9rem;
  color: var(--color-brown-dark);
}

.booth-field input:not([type="range"]) {
  padding: 8px 10px;
  border: 1px solid var(--color-cream-dark);
  border-radius: 6px;
  font-family: inherit;
  font-size: 0.9rem;
}

.booth-warning {
  margin: 10px 0 0;
  font-size: 0.85rem;
  color: #b23b3b;
}

.booth-saved {
  margin: 10px 0 0;
  font-size: 0.85rem;
  opacity: 0.75;
}

.booth-save-btn {
  margin-top: 12px;
}

html[data-orientation="portrait"] .general-grid {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

/* ── Settings list ─────────────────────────────────────────────── */
.settings-content {
  padding: 1rem 1.25rem 1.5rem;
  gap: 1rem;
}

.set-row__title .bridge-pill {
  margin: 0;
}

.set-groups {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1rem 1.25rem;
  align-items: start;
}

html[data-orientation="portrait"] .set-groups {
  grid-template-columns: minmax(0, 1fr);
}

.set-group__title {
  margin: 0 0 0.4rem 0.2rem;
  font-family: var(--font-display);
  font-size: 0.78rem;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--color-brown);
}

.set-list {
  border: 1px solid var(--color-brown-light);
  border-radius: 12px;
  background: var(--color-cream);
  overflow: hidden;
}

.set-row {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  width: 100%;
  min-height: 3.25rem;
  padding: 0.55rem 0.9rem;
  border: 0;
  border-top: 1px solid rgba(139, 109, 80, 0.22);
  background: transparent;
  font: inherit;
  color: inherit;
  text-align: left;
  cursor: pointer;
  box-sizing: border-box;
  transition: background 0.15s ease;
}

.set-list > :first-child,
.set-list > :first-child > summary {
  border-top: 0;
}

.set-row:hover {
  background: rgba(92, 64, 51, 0.05);
}

.set-row:focus-visible {
  outline: 2px solid var(--color-brown);
  outline-offset: -2px;
}

.set-row__text {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
  flex: 1;
  min-width: 0;
}

.set-row__title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.4rem;
  font-family: var(--font-display);
  font-size: 0.95rem;
  font-weight: 600;
  color: var(--color-brown-dark);
}

.set-row__value {
  font-family: var(--font-body);
  font-size: 0.82rem;
  color: var(--color-brown);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.set-row__chev {
  flex-shrink: 0;
  font-size: 1.35rem;
  line-height: 1;
  color: var(--color-brown-light);
  transition: transform 0.15s ease;
}

.set-row__chev--down {
  transform: rotate(90deg);
}

.set-details[open] .set-row__chev--down {
  transform: rotate(-90deg);
}

.set-details > summary {
  list-style: none;
}

.set-details > summary::-webkit-details-marker {
  display: none;
}

.set-details {
  border-top: 1px solid rgba(139, 109, 80, 0.22);
}

.set-details > .set-row {
  border-top: 0;
}

.set-details__body {
  padding: 0.25rem 0.9rem 0.9rem;
}

.set-hint {
  margin: 0 0 0.6rem;
  font-family: var(--font-body);
  font-size: 0.82rem;
  color: var(--color-brown);
}

.set-switch {
  appearance: none;
  -webkit-appearance: none;
  position: relative;
  flex-shrink: 0;
  width: 2.6rem;
  height: 1.5rem;
  margin: 0;
  border-radius: 999px;
  background: #cbbfb0;
  cursor: pointer;
  transition: background 0.2s ease;
}

.set-switch::after {
  content: "";
  position: absolute;
  top: 0.18rem;
  left: 0.18rem;
  width: 1.14rem;
  height: 1.14rem;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.25);
  transition: transform 0.2s ease;
}

.set-switch:checked {
  background: var(--color-brown-dark);
}

.set-switch:checked::after {
  transform: translateX(1.1rem);
}

.set-switch:focus-visible {
  outline: 2px solid var(--color-brown);
  outline-offset: 2px;
}

.set-row--static {
  cursor: default;
}

.set-row--static:hover {
  background: transparent;
}

.set-stepper {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  border: 2px solid var(--color-brown-light);
  border-radius: 10px;
  background: var(--color-cream);
  overflow: hidden;
}

.set-stepper button {
  width: 2.4rem;
  height: 2.2rem;
  border: none;
  background: transparent;
  font-size: 1.2rem;
  font-weight: 700;
  color: var(--color-brown-dark);
  cursor: pointer;
}

.set-stepper button:hover:not(:disabled) {
  background: var(--color-cream-dark);
}

.set-stepper button:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

.set-stepper output {
  min-width: 1.8rem;
  text-align: center;
  font-family: var(--font-display);
  font-size: 1.05rem;
  font-weight: 700;
  color: var(--color-brown-dark);
}

.set-row--form {
  flex-direction: column;
  align-items: stretch;
  gap: 0.5rem;
  cursor: default;
  padding-bottom: 0.75rem;
}

.set-row--form:hover {
  background: transparent;
}

.set-form {
  display: grid;
  grid-template-columns: minmax(0, 0.8fr) minmax(0, 1.2fr);
  gap: 0.6rem;
}

.set-form .booth-field {
  margin-top: 0;
  font-family: var(--font-display);
  font-size: 0.82rem;
  font-weight: 600;
}

.set-form .booth-field input:not([type="range"]) {
  font-family: var(--font-body);
  font-weight: 400;
  background: #fff;
}

.set-form__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
}

.set-form__foot .booth-warning,
.set-form__foot .booth-saved {
  margin: 0;
  font-size: 0.8rem;
}

.set-form__foot .booth-save-btn {
  margin-top: 0;
  padding: 0.45rem 1.1rem;
  flex-shrink: 0;
}

.filter-overlay-cell {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.filter-overlay-color {
  width: 38px;
  height: 28px;
  padding: 0;
  border: 1px solid var(--color-cream-dark);
  border-radius: 6px;
  background: none;
  cursor: pointer;
}

.filter-overlay-mode {
  padding: 4px 6px;
  border: 1px solid var(--color-cream-dark);
  border-radius: 6px;
  background: #fff;
  font-size: 0.85rem;
}

.filter-overlay-opacity {
  display: flex;
  align-items: center;
  gap: 6px;
}

.filter-overlay-opacity input[type="range"] {
  width: 90px;
}

.filter-overlay-opacity-value {
  font-variant-numeric: tabular-nums;
  min-width: 2.4rem;
}

.filter-overlay-media-tag {
  font-size: 0.7rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--color-brown-dark);
  color: var(--color-cream);
}

.filters-table-status {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  cursor: pointer;
  user-select: none;
}

.filters-table-status input[type="checkbox"] {
  width: 1.1rem;
  height: 1.1rem;
  accent-color: var(--color-brown);
  cursor: pointer;
}

.filters-table-delete {
  width: 28px;
  height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--color-brown-light);
  font-size: 1.25rem;
  line-height: 1;
  cursor: pointer;
  transition: all 0.2s ease;
}

.filters-table-delete:hover {
  background: rgba(229, 62, 62, 0.15);
  color: #c53030;
}

.filters-table-action-placeholder {
  color: var(--color-brown-light);
  font-size: 0.9rem;
}

.templates-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
  gap: 1rem;
}

.template-card {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 1rem;
  background: var(--color-cream);
  border: 2px solid var(--color-brown-light);
  border-radius: 10px;
  transition: all 0.2s ease;
}

.template-card:hover {
  border-color: var(--color-brown-dark);
  box-shadow: var(--shadow-soft);
}

.template-card--custom {
  position: relative;
  cursor: pointer;
}

.template-card--inactive {
  opacity: 0.6;
  border-color: var(--color-brown-light);
}

.template-card--inactive .template-label {
  color: var(--color-brown-light);
}

.template-status-badge {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  margin-top: 0.5rem;
  padding: 0.25rem 0.5rem;
  border-radius: 12px;
  font-size: 0.75rem;
  font-weight: 600;
  font-family: var(--font-body);
}

.status-active {
  background: rgba(34, 197, 94, 0.15);
  color: #16a34a;
}

.status-inactive {
  background: rgba(156, 163, 175, 0.15);
  color: #6b7280;
}

.status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.status-text {
  text-transform: uppercase;
  letter-spacing: 0.5px;
}

.template-menu-wrap {
  position: relative;
}

.template-menu-wrap--top-right {
  position: absolute;
  top: 0.5rem;
  right: 0.5rem;
}

.template-control-btn {
  width: 32px;
  height: 32px;
  padding: 0;
  background: transparent;
  border: none;
  color: var(--color-brown-dark);
  font-size: 1rem;
  line-height: 1;
  border-radius: 6px;
  cursor: pointer;
  transition: all 0.2s ease;
  display: flex;
  align-items: center;
  justify-content: center;
}

.template-control-btn:hover {
  border-color: var(--color-brown-dark);
  transform: scale(1.1);
}

.template-menu-btn {
  font-size: 1.25rem;
  font-weight: 700;
  line-height: 0.8;
}

.template-menu-dots {
  letter-spacing: -0.2em;
  user-select: none;
}

.template-menu-dropdown {
  position: absolute;
  top: 100%;
  right: 0;
  margin-top: 4px;
  min-width: 140px;
  padding: 0.25rem;
  background: var(--color-cream-dark);
  border: 2px solid var(--color-brown-dark);
  border-radius: 8px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
  z-index: 10;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.template-menu-item {
  display: block;
  width: 100%;
  padding: 0.5rem 0.75rem;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--color-brown-dark);
  font-size: 0.875rem;
  font-family: var(--font-body);
  text-align: left;
  cursor: pointer;
  transition: background 0.15s ease;
}

.template-menu-item:hover {
  background: rgba(0, 0, 0, 0.06);
}

.template-menu-item--danger {
  color: #dc2626;
}

.template-menu-item--danger:hover {
  background: rgba(239, 68, 68, 0.12);
}

.template-label {
  font-family: var(--font-body);
  font-size: 0.9rem;
  color: var(--color-brown-dark);
  margin: 0.75rem 0 0 0;
  text-align: center;
}

.template-meta {
  font-family: var(--font-body);
  font-size: 0.75rem;
  color: var(--color-brown-light);
  margin: 0.2rem 0 0 0;
  text-align: center;
}

.add-template-card {
  min-height: 180px;
  cursor: pointer;
}

.add-template-card .add-template-placeholder {
  flex: 1;
  width: 100%;
  min-height: 140px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  background: var(--color-cream);
  border: 2px dashed var(--color-brown-light);
  border-radius: 10px;
  color: var(--color-brown-light);
  transition: all 0.2s ease;
}

.add-template-card:hover .add-template-placeholder {
  border-color: var(--color-brown);
  color: var(--color-brown);
}

.add-template-cluster {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
}

.template-import-buttons {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}

.template-import-btn {
  width: 100%;
  padding: 0.4rem 0.55rem;
  font-family: var(--font-display);
  font-size: 0.8rem;
  font-weight: 600;
  color: var(--color-brown-dark);
  background: var(--color-cream);
  border: 2px solid var(--color-brown-light);
  border-radius: 8px;
  cursor: pointer;
}

.template-import-btn:hover {
  border-color: var(--color-brown);
}

.add-icon {
  font-size: 2.5rem;
  font-weight: 300;
  line-height: 1;
}

.add-text {
  font-family: var(--font-display);
  font-size: 1.1rem;
  font-weight: 600;
  text-align: center;
}

.modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(61, 43, 31, 0.6);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 100;
  padding: 0.6rem;
}

.modal {
  background: var(--color-cream);
  border: 3px solid var(--color-brown-dark);
  border-radius: 16px;
  padding: 1.5rem;
  max-width: 800px;
  width: 100%;
  box-shadow: var(--shadow-hard);
}

/* The add-template form has a lot of fields (grid controls + a live
 * preview canvas), so it gets its own layout: full screen width, and
 * a flex-column structure where the title (header) and Cancel/Save
 * buttons (footer) are structural siblings OUTSIDE the scrollable
 * <form> — not `position: sticky` on an inline element, which can
 * misbehave depending on the scroll container's overflow/stacking
 * context. Sitting outside the scroll area entirely guarantees they
 * stay visible no matter how tall the form content gets. Padding
 * moves from the shared `.modal` rule (padding: 1.5rem) onto the
 * header/form/footer individually so each can control its own edges. */
.add-template-modal {
  width: min(1480px, 100%);
  max-width: none;
  height: 100%;
  max-height: 960px;
  padding: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  container: tpledit / size;
}

html[data-orientation="portrait"] .add-template-modal {
  max-height: none;
}

.modal-title {
  font-family: var(--font-display);
  font-size: 1.5rem;
  font-weight: 700;
  color: var(--color-brown-dark);
  margin: 0 0 1.5rem 0;
}

.tpl-head {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 0.75rem;
  padding: 0.7rem 0.9rem 0.65rem 1.25rem;
  border-bottom: 2px solid var(--color-brown-light);
}

.tpl-head__titles {
  flex: 1;
  min-width: 0;
}

.tpl-head__title {
  margin: 0;
  font-family: var(--font-display);
  font-size: 1.3rem;
  font-weight: 700;
  line-height: 1.15;
  color: var(--color-brown-dark);
}

.tpl-head__meta {
  margin: 0.1rem 0 0;
  font-size: 0.82rem;
  color: var(--color-brown-light);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tpl-head__close {
  flex: 0 0 auto;
  width: 38px;
  height: 38px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 10px;
  background: transparent;
  color: var(--color-brown);
  cursor: pointer;
}

.tpl-head__close:hover {
  background: var(--color-cream-dark);
  color: var(--color-brown-dark);
}

.tpl-head__close svg {
  width: 22px;
  height: 22px;
}

/* Canvas left, settings right; each pane scrolls on its own. */
.add-template-form.tpl-body {
  flex: 1 1 auto;
  min-height: 0;
  width: 100%;
  display: grid;
  grid-template-columns: minmax(0, 1fr) clamp(320px, 34%, 420px);
  grid-template-rows: minmax(0, 1fr);
  overflow: hidden;
  padding: 0;
}

.tpl-stage {
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  padding: 0.85rem 1rem;
}

/* The sheet fills whatever the toolbar and slot controls leave over,
 * keeping the paper aspect (width and height are never both forced). */
.tpl-stage :deep(.layout-editor:not(.layout-editor--fs)) {
  height: 100%;
}

.tpl-stage :deep(.layout-editor:not(.layout-editor--fs) .stage-wrap) {
  flex: 1 1 auto;
  min-height: 0;
  align-items: center;
  container-type: size;
}

.tpl-stage :deep(.layout-editor:not(.layout-editor--fs) .stage) {
  height: auto;
  width: min(100cqw, 100cqh * var(--paper-aspect, 0.667));
}

.tpl-panel {
  min-height: 0;
  overflow-y: auto;
  padding: 0.6rem 1.1rem 1.1rem;
  border-left: 2px solid var(--color-brown-light);
  background: rgba(255, 255, 255, 0.28);
  display: flex;
  flex-direction: column;
}

.tpl-sec {
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
  padding: 0.75rem 0;
}

.tpl-sec + .tpl-sec {
  border-top: 1px solid rgba(139, 115, 85, 0.3);
}

.tpl-sec__title {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.5rem;
  margin: 0;
  font-family: var(--font-display);
  font-size: 0.74rem;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--color-brown);
}

.tpl-sec__aside {
  font-family: var(--font-body);
  font-size: 0.78rem;
  font-weight: 500;
  letter-spacing: 0;
  text-transform: none;
  color: var(--color-brown-light);
}

.tpl-grid {
  display: grid;
  gap: 0.5rem;
}

.tpl-grid--name {
  grid-template-columns: minmax(0, 1fr) 6.5rem;
}

.tpl-grid--2 {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.tpl-grid--4 {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}

.tpl-grid--size {
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: end;
}

.tpl-field {
  display: flex;
  flex-direction: column;
  gap: 0.22rem;
  min-width: 0;
}

.tpl-label {
  font-size: 0.8rem;
  font-weight: 600;
  color: var(--color-brown);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tpl-hint {
  margin: 0.1rem 0 0;
  font-size: 0.78rem;
  color: var(--color-brown-light);
}

.tpl-hint--warn {
  padding: 0.3rem 0.55rem;
  border-radius: 8px;
  background: #fbe8d3;
  color: #8a4a1f;
}

.tpl-x {
  padding-bottom: 0.5rem;
  font-weight: 700;
  color: var(--color-brown-light);
}

.tpl-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}

.tpl-chip {
  padding: 0.38rem 0.75rem;
  border: 2px solid var(--color-brown-light);
  border-radius: 999px;
  background: var(--color-cream);
  font-family: var(--font-body);
  font-size: 0.85rem;
  font-weight: 600;
  color: var(--color-brown);
  cursor: pointer;
  transition:
    background 0.15s ease,
    border-color 0.15s ease;
}

.tpl-chip:hover {
  border-color: var(--color-brown);
}

.tpl-chip.is-on {
  background: var(--color-brown-dark);
  border-color: var(--color-brown-dark);
  color: var(--color-cream);
}

.tpl-seg {
  display: grid;
  grid-template-columns: 1fr 1fr;
  padding: 3px;
  border: 2px solid var(--color-brown-light);
  border-radius: 10px;
  background: var(--color-cream-dark);
}

.tpl-seg button {
  padding: 0.38rem 0.5rem;
  border: none;
  border-radius: 7px;
  background: transparent;
  font-family: var(--font-body);
  font-size: 0.88rem;
  font-weight: 600;
  color: var(--color-brown);
  cursor: pointer;
}

.tpl-seg button.is-on {
  background: var(--color-cream);
  color: var(--color-brown-dark);
  box-shadow: 0 1px 3px rgba(61, 43, 31, 0.25);
}

.tpl-art {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.5rem;
}

.tpl-art__item {
  display: flex;
  flex-direction: column;
  gap: 0.22rem;
  min-width: 0;
}

.add-template-form .tpl-tile {
  height: 92px;
  min-height: 0;
  padding: 0.35rem;
}

.add-template-form .tpl-tile .upload-card-preview {
  min-height: 0;
  max-height: 100%;
}

.tpl-tile .upload-card-icon {
  font-size: 1.4rem;
  line-height: 1;
}

.tpl-add-overlay {
  display: flex;
  align-items: baseline;
  justify-content: center;
  gap: 0.5rem;
  padding: 0.5rem 0.75rem;
  border: 2px dashed var(--color-brown-light);
  border-radius: 10px;
  background: transparent;
  font-family: var(--font-body);
  font-size: 0.9rem;
  font-weight: 600;
  color: var(--color-brown);
  cursor: pointer;
}

.tpl-add-overlay:hover:not(:disabled) {
  border-color: var(--color-brown);
  color: var(--color-brown-dark);
}

.tpl-add-overlay:disabled {
  opacity: 0.6;
  cursor: progress;
}

.tpl-add-overlay__hint {
  font-size: 0.75rem;
  font-weight: 500;
  color: var(--color-brown-light);
}

.tpl-foot {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0.5rem;
  padding: 0.65rem 1.25rem;
  border-top: 2px solid var(--color-brown-light);
}

.tpl-foot__side,
.tpl-foot__main {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}

.tpl-foot__main {
  margin-left: auto;
}

.tpl-foot .btn {
  padding: 0.55rem 1.15rem;
  font-family: var(--font-display);
  font-size: 0.95rem;
  font-weight: 600;
  line-height: 1.2;
  border-radius: 8px;
  border: 2px solid var(--color-brown-light);
  background: var(--color-cream-dark, #f3ead8);
  color: var(--color-brown-dark);
  cursor: pointer;
  transition: background 0.2s ease, color 0.2s ease, border-color 0.2s ease;
}

.tpl-foot .btn-secondary:hover {
  background: var(--color-brown-light);
  border-color: var(--color-brown);
  color: var(--color-cream);
}

.tpl-foot .btn-danger {
  background: transparent;
  color: #8f2d2d;
  border-color: #c47878;
}

.tpl-foot .btn-danger:hover {
  background: #8f2d2d;
  border-color: #8f2d2d;
  color: var(--color-cream);
}

.tpl-foot .btn-primary:hover {
  filter: brightness(1.05);
}

.template-booths {
  margin: 0.15rem 0 0;
  font-size: 0.72rem;
  font-weight: 600;
  color: var(--color-brown);
  text-align: center;
}

/* Narrow or portrait: one scrolling column, canvas on top. */
@container tpledit (max-width: 860px) or (orientation: portrait) {
  .add-template-form.tpl-body {
    display: flex;
    flex-direction: column;
    overflow-y: auto;
  }

  .tpl-stage {
    flex: 0 0 auto;
    height: clamp(340px, 58svh, 960px);
    padding: 0.7rem 0.75rem 0.5rem;
  }

  .tpl-stage :deep(.layout-editor:not(.layout-editor--fs) .editor-toolbar) {
    flex-wrap: nowrap;
    justify-content: flex-start;
    overflow-x: auto;
    scrollbar-width: thin;
    padding-bottom: 2px;
  }

  .tpl-stage :deep(.layout-editor:not(.layout-editor--fs) .tool-btn) {
    flex: 0 0 auto;
    min-width: 2.9rem;
    padding: 0.3rem 0.35rem 0.25rem;
  }

  .tpl-panel {
    flex: 0 0 auto;
    overflow: visible;
    border-left: none;
    border-top: 2px solid var(--color-brown-light);
    padding: 0.25rem 1rem 1rem;
  }

  .tpl-head {
    padding-left: 1rem;
  }

  .tpl-foot {
    padding: 0.6rem 1rem;
  }
}

@container tpledit (orientation: portrait) and (min-width: 700px) {
  .tpl-panel {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    column-gap: 1.5rem;
    align-items: start;
  }

  .tpl-sec + .tpl-sec {
    border-top: none;
  }

  .tpl-sec:nth-child(n + 3) {
    border-top: 1px solid rgba(139, 115, 85, 0.3);
  }
}

@container tpledit (max-width: 520px) {
  .tpl-grid--4 {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .tpl-foot .btn {
    padding-inline: 0.85rem;
  }
}

.form-row {
  display: flex;
  gap: 1rem;
  align-items: flex-end;
  flex-wrap: wrap;
}

.form-row-field {
  flex: 0 1 auto;
  min-width: 0;
}

.form-row-field--full {
  flex: 1 1 100%;
  min-width: 0;
}

.form-row--layout-and-number .form-row-field {
  flex: 1 1 0;
  min-width: 100px;
}

.form-row-field--grow {
  flex: 1.4 1 160px;
}

.form-row-field--price {
  flex: 0.55 1 88px;
}

.paper-size-editor {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
}

.paper-size-row {
  display: flex;
  flex-wrap: nowrap;
  align-items: flex-end;
  gap: 0.5rem 0.55rem;
  width: 100%;
}

.paper-size-row__field {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  min-width: 0;
}

.paper-size-row__field--grow {
  flex: 1.15 1 0;
  min-width: 5.5rem;
}

.paper-size-row__field--orient {
  flex: 0.9 1 0;
  max-width: 8.5rem;
}

.paper-size-row__field--inch {
  flex: 0.65 1 0;
  max-width: 5.75rem;
}

.paper-size-row__field--printer {
  flex: 1.35 1 0;
  min-width: 7rem;
}

.paper-size-row__x {
  flex: 0 0 auto;
  padding-bottom: 0.55rem;
  font-weight: 700;
  color: var(--color-brown);
  line-height: 1;
}

.paper-size-row__meta {
  margin: 0;
}

.grid-heading {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.75rem;
  flex-wrap: wrap;
}

.grid-heading__status {
  margin: 0;
}

.form-label {
  font-family: var(--font-display);
  font-size: 0.95rem;
  font-weight: 600;
  color: var(--color-brown-dark);
}

.form-input,
.form-select {
  width: 100%;
  padding: 0.5rem 0.75rem;
  font-family: var(--font-body);
  font-size: 1rem;
  color: var(--color-brown-dark);
  background: var(--color-cream-dark);
  border: 2px solid var(--color-brown-light);
  border-radius: 8px;
}

.form-input:focus,
.form-select:focus {
  outline: none;
  border-color: var(--color-brown-dark);
}

.shots-display {
  cursor: default;
  user-select: none;
  background: var(--color-cream);
  color: var(--color-brown-dark);
  font-weight: 600;
}

.form-input.keyboard-active {
  border-color: var(--color-brown-dark);
  box-shadow: 0 0 0 3px rgba(61, 43, 31, 0.15);
}

.template-name-input-wrap {
  position: relative;
  width: 100%;
}

.template-name-display {
  width: 100%;
  padding: 0.5rem 0.75rem;
  font-family: var(--font-body);
  font-size: 1rem;
  color: var(--color-brown-dark);
  word-break: break-word;
  box-sizing: border-box;
  pointer-events: none;
}

.template-name-input {
  position: absolute;
  inset: 0;
  color: transparent;
  caret-color: var(--color-brown-dark);
  background: transparent !important;
  padding: 0.5rem 0.75rem;
  font-family: var(--font-body);
  font-size: 1rem;
}

.keyboard-wrapper {
  margin-top: 0.75rem;
  width: 100%;
  max-width: 100%;
  padding: 0;
  box-sizing: border-box;
  overflow: hidden;
  display: block;
}

.name-keyboard-dialog {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.name-keyboard-dialog .form-input {
  font-size: 1.15rem;
}

.form-hint {
  font-family: var(--font-body);
  font-size: 0.85rem;
  color: var(--color-brown-light);
  margin: -0.25rem 0 0 0;
}

.form-hint-block {
  margin-bottom: 0.5rem;
}

.form-sublabel {
  font-family: var(--font-body);
  font-size: 0.9rem;
  font-weight: 500;
  color: var(--color-brown);
  margin: 0.5rem 0 0.25rem 0;
}

.preview-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  flex-wrap: wrap;
}

.frame-layout-field--wide {
  flex: 1 1 100%;
}

.preview-photo-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}

.form-range {
  width: 100%;
}

.template-live-preview {
  width: 100%;
  max-width: none;
  max-height: none;
  height: min(64vh, 780px);
  object-fit: contain;
  margin: 0;
  border: 2px solid var(--color-brown-light);
  border-radius: 8px;
  background:
    repeating-conic-gradient(#e9e2d2 0% 25%, #f7f2e6 0% 50%) 50% / 16px 16px;
  display: block;
}

.add-template-form .form-input,
.add-template-form .form-select {
  padding: 0.38rem 0.6rem;
  font-size: 0.95rem;
}

.add-template-form .form-label {
  font-size: 0.88rem;
}

.add-template-form .upload-card--thumb {
  min-height: 88px;
  padding: 0.5rem;
}

.add-template-form .upload-card-text {
  font-size: 0.9rem;
}

.add-template-form .upload-card-hint {
  font-size: 0.72rem;
  text-align: center;
  max-width: 28ch;
}

.add-template-form .upload-cards-row {
  gap: 0.5rem;
}

.preview-photo-btn {
  flex: 1 1 auto;
  margin-top: 0;
  padding: 0.5rem 0.75rem;
  font-family: var(--font-body);
  font-size: 0.85rem;
  font-weight: 500;
  color: var(--color-brown-dark);
  background: var(--color-cream-dark);
  border: 2px solid var(--color-brown-light);
  border-radius: 8px;
  cursor: pointer;
}

.preview-photo-btn:hover {
  border-color: var(--color-brown-dark);
}

.preview-photo-btn--clear {
  background: transparent;
  color: var(--color-brown-light);
}

.frame-layout-column {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  flex: 1 1 0;
  min-width: 0;
}

.frame-layout-fields {
  display: flex;
  flex-direction: row;
  flex-wrap: wrap;
  gap: 0.5rem 0.65rem;
  margin-bottom: 0;
}

.frame-layout-field {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  flex: 1 1 88px;
  min-width: 84px;
}

.cell-preview {
  color: var(--color-brown);
  background: var(--color-cream-dark);
  border-radius: 8px;
  padding: 0.35rem 0.65rem;
  margin: 0;
}

.cell-preview--warn {
  color: #8a4a1f;
  background: #fbe8d3;
}

.upload-card {
  position: relative;
  min-height: 72px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.2rem;
  padding: 0.55rem 0.75rem;
  background: var(--color-cream);
  border: 2px dashed var(--color-brown-light);
  border-radius: 10px;
  color: var(--color-brown-light);
  cursor: pointer;
  transition: all 0.2s ease;
}

.upload-card:hover {
  border-color: var(--color-brown);
  color: var(--color-brown);
}

.upload-card--filled {
  border-style: solid;
  border-color: var(--color-brown-light);
  color: var(--color-brown-dark);
  min-height: 72px;
}

.upload-card--filled:hover {
  border-color: var(--color-brown);
}

.upload-card--busy {
  opacity: 0.7;
  pointer-events: none;
}

.upload-card-input {
  position: absolute;
  width: 0;
  height: 0;
  opacity: 0;
  pointer-events: none;
}

.upload-card-preview {
  width: 100%;
  height: 100%;
  min-height: 56px;
  max-height: 88px;
  object-fit: contain;
  display: block;
  border-radius: 6px;
}

.upload-card--thumb .upload-card-preview {
  max-height: 64px;
}

.upload-card-remove {
  position: absolute;
  top: 0.5rem;
  right: 0.5rem;
  width: 26px;
  height: 26px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: var(--color-brown-dark);
  color: var(--color-cream);
  font-size: 1.25rem;
  line-height: 1;
  cursor: pointer;
  transition: all 0.2s ease;
  display: flex;
  align-items: center;
  justify-content: center;
}

.upload-card-remove:hover {
  background: var(--color-brown);
  transform: scale(1.05);
}

.upload-card-icon {
  font-size: 2rem;
  font-weight: 300;
  line-height: 1;
}

.upload-card-text {
  font-family: var(--font-display);
  font-size: 1rem;
  font-weight: 600;
  text-align: center;
}

.upload-card-hint {
  font-family: var(--font-body);
  font-size: 0.8rem;
  opacity: 0.8;
}

.upload-cards-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.75rem;
}

.upload-card--thumb {
  min-height: 100px;
}

.upload-card--thumb .upload-card-icon {
  font-size: 1.5rem;
}

.upload-card--thumb .upload-card-text {
  font-size: 0.9rem;
}

.modal-actions {
  display: flex;
  gap: 1rem;
  margin-top: 1rem;
  justify-content: flex-end;
}

.modal-actions .btn {
  padding: 0.5rem 1.25rem;
  font-size: 0.95rem;
  font-family: var(--font-display);
  font-weight: 600;
  border-radius: 8px;
  cursor: pointer;
  border: 2px solid transparent;
  transition: all 0.2s ease;
}

.modal-actions .btn-primary {
  background: linear-gradient(180deg, #e8c872 0%, #c9a227 50%, #a68520 100%);
  color: var(--color-brown-dark);
  border-color: var(--color-brown);
}

.modal-actions .btn-primary:hover {
  filter: brightness(1.05);
}

.modal-actions .btn-secondary {
  background: var(--color-cream-dark);
  color: var(--color-brown-dark);
  border-color: var(--color-brown-light);
}

.modal-actions .btn-secondary:hover {
  background: var(--color-brown-light);
  color: var(--color-cream);
}

/* Printer settings */
.printer-slot-toggle {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.65rem;
}

.printer-slot-option {
  display: flex;
  align-items: flex-start;
  gap: 0.55rem;
  padding: 0.7rem 0.85rem;
  border: 2px solid var(--color-brown-light);
  border-radius: 10px;
  background: var(--color-cream);
  cursor: pointer;
  color: var(--color-brown-dark);
}

.printer-slot-option input {
  margin-top: 0.2rem;
}

.printer-slot-option span {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  font-family: var(--font-display);
  font-weight: 700;
  font-size: 0.92rem;
}

.printer-slot-option small {
  font-family: var(--font-body);
  font-weight: 500;
  font-size: 0.75rem;
  color: var(--color-brown);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 12rem;
}

.printer-slot-option--active {
  border-color: var(--color-brown-dark);
  background: #fff8ea;
  box-shadow: inset 3px 0 0 #c2822e;
}

.printer-slots-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 1rem;
  align-items: stretch;
}

.printer-slot-card {
  margin: 0;
  padding: 1rem;
  border: 2px solid var(--color-brown-light);
  border-radius: 12px;
  background: #fffaf2;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.printer-settings__footer {
  margin-top: 1rem;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.75rem;
}

@media (max-width: 720px) {
  .printer-slots-grid {
    grid-template-columns: 1fr;
  }
}

.printer-slot-card__title {
  margin: 0 0 0.35rem;
  font-family: var(--font-display);
  font-size: 1.05rem;
  font-weight: 700;
  color: var(--color-brown-dark);
}

.printer-slot-card .form-sublabel {
  display: block;
  margin-bottom: 0.4rem;
  font-family: var(--font-body);
  font-size: 0.85rem;
  font-weight: 600;
  color: var(--color-brown);
}

.printer-slot-select {
  width: 100%;
  max-width: 100%;
}

.printer-configure-row {
  margin-top: 0.9rem;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.45rem;
}

.printer-settings {
  display: flex;
  flex-direction: column;
  gap: 1.5rem;
}

.webcam-settings {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.webcam-preview {
  width: 100%;
  max-height: 280px;
  aspect-ratio: 16 / 9;
  object-fit: cover;
  background: #1a120c;
  border-radius: 12px;
}

.webcam-preview--mirror {
  transform: scaleX(-1);
}

.webcam-settings__actions {
  display: flex;
}

.webcam-settings__mirror {
  margin-top: 0.25rem;
}

/* Cut-mode driver setup block — appears when DNP 2-inch cut is selected */
.cut-mode-driver-setup {
  margin-top: 0.75rem;
  padding: 0.9rem 1rem;
  background: rgba(61, 43, 31, 0.04);
  border: 1.5px dashed var(--color-brown-light);
  border-radius: 10px;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.open-printer-props-btn {
  align-self: flex-start;
  font-family: var(--font-display);
  font-size: 0.95rem;
  font-weight: 600;
  padding: 0.55rem 1.2rem;
  background: var(--color-brown);
  color: var(--color-cream);
  border: none;
  border-radius: 999px;
  cursor: pointer;
  transition: background 0.15s ease, transform 0.1s ease;
}

.open-printer-props-btn:hover:not(:disabled) {
  background: var(--color-brown-dark);
}

.open-printer-props-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.printer-list {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  width: 100%;
}

.printer-option {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  padding: 0.75rem 1rem;
  border: 1.5px solid var(--color-brown-light);
  border-radius: 10px;
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s;
}

.printer-option:hover {
  border-color: var(--color-brown);
  background: rgba(61, 43, 31, 0.04);
}

.printer-option--active {
  border-color: var(--color-brown);
  background: rgba(61, 43, 31, 0.07);
}

.printer-name {
  font-size: 0.95rem;
  color: var(--color-brown-dark);
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.printer-default-badge {
  font-size: 0.7rem;
  background: var(--color-brown-light);
  color: var(--color-cream);
  padding: 0.1rem 0.4rem;
  border-radius: 8px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.5px;
}

.printer-loading,
.printer-error,
.printer-empty {
  font-size: 0.9rem;
  padding: 0.75rem;
  border-radius: 8px;
  color: var(--color-brown-dark);
}

.printer-error { background: rgba(160,40,40,0.08); color: #a02828; }

.btn-refresh {
  margin-top: 0.5rem;
  align-self: flex-start;
  font-size: 0.85rem;
  padding: 0.4rem 0.9rem;
  background: none;
  border: 1.5px solid var(--color-brown-light);
  border-radius: 20px;
  cursor: pointer;
  color: var(--color-brown);
  transition: all 0.15s;
}

.btn-refresh:hover {
  background: var(--color-brown-light);
  color: var(--color-cream);
}

.form-input--short {
  width: 80px;
}

.current-setting {
  display: block;
  margin-top: 0.35rem;
  font-size: 0.82rem;
  color: var(--color-brown-light);
}

/* Camera frame modal */
.camera-frame-options {
  display: flex;
  flex-direction: column;
  gap: 1.25rem;
}

.camera-frame-dropdown-row {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.camera-frame-select {
  max-width: 220px;
}

/* Camera preview - mirrors CameraView frame styles, centered */
.camera-frame-preview-wrap {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.5rem;
}

.camera-frame-preview-label {
  font-family: var(--font-display);
  font-size: 0.95rem;
  font-weight: 600;
  color: var(--color-brown-dark);
}

.camera-frame-preview {
  width: 100%;
  max-width: 320px;
  aspect-ratio: 4/3;
  padding: 12px;
  border-radius: 8px;
  box-shadow: 0 4px 12px rgba(61, 43, 31, 0.25);
  position: relative;
  overflow: hidden;
  margin: 0 auto;
}

.camera-frame-preview-inner {
  width: 100%;
  height: 100%;
  background: #1a1a1a;
  border-radius: 4px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-family: var(--font-body);
  font-size: 0.75rem;
  color: rgba(255, 255, 255, 0.5);
}

.camera-frame-preview-inner::after {
  content: "Camera view";
}

/* Frame style variants (same as CameraView) */
.camera-frame-preview.camera-frame--none {
  padding: 0;
  background: transparent;
  box-shadow: none;
}

.camera-frame-preview.camera-frame--wooden {
  background: url("/wood.svg") repeat;
  background-color: var(--color-wood);
}

/* Blur: live feed as border - preview shows blurred edges + sharp center */
.camera-frame-preview.camera-frame--blur {
  background: linear-gradient(135deg, #2a2a2a 0%, #1a1a1a 50%, #2a2a2a 100%);
  padding: 0;
}

.camera-frame-preview.camera-frame--blur .camera-frame-preview-inner {
  width: 70%;
  height: 70%;
  margin: 15% auto;
}

.camera-frame-preview.camera-frame--blur .camera-frame-preview-inner::after {
  content: "Live blur border";
  font-size: 0.65rem;
}

.camera-frame-preview.camera-frame--color {
  background-color: var(--camera-frame-color, #8b7355);
}

.camera-frame-preview.camera-frame--svg {
  background-image: var(--camera-frame-bg-image);
  background-repeat: repeat;
  background-color: var(--color-wood);
}

.camera-frame-color-row {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.camera-frame-color-input-wrap {
  display: flex;
  align-items: center;
  gap: 0.75rem;
}

.camera-frame-color-picker {
  width: 48px;
  height: 36px;
  padding: 2px;
  border: 2px solid var(--color-brown-light);
  border-radius: 8px;
  cursor: pointer;
  background: var(--color-cream-dark);
}

.camera-frame-color-text {
  flex: 1;
  max-width: 120px;
  padding: 0.5rem 0.75rem;
  font-family: var(--font-body);
  font-size: 0.95rem;
  border: 2px solid var(--color-brown-light);
  border-radius: 8px;
  background: var(--color-bg);
  color: var(--color-brown-dark);
}

.camera-frame-svg-row {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.upload-card--frame-svg {
  min-height: 100px;
}
.filter-adjust-row--available {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.45rem;
}

.filter-available-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem;
}

.filter-pill {
  padding: 0.38rem 0.85rem;
  border-radius: 999px;
  border: 1px solid rgba(61, 43, 31, 0.35);
  background: #faf4e8;
  color: #3d2b1f;
  font-family: var(--font-display, Georgia, serif);
  font-size: 0.85rem;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
}

.filter-pill:hover {
  background: #efe3cc;
}

.filter-pill--on {
  background: #3d2b1f;
  border-color: #3d2b1f;
  color: #fff8e7;
}

.filter-pill--on:hover {
  background: #2c1e15;
}
</style>
