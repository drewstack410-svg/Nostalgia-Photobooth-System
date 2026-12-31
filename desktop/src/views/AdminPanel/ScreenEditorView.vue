<script setup lang="ts">
/**
 * Admin → Screen Editor. Pick a kiosk screen, then edit it against a
 * live preview at the booth's orientation (16:9 or 9:16).
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { usePhotoboothStore } from "@/stores/photobooth";
import { screenOrientation } from "@/lib/boothConfig";
import WelcomeStage from "@/components/WelcomeStage.vue";
import KioskStage from "@/components/KioskStage.vue";
import {
  activeCanvas,
  clampBox,
  getItemBox,
  isAssetId,
  isMovableLayer,
  layerLabel,
  parseTextStyle,
  reorderVisualLayers,
  type WelcomeAssetKind,
  type WelcomeBox,
  type WelcomeItemId,
  type WelcomeStartButtonStyle,
  type WelcomeTextStyle,
  polaroidStartButtonLook,
} from "@/utils/welcomeLayout";
import {
  KIOSK_SCREENS,
  defaultKioskButtonStyleFor,
  defaultKioskCarouselAnimation,
  isKioskCarouselScreen,
  isKioskLockedLayer,
  isKioskMovableLayer,
  isKioskScreenId,
  KIOSK_CAROUSEL_ANIMATIONS,
  kioskCarouselAnimation,
  getKioskItemBox,
  kioskButtonRadiusMax,
  kioskItemDef,
  kioskLayerLabel,
  kioskScreenDef,
  parseKioskDotStyle,
  type KioskButtonStyle,
  type KioskCarouselAnimation,
  type KioskDotStyle,
  type KioskScreenId,
} from "@/utils/kioskLayout";
import FontFamilyPicker from "@/components/FontFamilyPicker.vue";
import { confirmDelete } from "@/composables/useConfirmDialog";
import {
  FONT_FILE_ACCEPT,
  isFontFile,
  cssFontFamilyForImported,
} from "@/utils/customFonts";

const BUILTIN_TEXT_FONTS = [
  { label: "Display", value: "var(--font-display)" },
  { label: "Body", value: "var(--font-body)" },
  { label: "Playfair Display", value: '"Playfair Display", Georgia, serif' },
  { label: "Cormorant Garamond", value: '"Cormorant Garamond", Georgia, serif' },
  { label: "Georgia", value: "Georgia, serif" },
  { label: "Times New Roman", value: '"Times New Roman", Times, serif' },
  { label: "Arial", value: "Arial, Helvetica, sans-serif" },
  { label: "Verdana", value: "Verdana, Geneva, sans-serif" },
  { label: "Trebuchet MS", value: '"Trebuchet MS", sans-serif' },
  { label: "Impact", value: "Impact, Haettenschweiler, sans-serif" },
  { label: "Courier New", value: '"Courier New", Courier, monospace' },
];

const TEXT_WEIGHTS = [
  { label: "Regular", value: 400 },
  { label: "Medium", value: 500 },
  { label: "Semibold", value: 600 },
  { label: "Bold", value: 700 },
  { label: "Extra Bold", value: 800 },
  { label: "Black", value: 900 },
];

const isNewspaperWorkspace = computed(
  () =>
    !!selectedScreen.value &&
    isKioskScreenId(selectedScreen.value) &&
    NEWSPAPER_SCREEN_IDS.includes(selectedScreen.value),
);
const effectiveOrientation = computed(() =>
  isNewspaperWorkspace.value ? "portrait" : screenOrientation.value,
);
const canvasW = computed(() =>
  effectiveOrientation.value === "portrait" ? 1080 : activeCanvas().w,
);
const canvasH = computed(() =>
  effectiveOrientation.value === "portrait" ? 1920 : activeCanvas().h,
);

function cardIsPortrait(id: EditorScreenId): boolean {
  return (
    screenOrientation.value === "portrait" ||
    (isKioskScreenId(id) && NEWSPAPER_SCREEN_IDS.includes(id))
  );
}

type EditorScreenId = "welcome" | "polaroidWelcome" | KioskScreenId;
type WelcomeScope = "booth" | "polaroid";

const BOOTH_SCREEN_IDS: KioskScreenId[] = [
  "templates",
  "payment",
  "camera",
  "printing",
  "qr",
];
const POLAROID_SCREEN_IDS: KioskScreenId[] = [
  "polaroidTemplates",
  "polaroidPayment",
  "polaroid",
  "polaroidChoose",
  "polaroidQr",
];
const NEWSPAPER_SCREEN_IDS: KioskScreenId[] = [
  "newspaperTemplates",
  "newspaperQr",
];

function kioskPickerCard(id: KioskScreenId) {
  const screen = KIOSK_SCREENS.find((item) => item.id === id);
  return {
    id,
    name: screen?.name ?? id,
    description: screen?.description ?? "",
  };
}

const SCREEN_GROUPS: {
  id: string;
  name: string;
  hint: string;
  screens: {
    id: EditorScreenId;
    name: string;
    description: string;
  }[];
}[] = [
  {
    id: "enclose",
    name: "Enclose",
    hint: "Default Enclosed booth layouts for each guest process.",
    screens: [
      {
        id: "welcome",
        name: "Welcome screen",
        description:
          "Home screen guests see first — logo, start button, and background.",
      },
      ...BOOTH_SCREEN_IDS.map(kioskPickerCard),
    ],
  },
  {
    id: "polaroid",
    name: "Polaroid",
    hint: "Each Polaroid process has its own page and underlying layout.",
    screens: [
      {
        id: "polaroidWelcome",
        name: "Polaroid welcome",
        description:
          "Polaroid home screen — logo, start button, and background.",
      },
      ...POLAROID_SCREEN_IDS.map(kioskPickerCard),
    ],
  },
  {
    id: "newspaper",
    name: "Newspaper",
    hint: "Portrait single-page Newspaper flow with the bottom navbar.",
    screens: NEWSPAPER_SCREEN_IDS.map(kioskPickerCard),
  },
];

const store = usePhotoboothStore();
const selectedScreen = ref<EditorScreenId | null>(null);
const selectedLayer = ref<string>("background");
const isWelcome = computed(
  () =>
    selectedScreen.value === "welcome" ||
    selectedScreen.value === "polaroidWelcome",
);
const welcomeScope = computed<WelcomeScope>(() =>
  selectedScreen.value === "polaroidWelcome" ? "polaroid" : "booth",
);
const kioskId = computed<KioskScreenId | null>(() =>
  isKioskScreenId(selectedScreen.value) ? selectedScreen.value : null,
);
/** Start button colors as the selected welcome screen actually draws them. */
const shownStartStyle = computed(() =>
  welcomeScope.value === "polaroid"
    ? polaroidStartButtonLook(store.startButtonStyle)
    : store.startButtonStyle,
);

function activeWelcomeLayout() {
  return welcomeScope.value === "polaroid"
    ? store.polaroidWelcomeLayout
    : store.welcomeLayout;
}

function activeAssets() {
  if (kioskId.value) return store.kioskLayoutOf(kioskId.value)?.assets ?? [];
  return activeWelcomeLayout()?.assets ?? [];
}

function addAssetToScreen(
  src: string,
  name: string,
  box: WelcomeBox | undefined,
  kind: WelcomeAssetKind,
  text?: WelcomeTextStyle,
) {
  if (kioskId.value) {
    return store.addKioskAsset(kioskId.value, src, name, box, kind, text);
  }
  return store.addWelcomeAsset(src, name, box, kind, text, welcomeScope.value);
}

function replaceAssetSrc(
  id: string,
  src: string,
  kind?: "image" | "video",
) {
  if (kioskId.value) {
    store.replaceKioskAssetSrc(kioskId.value, id, src, kind);
    return;
  }
  store.replaceWelcomeAssetSrc(id, src, kind, welcomeScope.value);
}

function removeAsset(id: string) {
  if (kioskId.value) {
    store.removeKioskAsset(kioskId.value, id);
    return;
  }
  store.removeWelcomeAsset(id, welcomeScope.value);
}

function updateAssetText(id: string, patch: Partial<WelcomeTextStyle>) {
  if (kioskId.value) {
    store.updateKioskAssetText(kioskId.value, id, patch);
    return;
  }
  store.updateWelcomeAssetText(id, patch, welcomeScope.value);
}

function layoutDirty() {
  if (kioskId.value) return store.kioskLayoutDirty(kioskId.value);
  return welcomeScope.value === "polaroid"
    ? store.polaroidWelcomeLayoutDirty
    : store.welcomeLayoutDirty;
}

function selectedKioskItem() {
  const id = kioskId.value;
  if (!id) return undefined;
  return kioskItemDef(id, selectedLayer.value);
}

const carouselPlay = ref(0);
const carouselDir = ref<1 | -1>(1);
const selectedCarouselAnimation = computed<KioskCarouselAnimation>(() => {
  const id = kioskId.value;
  if (!id || !isKioskCarouselScreen(id)) return "slide";
  return kioskCarouselAnimation(
    id,
    store.kioskLayoutOf(id),
    defaultKioskCarouselAnimation(id),
  );
});

function patchCarouselAnimation(animation: KioskCarouselAnimation) {
  if (!kioskId.value || !isKioskCarouselScreen(kioskId.value)) return;
  checkpoint();
  store.setKioskCarouselAnimation(kioskId.value, animation);
}

function playCarouselPreview(dir: 1 | -1 = 1) {
  carouselDir.value = dir;
  carouselPlay.value += 1;
}

const dotStyle = computed(() =>
  parseKioskDotStyle(store.kioskLayoutOf("polaroid")?.dots),
);

function patchDots(patch: Partial<KioskDotStyle>) {
  store.updateKioskDots(patch);
}

const selectedKioskButton = computed(() => {
  const id = kioskId.value;
  const item = selectedKioskItem();
  if (!id || item?.kind !== "button") return null;
  const saved = store.kioskLayoutOf(id)?.buttons[selectedLayer.value];
  if (saved) return saved;
  return defaultKioskButtonStyleFor(
    id,
    selectedLayer.value,
    item.buttonLabel || item.label,
    item.buttonVariant || "wood",
  );
});

const kioskButtonCornerMax = computed(() =>
  kioskButtonRadiusMax(selectedKioskItem()?.buttonVariant || "wood"),
);

const editorRef = ref<HTMLElement | null>(null);
const thumbRef = ref<HTMLElement | null>(null);
const frameRef = ref<HTMLElement | null>(null);
const previewScale = ref(0.4);
const thumbScale = ref(0.2);
let resizeObserver: ResizeObserver | null = null;
let visibilityObserver: IntersectionObserver | null = null;

function asEl(v: unknown): HTMLElement | null {
  if (!v) return null;
  if (Array.isArray(v)) return (v[0] as HTMLElement | undefined) ?? null;
  return v instanceof HTMLElement ? v : null;
}

function scaleToBox(el: HTMLElement | null, pad = 0): number | null {
  if (!el) return null;
  const w = Math.max(0, el.clientWidth - pad);
  const h = Math.max(0, el.clientHeight - pad);
  if (w < 8 || h < 8) return null;
  return Math.min(w / canvasW.value, h / canvasH.value);
}

function applyScale(target: { value: number }, next: number | null) {
  if (next == null || Math.abs(next - target.value) < 0.0005) return;
  target.value = next;
}

function fitPreview() {
  applyScale(previewScale, scaleToBox(asEl(frameRef.value), 16));
  applyScale(thumbScale, scaleToBox(asEl(thumbRef.value)));
}

watch(screenOrientation, () => {
  void nextTick(() => fitPreview());
});

async function clearTitleBackground() {
  const ok = await confirmDelete({
    title: "Remove background?",
    message:
      "Remove this screen's background? The default background will be used instead.",
    confirmLabel: "Remove",
  });
  if (!ok) return;
  if (kioskId.value) {
    store.clearKioskBackground(kioskId.value);
    store.setKioskBackgroundFill(kioskId.value, "theme");
    kioskBgTab.value = "theme";
  } else {
    if (welcomeScope.value === "polaroid") store.clearPolaroidTitleBackground();
    else store.clearTitleBackground();
    titleBgMediaChoice.value = "theme";
  }
}

async function onDropFiles(payload: { files: File[]; layer: string }) {
  const file = payload.files[0];
  if (!file) return;
  const isVideo =
    file.type.startsWith("video/") ||
    /\.(mp4|webm|ogg|ogv|mov|m4v)$/i.test(file.name);
  const isImage =
    file.type.startsWith("image/") ||
    /\.(png|jpe?g|webp|gif|svg)$/i.test(file.name);
  if (isVideo) {
    if (isAssetId(payload.layer)) {
      const current = activeAssets().find(
        (a) => `asset:${a.id}` === payload.layer,
      );
      if (current?.kind === "text") {
        await addAssetFile(file);
        return;
      }
      selectedLayer.value = payload.layer;
      checkpoint();
      const src = await readFileDataUrl(file);
      replaceAssetSrc(payload.layer, src, "video");
      return;
    }
    selectedLayer.value = "background";
    titleBgMediaChoice.value = "video";
    titleBgBusy.value = true;
    titleBgError.value = "";
    try {
      const ok = kioskId.value
        ? await store.setKioskBackgroundFile(kioskId.value, "video", file)
        : welcomeScope.value === "polaroid"
          ? await store.setPolaroidTitleBackgroundFile("video", file)
          : await store.setTitleBackgroundFile("video", file);
      if (!ok) titleBgError.value = "Couldn't save the background.";
    } catch (e) {
      titleBgError.value = e instanceof Error ? e.message : "Upload failed.";
    } finally {
      titleBgBusy.value = false;
    }
    return;
  }
  if (!isImage) return;
  if (payload.layer === "logo") {
    selectedLayer.value = "logo";
    checkpoint();
    const reader = new FileReader();
    reader.onload = () => store.setCustomLogo(reader.result as string);
    reader.readAsDataURL(file);
    return;
  }
  if (payload.layer === "start") {
    selectedLayer.value = "start";
    checkpoint();
    const reader = new FileReader();
    reader.onload = () =>
      store.setCustomStartButton(reader.result as string);
    reader.readAsDataURL(file);
    return;
  }
  if (isAssetId(payload.layer)) {
    const current = activeAssets().find(
      (a) => `asset:${a.id}` === payload.layer,
    );
    if (current?.kind === "text") {
      await addAssetFile(file);
      return;
    }
    selectedLayer.value = payload.layer;
    checkpoint();
    const reader = new FileReader();
    reader.onload = () =>
      replaceAssetSrc(payload.layer, reader.result as string, "image");
    reader.readAsDataURL(file);
    return;
  }
  await addAssetFile(file);
}

async function resetLayout() {
  const ok = await confirmDelete({
    title: "Reset this screen?",
    message:
      "Reset this screen to the default layout? Custom text, images, and positions on this screen will be removed.",
    confirmLabel: "Reset",
  });
  if (!ok) return;
  checkpoint();
  if (kioskId.value) store.resetKioskLayout(kioskId.value);
  else store.resetWelcomeLayout(welcomeScope.value);
  selectedLayer.value = "background";
}

const assetInputRef = ref<HTMLInputElement | null>(null);
const videoAssetInputRef = ref<HTMLInputElement | null>(null);
const fontInputRef = ref<HTMLInputElement | null>(null);
const fontImportError = ref("");

const fontGroups = computed(() => {
  const groups: { label: string; fonts: { label: string; value: string }[] }[] =
    [
      { label: "Theme", fonts: BUILTIN_TEXT_FONTS.slice(0, 2) },
    ];
  if (store.importedFonts.length) {
    groups.push({
      label: "Imported",
      fonts: store.importedFonts.map((font) => ({
        label: font.family,
        value: cssFontFamilyForImported(font.family),
      })),
    });
  }
  groups.push({ label: "Built-in", fonts: BUILTIN_TEXT_FONTS.slice(2) });
  return groups;
});

function applyFontFamily(value: string) {
  if (selectedText.value) {
    patchSelectedText({ fontFamily: value });
    return;
  }
  if (selectedKioskButton.value && !selectedKioskButton.value.imageSrc) {
    patchKioskButton({ fontFamily: value });
    return;
  }
  if (
    isWelcome.value &&
    selectedLayer.value === "start" &&
    !store.customStartButtonUrl
  ) {
    patchStartButton({ fontFamily: value });
  }
}

function triggerFontImport() {
  fontImportError.value = "";
  fontInputRef.value?.click();
}

async function onFontInput(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file || !isFontFile(file)) return;
  checkpoint();
  const dataUrl = await readFileDataUrl(file);
  const font = store.addImportedFont(file.name, dataUrl);
  if (!font) {
    fontImportError.value =
      "Could not save this font. It may be too large for local storage.";
    return;
  }
  applyFontFamily(cssFontFamilyForImported(font.family));
}

async function removeImportedFont(id: string) {
  const font = store.importedFonts.find((item) => item.id === id);
  const ok = await confirmDelete({
    title: "Remove font?",
    message: `Remove “${font?.family ?? "this font"}”? Text using it will fall back to a default font.`,
    confirmLabel: "Remove",
  });
  if (!ok) return;
  checkpoint();
  store.removeImportedFont(id);
}

function boxFromNatural(natW: number, natH: number): WelcomeBox {
  const w = 0.3;
  const h = Math.min(0.7, (w * canvasW.value * natH) / (natW * canvasH.value));
  return clampBox({ x: (1 - w) / 2, y: (1 - h) / 2, w, h });
}

function readFileDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function readNaturalSize(src: string): Promise<{ w: number; h: number }> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () =>
      resolve({ w: img.naturalWidth || 1, h: img.naturalHeight || 1 });
    img.onerror = () => resolve({ w: 1, h: 1 });
    img.src = src;
  });
}

function readVideoSize(src: string): Promise<{ w: number; h: number }> {
  return new Promise((resolve) => {
    const video = document.createElement("video");
    video.preload = "metadata";
    video.onloadedmetadata = () =>
      resolve({ w: video.videoWidth || 16, h: video.videoHeight || 9 });
    video.onerror = () => resolve({ w: 16, h: 9 });
    video.src = src;
  });
}

function fileKind(file: File): WelcomeAssetKind | null {
  if (
    file.type.startsWith("image/") ||
    /\.(png|jpe?g|webp|gif|svg)$/i.test(file.name)
  ) {
    return "image";
  }
  if (
    file.type.startsWith("video/") ||
    /\.(mp4|webm|ogg|ogv|mov|m4v)$/i.test(file.name)
  ) {
    return "video";
  }
  return null;
}

async function addAssetFile(file: File) {
  const kind = fileKind(file);
  if (!kind) return;
  checkpoint();
  const src = await readFileDataUrl(file);
  const { w, h } =
    kind === "video" ? await readVideoSize(src) : await readNaturalSize(src);
  const name = file.name.replace(/\.[^.]+$/, "") || (kind === "video" ? "Video" : "Image");
  selectedLayer.value = addAssetToScreen(
    src,
    name,
    boxFromNatural(w, h),
    kind,
  );
}

function onAssetInput(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (file) void addAssetFile(file);
}

function addText() {
  checkpoint();
  selectedLayer.value = addAssetToScreen(
    "",
    "Text",
    clampBox({ x: 0.22, y: 0.38, w: 0.56, h: 0.16 }),
    "text",
  );
  void nextTick(() => textContentRef.value?.focus());
}

function patchSelectedText(patch: Partial<WelcomeTextStyle>) {
  const kioskText = selectedKioskItem();
  if (kioskId.value && kioskText?.kind === "text") {
    store.updateKioskText(kioskId.value, selectedLayer.value, patch);
    return;
  }
  if (!selectedAsset.value || selectedAsset.value.kind !== "text") return;
  updateAssetText(selectedLayer.value, patch);
}

async function deleteSelectedAsset() {
  if (!isAssetId(selectedLayer.value)) return;
  const key = selectedLayer.value.slice("asset:".length);
  const asset = activeAssets().find((item) => item.id === key);
  const label = asset?.name || "this item";
  const ok = await confirmDelete({
    title: "Delete this item?",
    message: `Remove “${label}” from the screen?`,
  });
  if (!ok) return;
  checkpoint();
  removeAsset(selectedLayer.value);
  selectedLayer.value = "background";
}

function sendSelected(dir: "back" | "front" | "backward" | "forward") {
  const id = selectedItem();
  if (!id) return;
  checkpoint();
  if (kioskId.value) store.sendKioskLayer(kioskId.value, id, dir);
  else store.sendWelcomeLayer(id, dir, welcomeScope.value);
}

const dragLayerId = ref<string | null>(null);
const dragOverLayerId = ref<string | null>(null);

function onLayerDragStart(id: string, e: DragEvent) {
  if (id === "background") {
    e.preventDefault();
    return;
  }
  dragLayerId.value = id;
  selectedLayer.value = id;
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", id);
  }
}

function onLayerDragOver(id: string, e: DragEvent) {
  if (!dragLayerId.value || id === "background" || id === dragLayerId.value) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
  dragOverLayerId.value = id;
}

function onLayerDrop(id: string, e: DragEvent) {
  e.preventDefault();
  const from = dragLayerId.value;
  dragLayerId.value = null;
  dragOverLayerId.value = null;
  if (!from || id === "background" || from === id) return;
  if (kioskId.value) {
    const layout = store.ensureKioskLayout(kioskId.value);
    const next = reorderVisualLayers(layout.order, from, id);
    if (next.join() === layout.order.join()) return;
    checkpoint();
    store.setKioskLayerOrder(kioskId.value, next);
    return;
  }
  const layout = store.ensureWelcomeLayout(welcomeScope.value);
  const next = reorderVisualLayers(layout.order, from, id);
  if (next.join() === layout.order.join()) return;
  checkpoint();
  store.setWelcomeLayerOrder(next, welcomeScope.value);
}

function onLayerDragEnd() {
  dragLayerId.value = null;
  dragOverLayerId.value = null;
}

const showGuides = ref(true);
const showShortcuts = ref(false);
const shortcutsRef = ref<HTMLElement | null>(null);
const shortcutMod = /mac|iphone|ipad/i.test(navigator.platform) ? "⌘" : "Ctrl";
const saveFlash = ref(false);
let saveFlashTimer: ReturnType<typeof setTimeout> | null = null;

function saveScreen() {
  if (kioskId.value) store.saveKioskLayout(kioskId.value);
  else store.saveWelcomeLayout(welcomeScope.value);
  saveFlash.value = true;
  if (saveFlashTimer) clearTimeout(saveFlashTimer);
  saveFlashTimer = setTimeout(() => {
    saveFlash.value = false;
  }, 1600);
}

function leaveWorkspace() {
  store.flushScreenLayouts();
  clearHistory();
  selectedScreen.value = null;
  selectedLayer.value = "background";
}

type EditorSnap = {
  welcomeLayout?: ReturnType<typeof store.ensureWelcomeLayout> | null;
  kioskLayout?: ReturnType<typeof store.ensureKioskLayout> | null;
  logo: string | null;
  startBtn: string | null;
  startBtnStyle?: WelcomeStartButtonStyle;
};

type WelcomeClip = {
  id: WelcomeItemId;
  box: WelcomeBox;
  logoUrl: string | null;
  startBtnUrl?: string | null;
  assetSrc?: string;
  assetName?: string;
  assetKind?: WelcomeAssetKind;
  text?: WelcomeTextStyle;
};

const undoStack = ref<string[]>([]);
const redoStack = ref<string[]>([]);
const canUndo = computed(() => undoStack.value.length > 0);
const canRedo = computed(() => redoStack.value.length > 0);
const clipboard = ref<WelcomeClip | null>(null);

function dupShift() {
  return { x: 24 / canvasW.value, y: 24 / canvasH.value };
}

function closeShortcutsOnOutside(e: MouseEvent) {
  const host = shortcutsRef.value;
  if (!host || host.contains(e.target as Node)) return;
  showShortcuts.value = false;
}

watch(showShortcuts, (open) => {
  if (open) {
    void nextTick(() =>
      document.addEventListener("mousedown", closeShortcutsOnOutside),
    );
  } else {
    document.removeEventListener("mousedown", closeShortcutsOnOutside);
  }
});

function editorIsActive(): boolean {
  if (!selectedScreen.value) return false;
  const host =
    editorRef.value ??
    document.querySelector(".screen-editor");
  return !!host && (host as HTMLElement).offsetParent !== null;
}

function currentSnap(): string {
  return JSON.stringify({
    welcomeLayout: isWelcome.value ? activeWelcomeLayout() : undefined,
    kioskLayout: kioskId.value ? store.kioskLayoutOf(kioskId.value) : undefined,
    logo: store.customLogoUrl,
    startBtn: store.customStartButtonUrl,
    startBtnStyle: store.startButtonStyle,
  } satisfies EditorSnap);
}

function checkpoint() {
  if (!selectedScreen.value) return;
  if (kioskId.value) store.ensureKioskLayout(kioskId.value);
  else store.ensureWelcomeLayout(welcomeScope.value);
  const snap = currentSnap();
  if (snap === undoStack.value[undoStack.value.length - 1]) return;
  undoStack.value.push(snap);
  if (undoStack.value.length > 50) undoStack.value.shift();
  redoStack.value = [];
}

function applySnap(raw: string) {
  let data: EditorSnap;
  try {
    data = JSON.parse(raw) as EditorSnap;
  } catch {
    return;
  }
  if (data.welcomeLayout) store.applyWelcomeLayout(data.welcomeLayout, welcomeScope.value);
  if (kioskId.value && data.kioskLayout) {
    store.setKioskLayout(kioskId.value, data.kioskLayout);
  }
  if (data.logo) store.setCustomLogo(data.logo);
  else store.clearCustomLogo();
  if (data.startBtn) store.setCustomStartButton(data.startBtn);
  else store.clearCustomStartButton();
  if (data.startBtnStyle) store.applyStartButtonStyle(data.startBtnStyle);
}

function undo() {
  const prev = undoStack.value.pop();
  if (!prev) return;
  redoStack.value.push(currentSnap());
  applySnap(prev);
}

function redo() {
  const next = redoStack.value.pop();
  if (!next) return;
  undoStack.value.push(currentSnap());
  applySnap(next);
}

function clearHistory() {
  undoStack.value = [];
  redoStack.value = [];
  clipboard.value = null;
}

function offsetBox(box: WelcomeBox): WelcomeBox {
  const shift = dupShift();
  return clampBox({ ...box, x: box.x + shift.x, y: box.y + shift.y });
}

function selectedItem(): string | null {
  if (kioskId.value) {
    return isKioskMovableLayer(kioskId.value, selectedLayer.value)
      ? selectedLayer.value
      : null;
  }
  return isMovableLayer(selectedLayer.value) ? selectedLayer.value : null;
}

function isLockedLayer(id: string) {
  if (kioskId.value) return isKioskLockedLayer(kioskId.value, id);
  return id === "logo" || id === "start" || id === "background";
}

function copySelected() {
  const id = selectedItem();
  if (!id || isLockedLayer(id)) return;
  if (kioskId.value) {
    const layout = store.ensureKioskLayout(kioskId.value);
    const box = getKioskItemBox(layout, id);
    if (!box) return;
    const asset = isAssetId(id)
      ? layout.assets.find((a) => `asset:${a.id}` === id)
      : undefined;
    clipboard.value = {
      id,
      box: { ...box },
      logoUrl: null,
      assetSrc: asset?.src,
      assetName: asset?.name,
      assetKind: asset?.kind,
      text: asset?.kind === "text" ? asset.text : undefined,
    };
    return;
  }
  const layout = store.ensureWelcomeLayout(welcomeScope.value);
  const box = getItemBox(layout, id);
  if (!box) return;
  const asset = isAssetId(id)
    ? layout.assets.find((a) => `asset:${a.id}` === id)
    : undefined;
  clipboard.value = {
    id,
    box: { ...box },
    logoUrl: id === "logo" ? store.customLogoUrl : null,
    startBtnUrl: id === "start" ? store.customStartButtonUrl : null,
    assetSrc: asset?.src,
    assetName: asset?.name,
    assetKind: asset?.kind,
    text: asset?.kind === "text" ? asset.text : undefined,
  };
}

function pasteClipboard() {
  const clip = clipboard.value;
  if (!clip || isLockedLayer(clip.id)) return;
  checkpoint();
  if (clip.assetKind === "text" || clip.text) {
    selectedLayer.value = addAssetToScreen(
      "",
      clip.assetName || "Text",
      offsetBox(clip.box),
      "text",
      clip.text,
    );
    return;
  }
  if (clip.assetSrc) {
    selectedLayer.value = addAssetToScreen(
      clip.assetSrc,
      clip.assetName || (clip.assetKind === "video" ? "Video" : "Image"),
      offsetBox(clip.box),
      clip.assetKind || "image",
    );
    return;
  }
  if (kioskId.value) return;
  const layout = store.ensureWelcomeLayout(welcomeScope.value);
  const current = getItemBox(layout, clip.id);
  if (!current) return;
  store.setWelcomeItem(clip.id, offsetBox(current), welcomeScope.value);
  if (clip.id === "logo" && clip.logoUrl) store.setCustomLogo(clip.logoUrl);
  if (clip.id === "start" && clip.startBtnUrl)
    store.setCustomStartButton(clip.startBtnUrl);
  selectedLayer.value = clip.id;
}

function duplicateSelected() {
  const id = selectedItem();
  if (!id || isLockedLayer(id)) return;
  copySelected();
  pasteClipboard();
}

async function pasteFromKeyboard() {
  try {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const type = item.types.find((t) => t.startsWith("image/"));
      if (!type) continue;
      const blob = await item.getType(type);
      applyPastedImage(
        new File([blob], "pasted.png", { type: blob.type || "image/png" }),
      );
      return;
    }
  } catch {
    /* system clipboard has no image, or permission was denied */
  }
  pasteClipboard();
}

function applyPastedImage(file: File) {
  if (selectedLayer.value === "logo") {
    checkpoint();
    const reader = new FileReader();
    reader.onload = () => store.setCustomLogo(reader.result as string);
    reader.readAsDataURL(file);
    return;
  }
  if (selectedLayer.value === "start") {
    checkpoint();
    const reader = new FileReader();
    reader.onload = () =>
      store.setCustomStartButton(reader.result as string);
    reader.readAsDataURL(file);
    return;
  }
  if (isAssetId(selectedLayer.value)) {
    void onDropFiles({ files: [file], layer: selectedLayer.value });
    return;
  }
  void addAssetFile(file);
}

function onEditorKey(e: KeyboardEvent) {
  if (e.key === "Escape" && showShortcuts.value) {
    e.preventDefault();
    showShortcuts.value = false;
    return;
  }
  if (!editorIsActive()) return;
  const tag = (e.target as HTMLElement | null)?.tagName;
  if (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    (e.target as HTMLElement | null)?.isContentEditable
  ) {
    return;
  }
  const meta = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();

  if (meta && key === "s") {
    e.preventDefault();
    saveScreen();
    return;
  }
  if (meta && key === "z" && !e.shiftKey) {
    e.preventDefault();
    undo();
    return;
  }
  if (meta && (key === "y" || (key === "z" && e.shiftKey))) {
    e.preventDefault();
    redo();
    return;
  }
  if (meta && key === "c") {
    e.preventDefault();
    copySelected();
    return;
  }
  if (meta && key === "v") {
    e.preventDefault();
    void pasteFromKeyboard();
    return;
  }
  if (meta && key === "d") {
    e.preventDefault();
    duplicateSelected();
    return;
  }
  if (e.key === "[" ) {
    e.preventDefault();
    sendSelected(meta ? "back" : "backward");
    return;
  }
  if (e.key === "]") {
    e.preventDefault();
    sendSelected(meta ? "front" : "forward");
    return;
  }
  if (e.key === "Delete" || e.key === "Backspace") {
    if (!isAssetId(selectedLayer.value)) return;
    e.preventDefault();
    deleteSelectedAsset();
    return;
  }

  const id = selectedItem();
  if (!id) return;
  let current: WelcomeBox | null = null;
  if (kioskId.value) {
    const layout = store.ensureKioskLayout(kioskId.value);
    current = getKioskItemBox(layout, id);
  } else {
  const layout = store.ensureWelcomeLayout(welcomeScope.value);
    current = getItemBox(layout, id);
  }
  if (!current) return;
  const box = { ...current };
  const stepX = (e.shiftKey ? 10 : 1) / canvasW.value;
  const stepY = (e.shiftKey ? 10 : 1) / canvasH.value;
  if (e.key === "ArrowLeft") box.x -= stepX;
  else if (e.key === "ArrowRight") box.x += stepX;
  else if (e.key === "ArrowUp") box.y -= stepY;
  else if (e.key === "ArrowDown") box.y += stepY;
  else return;
  e.preventDefault();
  checkpoint();
  if (kioskId.value) store.setKioskItem(kioskId.value, id, box);
  else store.setWelcomeItem(id, box, welcomeScope.value);
}

function onEditorPaste(e: ClipboardEvent) {
  if (!editorIsActive()) return;
  const tag = (e.target as HTMLElement | null)?.tagName;
  if (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    (e.target as HTMLElement | null)?.isContentEditable
  ) {
    return;
  }
  const file = [...(e.clipboardData?.files || [])].find((f) =>
    f.type.startsWith("image/"),
  );
  if (!file) return;
  e.preventDefault();
  applyPastedImage(file);
}

let previewAlive = true;

function observePreview() {
  if (!previewAlive || !resizeObserver) return;
  resizeObserver.disconnect();
  const editor = asEl(editorRef.value);
  const thumb = asEl(thumbRef.value);
  const frame = asEl(frameRef.value);
  if (editor) resizeObserver.observe(editor);
  if (thumb) resizeObserver.observe(thumb);
  if (frame) resizeObserver.observe(frame);
  fitPreview();
}

onMounted(() => {
  previewAlive = true;
  resizeObserver = new ResizeObserver(() => {
    if (previewAlive) fitPreview();
  });
  visibilityObserver = new IntersectionObserver((entries) => {
    if (!previewAlive) return;
    if (entries.some((e) => e.isIntersecting && e.intersectionRatio > 0)) {
      void nextTick(() => {
        if (previewAlive) fitPreview();
      });
    }
  });
  if (editorRef.value) visibilityObserver.observe(editorRef.value);
  observePreview();
  window.addEventListener("keydown", onEditorKey);
  window.addEventListener("paste", onEditorPaste);
});

onBeforeUnmount(() => {
  previewAlive = false;
  if (saveFlashTimer) clearTimeout(saveFlashTimer);
  store.flushScreenLayouts();
  resizeObserver?.disconnect();
  visibilityObserver?.disconnect();
  document.removeEventListener("mousedown", closeShortcutsOnOutside);
  window.removeEventListener("keydown", onEditorKey);
  window.removeEventListener("paste", onEditorPaste);
});

watch(selectedScreen, async (id) => {
  store.flushScreenLayouts();
  selectedLayer.value = "background";
  if (id === "welcome" || id === "polaroidWelcome") {
    store.ensureWelcomeLayout(welcomeScope.value);
    const fill =
      welcomeScope.value === "polaroid"
        ? store.polaroidWelcomeBackgroundFill
        : store.welcomeBackgroundFill;
    const bgType =
      welcomeScope.value === "polaroid"
        ? store.polaroidTitleBackgroundType
        : store.titleBackgroundType;
    titleBgMediaChoice.value =
      fill === "color" ? "color" : fill === "media" ? (
        bgType === "image" ? "image" : "video"
      ) : "theme";
    clearHistory();
  } else if (isKioskScreenId(id)) {
    const layout = store.ensureKioskLayout(id);
    const fill = layout.backgroundFill;
    kioskBgTab.value =
      fill === "media" ? "image" : fill === "color" ? "color" : "theme";
    clearHistory();
  }
  await nextTick();
  if (previewAlive) observePreview();
});

const previewWidth = computed(() => `${Math.round(canvasW.value * previewScale.value)}px`);
const previewHeight = computed(() => `${Math.round(canvasH.value * previewScale.value)}px`);

const logoInputRef = ref<HTMLInputElement | null>(null);
const textContentRef = ref<HTMLTextAreaElement | null>(null);
const startBtnInputRef = ref<HTMLInputElement | null>(null);
const kioskBtnInputRef = ref<HTMLInputElement | null>(null);
const titleBgImageInputRef = ref<HTMLInputElement | null>(null);
const titleBgVideoInputRef = ref<HTMLInputElement | null>(null);
const titleBgMediaChoice = ref<"theme" | "image" | "video" | "color">("theme");
const titleBgError = ref("");
const titleBgBusy = ref(false);
const hexDraft = ref(store.welcomeBackgroundColor);

const BG_SWATCHES = [
  "#f4ead5",
  "#e8d5b5",
  "#ffffff",
  "#000000",
  "#3d2b1f",
  "#6b3b11",
  "#c4a35a",
  "#8b1e1e",
];

const activeBgColor = computed(() => {
  if (kioskId.value) {
    return store.kioskLayoutOf(kioskId.value)?.backgroundColor || "#f4ead5";
  }
  return welcomeScope.value === "polaroid"
    ? store.polaroidWelcomeBackgroundColor
    : store.welcomeBackgroundColor;
});

watch(activeBgColor, (c) => {
    hexDraft.value = c;
});

function chooseBgMode(mode: "image" | "video" | "color" | "theme") {
  if (kioskId.value) {
    store.setKioskBackgroundFill(
      kioskId.value,
      mode === "color" ? "color" : mode === "theme" ? "theme" : "media",
    );
    kioskBgTab.value = mode;
    return;
  }
  titleBgMediaChoice.value = mode;
  const fill = mode === "color" ? "color" : mode === "theme" ? "theme" : "media";
  if (welcomeScope.value === "polaroid") store.setPolaroidWelcomeBackgroundFill(fill);
  else store.setWelcomeBackgroundFill(fill);
}

const kioskBgTab = ref<"theme" | "image" | "video" | "color">("theme");

const kioskBgIsCustom = computed(() =>
  kioskId.value ? store.kioskHasCustomBackground(kioskId.value) : false,
);
const inspectorBgUrl = computed(() => {
  if (kioskId.value) {
    return store.kioskHasCustomBackground(kioskId.value)
      ? store.kioskBackgroundUrl(kioskId.value)
      : null;
  }
  return welcomeScope.value === "polaroid"
    ? store.polaroidTitleBackgroundUrl
    : store.titleBackgroundUrl;
});
const inspectorBgType = computed(() => {
  if (kioskId.value) return store.kioskBackgroundType(kioskId.value);
  return welcomeScope.value === "polaroid"
    ? store.polaroidTitleBackgroundType
    : store.titleBackgroundType;
});
const inspectorHasImage = computed(
  () => inspectorBgType.value === "image" && !!inspectorBgUrl.value,
);
const inspectorHasVideo = computed(
  () => inspectorBgType.value === "video" && !!inspectorBgUrl.value,
);
const inspectorCanClear = computed(() => {
  if (kioskId.value) return kioskBgIsCustom.value;
  return welcomeScope.value === "polaroid"
    ? !!store.polaroidTitleBackgroundUrl
    : !!store.titleBackgroundUrl;
});

function setEditorBackgroundColor(color: string) {
  if (kioskId.value) {
    store.setKioskBackgroundColor(kioskId.value, color);
    return;
  }
  if (welcomeScope.value === "polaroid") {
    store.setPolaroidWelcomeBackgroundColor(color);
    return;
  }
  store.setWelcomeBackgroundColor(color);
}

function applyHexColor() {
  setEditorBackgroundColor(hexDraft.value);
  if (kioskId.value) {
    hexDraft.value = store.ensureKioskLayout(kioskId.value).backgroundColor;
    return;
  }
  hexDraft.value =
    welcomeScope.value === "polaroid"
      ? store.polaroidWelcomeBackgroundColor
      : store.welcomeBackgroundColor;
}

watch(
  () =>
    [
      welcomeScope.value === "polaroid"
        ? store.polaroidWelcomeBackgroundFill
        : store.welcomeBackgroundFill,
      welcomeScope.value === "polaroid"
        ? store.polaroidTitleBackgroundType
        : store.titleBackgroundType,
    ] as const,
  ([fill, type]) => {
    if (kioskId.value) return;
    if (fill === "color") {
      titleBgMediaChoice.value = "color";
      return;
    }
    if (fill === "theme") {
      titleBgMediaChoice.value = "theme";
      return;
    }
    if (type === "video" || type === "image") {
      titleBgMediaChoice.value = type;
      return;
    }
    titleBgMediaChoice.value = "image";
  },
  { immediate: true },
);

function triggerLogoInput() {
  logoInputRef.value?.click();
}
function onLogoChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file || !file.type.startsWith("image/")) return;
  checkpoint();
  const mode = isPolaroidWorkspace.value
    ? "polaroid"
    : isNewspaperWorkspace.value
      ? "newspaper"
      : "enclose";
  const reader = new FileReader();
  reader.onload = () => {
    store.setCustomLogo(reader.result as string, mode);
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
  checkpoint();
  const mode = isPolaroidWorkspace.value
    ? "polaroid"
    : isNewspaperWorkspace.value
      ? "newspaper"
      : "enclose";
  store.clearCustomLogo(mode);
}
function triggerStartBtnInput() {
  startBtnInputRef.value?.click();
}
function onStartBtnChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file || !file.type.startsWith("image/")) return;
  checkpoint();
  const reader = new FileReader();
  reader.onload = () => {
    store.setCustomStartButton(reader.result as string);
  };
  reader.readAsDataURL(file);
  input.value = "";
}
async function clearStartButton() {
  const ok = await confirmDelete({
    title: "Remove start button?",
    message: "Remove the custom start button image?",
    confirmLabel: "Remove",
  });
  if (!ok) return;
  checkpoint();
  store.clearCustomStartButton();
}
function updateLogoScale(e: Event) {
  store.setTitleLogoScale(parseFloat((e.target as HTMLInputElement).value));
}
function updateStartBtnScale(e: Event) {
  store.setStartButtonScale(parseFloat((e.target as HTMLInputElement).value));
}
function patchStartButton(patch: Partial<WelcomeStartButtonStyle>) {
  const touchesText =
    patch.fontFamily !== undefined ||
    patch.fontSize !== undefined ||
    patch.fontWeight !== undefined ||
    patch.italic !== undefined ||
    patch.labelColor !== undefined;
  if (
    touchesText &&
    patch.label === undefined &&
    !store.startButtonStyle.label.trim()
  ) {
    store.setStartButtonStyle({ label: "Click Here To Start", ...patch });
    return;
  }
  store.setStartButtonStyle(patch);
}
async function resetStartButtonLook() {
  const ok = await confirmDelete({
    title: "Reset start button?",
    message:
      "Reset the start button to its default look? Custom label, colors, and type will be removed.",
    confirmLabel: "Reset",
  });
  if (!ok) return;
  checkpoint();
  store.resetStartButtonStyle();
}

function patchKioskButton(patch: Partial<KioskButtonStyle>) {
  if (!kioskId.value) return;
  store.updateKioskButton(kioskId.value, selectedLayer.value, patch);
}

function triggerKioskBtnInput() {
  kioskBtnInputRef.value?.click();
}

function onKioskBtnChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file || !file.type.startsWith("image/")) return;
  checkpoint();
  const reader = new FileReader();
  reader.onload = () => {
    patchKioskButton({ imageSrc: reader.result as string });
  };
  reader.readAsDataURL(file);
  input.value = "";
}

async function clearKioskButtonImage() {
  const ok = await confirmDelete({
    title: "Remove button image?",
    message: "Remove this button's image?",
    confirmLabel: "Remove",
  });
  if (!ok) return;
  checkpoint();
  patchKioskButton({ imageSrc: undefined });
}

function updateKioskBtnScale(e: Event) {
  if (!kioskId.value) return;
  store.setKioskButtonScale(
    kioskId.value,
    selectedLayer.value,
    parseFloat((e.target as HTMLInputElement).value),
  );
}

async function resetKioskButtonLook() {
  if (!kioskId.value) return;
  const ok = await confirmDelete({
    title: "Reset this button?",
    message:
      "Reset this button to its default look? Custom label, colors, and image will be removed.",
    confirmLabel: "Reset",
  });
  if (!ok) return;
  checkpoint();
  store.resetKioskButton(kioskId.value, selectedLayer.value);
}

async function handleTitleBgFile(kind: "image" | "video", event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  titleBgError.value = "";
  if (!file) return;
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
    const ok = kioskId.value
      ? await store.setKioskBackgroundFile(kioskId.value, kind, file)
      : welcomeScope.value === "polaroid"
        ? await store.setPolaroidTitleBackgroundFile(kind, file)
        : await store.setTitleBackgroundFile(kind, file);
    if (!ok) {
      titleBgError.value = "Couldn't save the background. Check the app log for details.";
    }
  } catch (e) {
    titleBgError.value = e instanceof Error ? e.message : "Upload failed.";
  } finally {
    titleBgBusy.value = false;
  }
}

const inspectorTitle = computed(() => {
  if (kioskId.value) {
    return kioskLayerLabel(
      kioskId.value,
      selectedLayer.value,
      store.kioskLayoutOf(kioskId.value),
    );
  }
  return layerLabel(selectedLayer.value, activeWelcomeLayout());
});

const workspaceTitle = computed(() => {
  if (kioskId.value) return kioskScreenDef(kioskId.value).name;
  return welcomeScope.value === "polaroid" ? "Polaroid welcome" : "Welcome screen";
});

const workspaceBoothLabel = computed(() => {
  if (!selectedScreen.value) return "";
  if (
    selectedScreen.value === "polaroidWelcome" ||
    (kioskId.value && POLAROID_SCREEN_IDS.includes(kioskId.value)) ||
    kioskId.value === "polaroid"
  ) {
    return "Polaroid";
  }
  if (kioskId.value && NEWSPAPER_SCREEN_IDS.includes(kioskId.value)) {
    return "Newspaper";
  }
  return "Enclose";
});

const layerRows = computed(() => {
  if (kioskId.value) {
    const layout = store.kioskLayoutOf(kioskId.value);
    const movable = layout
      ? [...layout.order].reverse()
      : [...kioskScreenDef(kioskId.value).items.map((i) => i.id)].reverse();
    return [
      ...movable.map((id) => ({
        id,
        label: kioskLayerLabel(kioskId.value!, id, layout),
        locked: isLockedLayer(id),
      })),
      { id: "background" as const, label: "Background", locked: true },
    ];
  }
  const layout = activeWelcomeLayout();
  const movable = layout ? [...layout.order].reverse() : ["start", "logo"];
  return [
    ...movable.map((id) => ({
      id,
      label: layerLabel(id, layout),
      locked: isLockedLayer(id),
    })),
    { id: "background" as const, label: "Background", locked: true },
  ];
});

const selectedAsset = computed(() => {
  if (!isAssetId(selectedLayer.value)) return null;
  const key = selectedLayer.value.slice(6);
  return activeAssets().find((a) => a.id === key) ?? null;
});

const selectedFixedText = computed(() => {
  const item = selectedKioskItem();
  if (!kioskId.value || item?.kind !== "text") return null;
  const layout = store.kioskLayoutOf(kioskId.value);
  return parseTextStyle(layout?.texts[selectedLayer.value] ?? item.text);
});

const selectedText = computed(() => {
  if (selectedFixedText.value) return selectedFixedText.value;
  return selectedAsset.value?.kind === "text"
    ? parseTextStyle(selectedAsset.value.text)
    : null;
});

const screenDirty = computed(() => layoutDirty());
</script>

<template>
  <div
    ref="editorRef"
    class="screen-editor"
    :style="{
      '--editor-aspect': effectiveOrientation === 'portrait' ? '9 / 16' : '16 / 9',
    }"
  >
    <div v-if="!selectedScreen" class="screen-picker">
      <p class="screen-picker__intro">
        Choose a screen to edit.
        <template v-if="screenOrientation === 'portrait'">
          This screen is portrait, so these layouts are separate from landscape.
        </template>
      </p>
      <section
        v-for="group in SCREEN_GROUPS"
        :key="group.id"
        class="screen-group"
      >
        <header class="screen-group__head">
          <h3 class="screen-group__name">{{ group.name }}</h3>
          <p class="screen-group__hint">{{ group.hint }}</p>
        </header>
        <div class="screen-grid">
          <div
            v-for="screen in group.screens"
            :key="screen.id"
            class="screen-card"
            role="button"
            tabindex="0"
            :aria-label="`Edit ${screen.name}`"
            @click="selectedScreen = screen.id"
            @keydown.enter.prevent="selectedScreen = screen.id"
            @keydown.space.prevent="selectedScreen = screen.id"
          >
            <div
              :ref="screen.id === 'welcome' ? 'thumbRef' : undefined"
              class="screen-card__thumb"
              :style="cardIsPortrait(screen.id) ? { aspectRatio: '9 / 16', maxHeight: '220px', margin: '0 auto' } : undefined"
            >
              <div
                class="preview-stage"
                :style="{
                  width: `${cardIsPortrait(screen.id) ? 1080 : canvasW}px`,
                  height: `${cardIsPortrait(screen.id) ? 1920 : canvasH}px`,
                  transform: `scale(${cardIsPortrait(screen.id) ? Math.min(thumbScale, 220 / 1920) : thumbScale})`,
                }"
              >
                <WelcomeStage
                  v-if="screen.id === 'welcome' || screen.id === 'polaroidWelcome'"
                  :key="`thumb-${screen.id}`"
                  :scope="screen.id === 'polaroidWelcome' ? 'polaroid' : 'booth'"
                  instant
                  canvas
                />
                <KioskStage
                  v-else-if="isKioskScreenId(screen.id)"
                  :key="`thumb-${screen.id}`"
                  :screen-id="screen.id"
                  canvas
                />
              </div>
            </div>
            <span class="screen-card__type">{{ group.name }}</span>
            <span class="screen-card__name">{{ screen.name }}</span>
            <span class="screen-card__desc">{{ screen.description }}</span>
          </div>
        </div>
      </section>
    </div>

    <div v-else class="screen-workspace">
      <div class="screen-toolbar">
        <button type="button" class="screen-back" @click="leaveWorkspace">
          ← Screens
        </button>
        <h2 class="screen-toolbar__title">
          {{ workspaceTitle }}
          <span v-if="workspaceBoothLabel" class="screen-orient-badge">
            {{ workspaceBoothLabel }}
          </span>
          <span v-if="effectiveOrientation === 'portrait'" class="screen-orient-badge">
            Portrait
          </span>
        </h2>
        <div class="screen-history">
          <button
            type="button"
            class="screen-icon-btn"
            :disabled="!canUndo"
            title="Undo (Ctrl+Z)"
            aria-label="Undo"
            @click="undo"
          >
            <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path
                d="M9 8H5V4M5.3 16.7A8 8 0 1 0 7 7.3"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </button>
          <button
            type="button"
            class="screen-icon-btn"
            :disabled="!canRedo"
            title="Redo (Ctrl+Y)"
            aria-label="Redo"
            @click="redo"
          >
            <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path
                d="M15 8h4V4M18.7 16.7A8 8 0 1 1 17 7.3"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </button>
          <div ref="shortcutsRef" class="screen-shortcuts">
            <button
              type="button"
              class="screen-icon-btn"
              :class="{ 'screen-icon-btn--on': showShortcuts }"
              title="Editor tips"
              aria-label="Editor tips"
              :aria-expanded="showShortcuts"
              @click="showShortcuts = !showShortcuts"
            >
              <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="2" />
                <path
                  d="M12 11v6M12 8h.01"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                />
              </svg>
            </button>
            <div
              v-if="showShortcuts"
              class="screen-shortcuts__panel"
              role="dialog"
              aria-label="Editor tips"
            >
              <h3 class="screen-shortcuts__title">Editor tips</h3>
              <p class="screen-shortcuts__note">
                <span class="screen-shortcuts__lock" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none">
                    <rect
                      x="5"
                      y="11"
                      width="14"
                      height="10"
                      rx="2"
                      stroke="currentColor"
                      stroke-width="2"
                    />
                    <path
                      d="M8 11V8a4 4 0 0 1 8 0v3"
                      stroke="currentColor"
                      stroke-width="2"
                      stroke-linecap="round"
                    />
                  </svg>
                </span>
                A lock means the layer cannot be deleted or duplicated. You can still move, resize, and change its order.
              </p>
              <h4 class="screen-shortcuts__subtitle">Keyboard shortcuts</h4>
              <dl class="screen-shortcuts__list">
                <div>
                  <dt>Undo</dt>
                  <dd><kbd>{{ shortcutMod }}</kbd><kbd>Z</kbd></dd>
                </div>
                <div>
                  <dt>Redo</dt>
                  <dd><kbd>{{ shortcutMod }}</kbd><kbd>Y</kbd></dd>
                </div>
                <div>
                  <dt>Copy</dt>
                  <dd><kbd>{{ shortcutMod }}</kbd><kbd>C</kbd></dd>
                </div>
                <div>
                  <dt>Paste</dt>
                  <dd><kbd>{{ shortcutMod }}</kbd><kbd>V</kbd></dd>
                </div>
                <div>
                  <dt>Duplicate</dt>
                  <dd><kbd>{{ shortcutMod }}</kbd><kbd>D</kbd></dd>
                </div>
                <div>
                  <dt>Nudge</dt>
                  <dd><kbd>↑</kbd><kbd>↓</kbd><kbd>←</kbd><kbd>→</kbd></dd>
                </div>
                <div>
                  <dt>Nudge farther</dt>
                  <dd><kbd>Shift</kbd><span>+</span><kbd>Arrow</kbd></dd>
                </div>
                <div>
                  <dt>Move without snap</dt>
                  <dd><kbd>Alt</kbd><span>+</span><span>drag</span></dd>
                </div>
                <div>
                  <dt>Forward / back</dt>
                  <dd><kbd>]</kbd><kbd>[</kbd></dd>
                </div>
                <div>
                  <dt>Front / back</dt>
                  <dd><kbd>{{ shortcutMod }}</kbd><kbd>]</kbd></dd>
                </div>
                <div>
                  <dt>Edit text</dt>
                  <dd>Double-click</dd>
                </div>
                <div>
                  <dt>Delete</dt>
                  <dd><kbd>Del</kbd></dd>
                </div>
              </dl>
            </div>
          </div>
        </div>
        <div class="screen-add">
          <input
            ref="assetInputRef"
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
            class="upload-card-input"
            @change="onAssetInput"
          />
          <input
            ref="videoAssetInputRef"
            type="file"
            accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov,.m4v"
            class="upload-card-input"
            @change="onAssetInput"
          />
          <input
            ref="fontInputRef"
            type="file"
            :accept="FONT_FILE_ACCEPT"
            class="upload-card-input"
            @change="onFontInput"
          />
          <button
            type="button"
            class="screen-icon-btn"
            title="Add image"
            aria-label="Add image"
            @click="assetInputRef?.click()"
          >
            <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <rect
                x="3"
                y="5"
                width="18"
                height="14"
                rx="2"
                stroke="currentColor"
                stroke-width="2"
              />
              <circle cx="8.5" cy="10" r="1.5" fill="currentColor" />
              <path
                d="M21 16.2 15.2 10l-8.7 7"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </button>
          <button
            type="button"
            class="screen-icon-btn"
            title="Add video"
            aria-label="Add video"
            @click="videoAssetInputRef?.click()"
          >
            <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <rect
                x="3"
                y="6"
                width="12"
                height="12"
                rx="2"
                stroke="currentColor"
                stroke-width="2"
              />
              <path
                d="M15 10.2 21 7v10l-6-3.2v-3.6Z"
                stroke="currentColor"
                stroke-width="2"
                stroke-linejoin="round"
              />
            </svg>
          </button>
          <button
            type="button"
            class="screen-icon-btn"
            title="Add text"
            aria-label="Add text"
            @click="addText"
          >
            <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path
                d="M5 6V5h14v1M12 5v14M8 19h8"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </button>
          <button
            type="button"
            class="screen-icon-btn"
            title="Import font"
            aria-label="Import font"
            @click="triggerFontImport"
          >
            <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path
                d="M5 19h14M8 8l4-4 4 4M12 4v11"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
              <path
                d="M6 14.5V16h12v-1.5"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
              />
            </svg>
          </button>
        </div>
        <button
          type="button"
          class="screen-guides"
          :class="{ 'screen-guides--on': showGuides }"
          :aria-pressed="showGuides"
          @click="showGuides = !showGuides"
        >
          Guides
        </button>
        <button type="button" class="screen-reset" @click="resetLayout">
          Reset
        </button>
        <button
          type="button"
          class="screen-save"
          :disabled="saveFlash"
          @click="saveScreen"
        >
          {{ saveFlash || !screenDirty ? "Saved" : "Save" }}
        </button>
      </div>

      <div class="screen-workspace__body">
        <aside class="layers-panel">
          <div class="layer-box__head">
            <span>Layers</span>
            <div class="layer-box__actions">
              <button
                type="button"
                class="layer-btn"
                :disabled="!selectedItem()"
                title="Send to back"
                @click="sendSelected('back')"
              >
                Back
              </button>
              <button
                type="button"
                class="layer-btn"
                :disabled="!selectedItem()"
                title="Send to front"
                @click="sendSelected('front')"
              >
                Front
              </button>
            </div>
          </div>
          <div class="layer-list">
            <button
              v-for="row in layerRows"
              :key="row.id"
              type="button"
              class="layer-row"
              :class="{
                'layer-row--on': selectedLayer === row.id,
                'layer-row--dragging': dragLayerId === row.id,
                'layer-row--over': dragOverLayerId === row.id,
                'layer-row--locked': row.locked,
                'layer-row--fixed': row.id === 'background',
              }"
              :draggable="row.id !== 'background'"
              :title="row.locked ? 'Cannot delete or duplicate' : undefined"
              @click="selectedLayer = row.id"
              @dragstart="onLayerDragStart(row.id, $event)"
              @dragover="onLayerDragOver(row.id, $event)"
              @drop="onLayerDrop(row.id, $event)"
              @dragend="onLayerDragEnd"
            >
              <span
                v-if="row.id !== 'background'"
                class="layer-row__grip"
                aria-hidden="true"
              >⋮⋮</span>
              <span class="layer-row__name">{{ row.label }}</span>
              <span
                v-if="row.locked"
                class="layer-row__lock"
                aria-label="Locked"
              >
                <svg viewBox="0 0 24 24" fill="none">
                  <rect
                    x="5"
                    y="11"
                    width="14"
                    height="10"
                    rx="2"
                    stroke="currentColor"
                    stroke-width="2"
                  />
                  <path
                    d="M8 11V8a4 4 0 0 1 8 0v3"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                  />
                </svg>
              </span>
            </button>
          </div>
        </aside>

        <div ref="frameRef" class="preview-frame">
          <div
            class="preview-sizer"
            :style="{ width: previewWidth, height: previewHeight }"
          >
            <div
              class="preview-stage"
              :style="{
                width: `${canvasW}px`,
                height: `${canvasH}px`,
                transform: `scale(${previewScale})`,
              }"
            >
              <WelcomeStage
                v-if="isWelcome"
                :key="`welcome-editor-${welcomeScope}`"
                :scope="welcomeScope"
                interactive
                instant
                canvas
                :show-guides="showGuides"
                :selected="selectedLayer"
                @select="selectedLayer = $event"
                @drop-files="onDropFiles"
                @history-checkpoint="checkpoint"
              />
              <KioskStage
                v-else-if="kioskId"
                :key="`kiosk-editor-${kioskId}`"
                :screen-id="kioskId"
                interactive
                canvas
                :show-guides="showGuides"
                :selected="selectedLayer"
                :carousel-play="carouselPlay"
                :carousel-dir="carouselDir"
                @select="selectedLayer = $event"
                @drop-files="onDropFiles"
                @history-checkpoint="checkpoint"
              />
            </div>
          </div>
        </div>

        <aside class="inspector">
          <h3 class="inspector__title">{{ inspectorTitle }}</h3>
          <p v-if="fontImportError" class="inspector__error">
            {{ fontImportError }}
          </p>

          <template v-if="selectedLayer === 'background'">
            <div
              class="bg-tabs"
              role="tablist"
              aria-label="Background type"
            >
              <button
                type="button"
                role="tab"
                class="bg-tabs__tab"
                :class="{
                  'bg-tabs__tab--on': kioskId
                    ? kioskBgTab === 'theme'
                    : titleBgMediaChoice === 'theme',
                }"
                :aria-selected="
                  kioskId ? kioskBgTab === 'theme' : titleBgMediaChoice === 'theme'
                "
                @click="chooseBgMode('theme')"
              >
                Theme
              </button>
              <button
                type="button"
                role="tab"
                class="bg-tabs__tab"
                :class="{
                  'bg-tabs__tab--on': kioskId
                    ? kioskBgTab === 'image'
                    : titleBgMediaChoice === 'image',
                }"
                :aria-selected="kioskId ? kioskBgTab === 'image' : titleBgMediaChoice === 'image'"
                @click="chooseBgMode('image')"
              >
                Image
              </button>
              <button
                type="button"
                role="tab"
                class="bg-tabs__tab"
                :class="{
                  'bg-tabs__tab--on': kioskId
                    ? kioskBgTab === 'video'
                    : titleBgMediaChoice === 'video',
                }"
                :aria-selected="kioskId ? kioskBgTab === 'video' : titleBgMediaChoice === 'video'"
                @click="chooseBgMode('video')"
              >
                Video
              </button>
              <button
                type="button"
                role="tab"
                class="bg-tabs__tab"
                :class="{
                  'bg-tabs__tab--on': kioskId
                    ? kioskBgTab === 'color'
                    : titleBgMediaChoice === 'color',
                }"
                :aria-selected="kioskId ? kioskBgTab === 'color' : titleBgMediaChoice === 'color'"
                @click="chooseBgMode('color')"
              >
                Color
              </button>
            </div>
            <p
              v-if="kioskId ? kioskBgTab === 'theme' : titleBgMediaChoice === 'theme'"
              class="inspector__hint"
            >
              <template v-if="workspaceBoothLabel === 'Polaroid'">
                Default Polaroid look — black background, white text, and
                outlined buttons.
              </template>
              <template v-else>
                Default booth frame — wood border, corner ornaments, and paper.
              </template>
              Switch to Image, Video, or Color to replace it.
            </p>
            <div
              v-show="kioskId ? kioskBgTab === 'color' : titleBgMediaChoice === 'color'"
              class="color-editor"
            >
              <div class="color-editor__row">
                <input
                  class="color-editor__picker"
                  type="color"
                  :value="activeBgColor"
                  aria-label="Background color"
                  @input="
                    setEditorBackgroundColor(
                      ($event.target as HTMLInputElement).value,
                    )
                  "
                />
                <input
                  v-model="hexDraft"
                  class="color-editor__hex"
                  type="text"
                  spellcheck="false"
                  maxlength="7"
                  aria-label="Hex color"
                  @change="applyHexColor"
                  @keydown.enter.prevent="applyHexColor"
                />
              </div>
              <div class="color-editor__swatches">
                <button
                  v-for="swatch in BG_SWATCHES"
                  :key="swatch"
                  type="button"
                  class="color-swatch"
                  :class="{ 'color-swatch--active': activeBgColor === swatch }"
                  :style="{ background: swatch }"
                  :aria-label="swatch"
                  @click="setEditorBackgroundColor(swatch)"
                />
              </div>
            </div>
            <div
              v-show="kioskId ? kioskBgTab === 'image' : titleBgMediaChoice === 'image'"
              class="upload-card"
              :class="{ 'upload-card--filled': inspectorHasImage }"
              @click="titleBgImageInputRef?.click()"
            >
              <input
                ref="titleBgImageInputRef"
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                class="upload-card-input"
                @change="handleTitleBgFile('image', $event)"
              />
              <template v-if="inspectorHasImage && inspectorBgUrl">
                <img :src="inspectorBgUrl" alt="" class="upload-card-preview" />
              </template>
              <template v-else>
                <span class="upload-card-icon">+</span>
                <span class="upload-card-text">Upload image</span>
              </template>
            </div>
            <div
              v-show="kioskId ? kioskBgTab === 'video' : titleBgMediaChoice === 'video'"
              class="upload-card"
              :class="{ 'upload-card--filled': inspectorHasVideo }"
              @click="titleBgVideoInputRef?.click()"
            >
              <input
                ref="titleBgVideoInputRef"
                type="file"
                accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov,.m4v"
                class="upload-card-input"
                @change="handleTitleBgFile('video', $event)"
              />
              <template v-if="inspectorHasVideo && inspectorBgUrl">
                <video
                  :src="inspectorBgUrl"
                  class="upload-card-preview"
                  muted
                  playsinline
                />
              </template>
              <template v-else>
                <span class="upload-card-icon">+</span>
                <span class="upload-card-text">Upload video</span>
              </template>
            </div>
            <p v-if="titleBgBusy" class="form-hint">Saving background…</p>
            <p v-if="titleBgError" class="form-error">{{ titleBgError }}</p>
              <button
              v-if="inspectorCanClear"
                type="button"
                class="btn-clear"
                @click="clearTitleBackground"
              >
              Clear
              </button>
          </template>

          <template v-else-if="selectedLayer === 'logo'">
            <div
              class="upload-card"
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
                <img :src="store.customLogoUrl" alt="Custom logo" class="upload-card-preview" />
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
              </template>
            </div>
            <label class="form-label">
              Size {{ Math.round(store.titleLogoScale * 100) }}%
            </label>
            <input
              type="range"
              min="0.5"
              max="1.5"
              step="0.01"
              :value="store.titleLogoScale"
              class="form-range"
              @pointerdown="checkpoint"
              @input="updateLogoScale"
            />
          </template>

          <template v-else-if="selectedLayer === 'start'">
            <div
              class="upload-card"
              :class="{ 'upload-card--filled': store.customStartButtonUrl }"
              @click="triggerStartBtnInput()"
            >
              <input
                ref="startBtnInputRef"
                type="file"
                accept="image/png,image/jpeg,image/webp,image/svg+xml"
                class="upload-card-input"
                @change="onStartBtnChange"
              />
              <template v-if="store.customStartButtonUrl">
                <img
                  :src="store.customStartButtonUrl"
                  alt="Custom start button"
                  class="upload-card-preview"
                />
                <button
                  type="button"
                  class="upload-card-remove"
                  aria-label="Restore default button"
                  @click.stop="clearStartButton"
                >
                  ×
                </button>
              </template>
          <template v-else>
                <span class="upload-card-icon">+</span>
                <span class="upload-card-text">Upload button</span>
              </template>
            </div>
            <label class="form-label">
              Size {{ Math.round(store.startButtonScale * 100) }}%
            </label>
            <input
              type="range"
              min="0.5"
              max="1.5"
              step="0.01"
              :value="store.startButtonScale"
              class="form-range"
              @pointerdown="checkpoint"
              @input="updateStartBtnScale"
            />
            <p v-if="store.customStartButtonUrl" class="inspector__hint">
              Remove the uploaded image to edit the default button's label and
              colors.
            </p>
            <template v-else>
              <label class="form-label">Label</label>
              <input
                class="text-number"
                type="text"
                :value="store.startButtonStyle.label"
                placeholder="Click Here To Start"
                @pointerdown="checkpoint"
                @input="
                  patchStartButton({
                    label: ($event.target as HTMLInputElement).value,
                  })
                "
              />
              <p class="inspector__hint">
                Leave blank to keep the original artwork. Type a label to
                replace it with editable text.
              </p>
              <label class="form-label">Font</label>
              <FontFamilyPicker
                :model-value="store.startButtonStyle.fontFamily"
                :groups="fontGroups"
                :imported="store.importedFonts"
                @checkpoint="checkpoint"
                @update:model-value="patchStartButton({ fontFamily: $event })"
                @import="triggerFontImport"
                @remove="removeImportedFont"
              />
              <div class="text-row">
                <label class="text-field">
                  <span class="form-label">Type size</span>
                  <input
                    class="text-number"
                    type="number"
                    min="10"
                    max="64"
                    :value="Math.round(store.startButtonStyle.fontSize)"
                    @pointerdown="checkpoint"
                    @change="
                      patchStartButton({
                        fontSize: Number(
                          ($event.target as HTMLInputElement).value,
                        ),
                      })
                    "
                  />
                </label>
                <label class="text-field">
                  <span class="form-label">Weight</span>
                  <select
                    class="text-select"
                    :value="store.startButtonStyle.fontWeight"
                    @pointerdown="checkpoint"
                    @change="
                      patchStartButton({
                        fontWeight: Number(
                          ($event.target as HTMLSelectElement).value,
                        ),
                      })
                    "
                  >
                    <option
                      v-for="weight in TEXT_WEIGHTS"
                      :key="weight.value"
                      :value="weight.value"
                    >
                      {{ weight.label }}
                    </option>
                  </select>
                </label>
              </div>
              <div class="text-toggles">
                <button
                  type="button"
                  class="text-toggle"
                  :class="{
                    'text-toggle--on': store.startButtonStyle.italic,
                  }"
                  title="Italic"
                  aria-label="Italic"
                  @click="
                    checkpoint();
                    patchStartButton({
                      italic: !store.startButtonStyle.italic,
                    });
                  "
                >
                  <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <path
                      d="M10 5h9M5 19h9M15.5 5 8.5 19"
                      stroke="currentColor"
                      stroke-width="2"
                      stroke-linecap="round"
                    />
                  </svg>
                </button>
              </div>
              <label class="form-label">Text color</label>
              <div class="color-editor__row">
                <input
                  class="color-editor__picker"
                  type="color"
                  :value="shownStartStyle.labelColor"
                  aria-label="Button text color"
                  @pointerdown="checkpoint"
                  @input="
                    patchStartButton({
                      labelColor: ($event.target as HTMLInputElement).value,
                    })
                  "
                />
                <input
                  class="color-editor__hex"
                  type="text"
                  spellcheck="false"
                  maxlength="7"
                  :value="shownStartStyle.labelColor"
                  aria-label="Button text hex color"
                  @pointerdown="checkpoint"
                  @change="
                    patchStartButton({
                      labelColor: ($event.target as HTMLInputElement).value,
                    })
                  "
                />
              </div>
              <label class="form-label">Face</label>
              <div class="color-editor__row">
                <input
                  class="color-editor__picker"
                  type="color"
                  :value="shownStartStyle.faceColor"
                  aria-label="Button face color"
                  @pointerdown="checkpoint"
                  @input="
                    patchStartButton({
                      faceColor: ($event.target as HTMLInputElement).value,
                    })
                  "
                />
                <input
                  class="color-editor__hex"
                  type="text"
                  spellcheck="false"
                  maxlength="7"
                  :value="shownStartStyle.faceColor"
                  aria-label="Button face hex color"
                  @pointerdown="checkpoint"
                  @change="
                    patchStartButton({
                      faceColor: ($event.target as HTMLInputElement).value,
                    })
                  "
                />
              </div>
              <label class="form-label">Frame</label>
              <div class="color-editor__row">
                <input
                  class="color-editor__picker"
                  type="color"
                  :value="shownStartStyle.bezelColor"
                  aria-label="Button frame color"
                  @pointerdown="checkpoint"
                  @input="
                    patchStartButton({
                      bezelColor: ($event.target as HTMLInputElement).value,
                    })
                  "
                />
                <input
                  class="color-editor__hex"
                  type="text"
                  spellcheck="false"
                  maxlength="7"
                  :value="shownStartStyle.bezelColor"
                  aria-label="Button frame hex color"
                  @pointerdown="checkpoint"
                  @change="
                    patchStartButton({
                      bezelColor: ($event.target as HTMLInputElement).value,
                    })
                  "
                />
              </div>
              <label class="form-label">Shadow</label>
              <div class="color-editor__row">
                <input
                  class="color-editor__picker"
                  type="color"
                  :value="shownStartStyle.shadowColor"
                  aria-label="Button shadow color"
                  @pointerdown="checkpoint"
                  @input="
                    patchStartButton({
                      shadowColor: ($event.target as HTMLInputElement).value,
                    })
                  "
                />
                <input
                  class="color-editor__hex"
                  type="text"
                  spellcheck="false"
                  maxlength="7"
                  :value="shownStartStyle.shadowColor"
                  aria-label="Button shadow hex color"
                  @pointerdown="checkpoint"
                  @change="
                    patchStartButton({
                      shadowColor: ($event.target as HTMLInputElement).value,
                    })
                  "
                />
              </div>
              <label class="form-label">
                Corners {{ shownStartStyle.radius.toFixed(1) }}
              </label>
              <input
                type="range"
                min="0"
                max="24"
                step="0.5"
                :value="shownStartStyle.radius"
                class="form-range"
                @pointerdown="checkpoint"
                @input="
                  patchStartButton({
                    radius: Number(($event.target as HTMLInputElement).value),
                  })
                "
              />
              <button
                type="button"
                class="btn-clear"
                @click="resetStartButtonLook"
              >
                Reset look
              </button>
            </template>
          </template>

          <template v-else-if="selectedKioskButton">
            <div
              class="upload-card"
              :class="{ 'upload-card--filled': selectedKioskButton.imageSrc }"
              @click="triggerKioskBtnInput()"
            >
              <input
                ref="kioskBtnInputRef"
                type="file"
                accept="image/png,image/jpeg,image/webp,image/svg+xml"
                class="upload-card-input"
                @change="onKioskBtnChange"
              />
              <template v-if="selectedKioskButton.imageSrc">
                <img
                  :src="selectedKioskButton.imageSrc"
                  alt="Custom button"
                  class="upload-card-preview"
                />
                <button
                  type="button"
                  class="upload-card-remove"
                  aria-label="Restore default button"
                  @click.stop="clearKioskButtonImage"
                >
                  ×
                </button>
              </template>
              <template v-else>
                <span class="upload-card-icon">+</span>
                <span class="upload-card-text">Upload button</span>
              </template>
            </div>
            <label class="form-label">
              Size {{ Math.round(selectedKioskButton.scale * 100) }}%
            </label>
            <input
              type="range"
              min="0.5"
              max="1.5"
              step="0.01"
              :value="selectedKioskButton.scale"
              class="form-range"
              @pointerdown="checkpoint"
              @input="updateKioskBtnScale"
            />
            <p v-if="selectedKioskButton.imageSrc" class="inspector__hint">
              Remove the uploaded image to edit the default button's label and
              colors.
            </p>
            <template v-else>
              <label class="form-label">Label</label>
              <input
                class="text-number"
                type="text"
                :value="selectedKioskButton.label"
                @pointerdown="checkpoint"
                @input="
                  patchKioskButton({
                    label: ($event.target as HTMLInputElement).value,
                  })
                "
              />
              <label class="form-label">Font</label>
              <FontFamilyPicker
                :model-value="selectedKioskButton.fontFamily"
                :groups="fontGroups"
                :imported="store.importedFonts"
                @checkpoint="checkpoint"
                @update:model-value="patchKioskButton({ fontFamily: $event })"
                @import="triggerFontImport"
                @remove="removeImportedFont"
              />
              <div class="text-row">
                <label class="text-field">
                  <span class="form-label">Type size</span>
                  <input
                    class="text-number"
                    type="number"
                    min="10"
                    max="64"
                    :value="Math.round(selectedKioskButton.fontSize)"
                    @pointerdown="checkpoint"
                    @change="
                      patchKioskButton({
                        fontSize: Number(
                          ($event.target as HTMLInputElement).value,
                        ),
                      })
                    "
                  />
                </label>
                <label class="text-field">
                  <span class="form-label">Weight</span>
                  <select
                    class="text-select"
                    :value="selectedKioskButton.fontWeight"
                    @pointerdown="checkpoint"
                    @change="
                      patchKioskButton({
                        fontWeight: Number(
                          ($event.target as HTMLSelectElement).value,
                        ),
                      })
                    "
                  >
                    <option
                      v-for="weight in TEXT_WEIGHTS"
                      :key="weight.value"
                      :value="weight.value"
                    >
                      {{ weight.label }}
                    </option>
                  </select>
                </label>
              </div>
              <div class="text-toggles">
                <button
                  type="button"
                  class="text-toggle"
                  :class="{
                    'text-toggle--on': selectedKioskButton.italic,
                  }"
                  title="Italic"
                  aria-label="Italic"
                  @click="
                    checkpoint();
                    patchKioskButton({
                      italic: !selectedKioskButton.italic,
                    });
                  "
                >
                  <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <path
                      d="M10 5h9M5 19h9M15.5 5 8.5 19"
                      stroke="currentColor"
                      stroke-width="2"
                      stroke-linecap="round"
                    />
                  </svg>
                </button>
              </div>
              <label class="form-label">Text color</label>
              <div class="color-editor__row">
                <input
                  class="color-editor__picker"
                  type="color"
                  :value="selectedKioskButton.labelColor"
                  aria-label="Button text color"
                  @pointerdown="checkpoint"
                  @input="
                    patchKioskButton({
                      labelColor: ($event.target as HTMLInputElement).value,
                    })
                  "
                />
                <input
                  class="color-editor__hex"
                  type="text"
                  spellcheck="false"
                  maxlength="7"
                  :value="selectedKioskButton.labelColor"
                  aria-label="Button text hex color"
                  @pointerdown="checkpoint"
                  @change="
                    patchKioskButton({
                      labelColor: ($event.target as HTMLInputElement).value,
                    })
                  "
                />
              </div>
              <label class="form-label">Face</label>
              <div class="color-editor__row">
                <input
                  class="color-editor__picker"
                  type="color"
                  :value="selectedKioskButton.faceColor"
                  aria-label="Button face color"
                  @pointerdown="checkpoint"
                  @input="
                    patchKioskButton({
                      faceColor: ($event.target as HTMLInputElement).value,
                    })
                  "
                />
                <input
                  class="color-editor__hex"
                  type="text"
                  spellcheck="false"
                  maxlength="7"
                  :value="selectedKioskButton.faceColor"
                  aria-label="Button face hex color"
                  @pointerdown="checkpoint"
                  @change="
                    patchKioskButton({
                      faceColor: ($event.target as HTMLInputElement).value,
                    })
                  "
                />
              </div>
              <label class="form-label">Frame</label>
              <div class="color-editor__row">
                <input
                  class="color-editor__picker"
                  type="color"
                  :value="selectedKioskButton.bezelColor"
                  aria-label="Button frame color"
                  @pointerdown="checkpoint"
                  @input="
                    patchKioskButton({
                      bezelColor: ($event.target as HTMLInputElement).value,
                    })
                  "
                />
                <input
                  class="color-editor__hex"
                  type="text"
                  spellcheck="false"
                  maxlength="7"
                  :value="selectedKioskButton.bezelColor"
                  aria-label="Button frame hex color"
                  @pointerdown="checkpoint"
                  @change="
                    patchKioskButton({
                      bezelColor: ($event.target as HTMLInputElement).value,
                    })
                  "
                />
              </div>
              <label class="form-label">Shadow</label>
              <div class="color-editor__row">
                <input
                  class="color-editor__picker"
                  type="color"
                  :value="selectedKioskButton.shadowColor"
                  aria-label="Button shadow color"
                  @pointerdown="checkpoint"
                  @input="
                    patchKioskButton({
                      shadowColor: ($event.target as HTMLInputElement).value,
                    })
                  "
                />
                <input
                  class="color-editor__hex"
                  type="text"
                  spellcheck="false"
                  maxlength="7"
                  :value="selectedKioskButton.shadowColor"
                  aria-label="Button shadow hex color"
                  @pointerdown="checkpoint"
                  @change="
                    patchKioskButton({
                      shadowColor: ($event.target as HTMLInputElement).value,
                    })
                  "
                />
              </div>
              <label class="form-label">
                Corners {{ selectedKioskButton.radius.toFixed(1) }}
              </label>
              <input
                type="range"
                min="0"
                :max="kioskButtonCornerMax"
                step="0.5"
                :value="selectedKioskButton.radius"
                class="form-range"
                @pointerdown="checkpoint"
                @input="
                  patchKioskButton({
                    radius: Number(($event.target as HTMLInputElement).value),
                  })
                "
              />
              <button
                type="button"
                class="btn-clear"
                @click="resetKioskButtonLook"
              >
                Reset look
              </button>
            </template>
            <button
              v-if="selectedKioskButton.imageSrc"
              type="button"
              class="btn-clear"
              @click="resetKioskButtonLook"
            >
              Reset look
            </button>
          </template>

          <template v-else-if="selectedKioskItem()?.kind === 'logo'">
            <p class="inspector__hint">
              Same logo as the Welcome screen. Change it under Welcome → Logo,
              or drag here to reposition.
            </p>
          </template>

          <template v-else-if="selectedLayer === 'carousel'">
            <label class="form-label">Animation</label>
            <select
              class="text-select"
              :value="selectedCarouselAnimation"
              aria-label="Template carousel animation"
              @change="
                patchCarouselAnimation(
                  ($event.target as HTMLSelectElement).value as KioskCarouselAnimation,
                )
              "
            >
              <option
                v-for="option in KIOSK_CAROUSEL_ANIMATIONS"
                :key="option.id"
                :value="option.id"
              >
                {{ option.label }}
              </option>
            </select>
            <div class="carousel-steps">
              <button
                type="button"
                class="carousel-step"
                @click="playCarouselPreview(-1)"
              >
                Back
              </button>
              <button
                type="button"
                class="carousel-step"
                @click="playCarouselPreview(1)"
              >
                Next
              </button>
            </div>
            <p class="inspector__hint">
              {{
                defaultKioskCarouselAnimation(kioskId || "templates") === "fade"
                  ? "Fade is the current setup for this carousel."
                  : "Slide is the current setup for this carousel."
              }}
              Back and Next run the selected animation on the preview.
            </p>
            <p class="inspector__hint">
              Drag a corner to resize — the preview inside grows with the box.
            </p>
          </template>

          <template v-else-if="kioskId === 'polaroid' && selectedLayer === 'shots'">
            <label class="form-label">Dot size {{ dotStyle.size }}%</label>
            <input
              type="range"
              min="40"
              max="300"
              step="5"
              class="form-range"
              aria-label="Shot dot size"
              :value="dotStyle.size"
              @pointerdown="checkpoint"
              @input="
                patchDots({
                  size: Number(($event.target as HTMLInputElement).value),
                })
              "
            />
            <label class="form-label">Spacing {{ dotStyle.gap }}%</label>
            <input
              type="range"
              min="0"
              max="300"
              step="5"
              class="form-range"
              aria-label="Shot dot spacing"
              :value="dotStyle.gap"
              @pointerdown="checkpoint"
              @input="
                patchDots({
                  gap: Number(($event.target as HTMLInputElement).value),
                })
              "
            />
            <label class="form-label">Color</label>
            <div class="color-editor__row">
              <input
                type="color"
                class="color-editor__picker"
                aria-label="Shot dot color"
                :value="dotStyle.color"
                @pointerdown="checkpoint"
                @input="
                  patchDots({
                    color: ($event.target as HTMLInputElement).value,
                  })
                "
              />
              <input
                class="color-editor__hex"
                type="text"
                spellcheck="false"
                maxlength="7"
                :value="dotStyle.color"
                aria-label="Shot dot hex color"
                @pointerdown="checkpoint"
                @change="
                  patchDots({
                    color: ($event.target as HTMLInputElement).value,
                  })
                "
              />
            </div>
            <p class="inspector__hint">
              The number of dots follows the template's Maximum shots. Dragging
              a corner of the box resizes them too.
            </p>
          </template>

          <template v-else-if="selectedKioskItem()?.kind === 'widget'">
            <p class="inspector__hint">
              This is a working part of the screen (carousel, camera, QR frame,
              and so on). Drag a corner to resize — the preview inside grows
              with the box. Extra images and text can be added on top from
              the toolbar.
            </p>
          </template>

          <template v-else-if="selectedText">
            <label class="form-label">Text</label>
            <textarea
              ref="textContentRef"
              class="text-content"
              rows="3"
              :value="selectedText.content"
              @pointerdown="checkpoint"
              @input="
                patchSelectedText({
                  content: ($event.target as HTMLTextAreaElement).value,
                })
              "
            />
            <p v-if="selectedLayer === 'countdown'" class="inspector__hint">
              <code>{n}</code> becomes the seconds left.
            </p>
            <label class="form-label">Font</label>
            <FontFamilyPicker
              :model-value="selectedText.fontFamily"
              :groups="fontGroups"
              :imported="store.importedFonts"
              @checkpoint="checkpoint"
              @update:model-value="patchSelectedText({ fontFamily: $event })"
              @import="triggerFontImport"
              @remove="removeImportedFont"
            />
            <div class="text-row">
              <label class="text-field">
                <span class="form-label">Size</span>
                <input
                  class="text-number"
                  type="number"
                  min="8"
                  max="400"
                  :value="Math.round(selectedText.fontSize)"
                  @pointerdown="checkpoint"
                  @change="
                    patchSelectedText({
                      fontSize: Number(($event.target as HTMLInputElement).value),
                    })
                  "
                />
              </label>
              <label class="text-field">
                <span class="form-label">Weight</span>
                <select
                  class="text-select"
                  :value="selectedText.fontWeight"
                  @pointerdown="checkpoint"
                  @change="
                    patchSelectedText({
                      fontWeight: Number(($event.target as HTMLSelectElement).value),
                    })
                  "
                >
                  <option
                    v-for="weight in TEXT_WEIGHTS"
                    :key="weight.value"
                    :value="weight.value"
                  >
                    {{ weight.label }}
                  </option>
                </select>
              </label>
            </div>
            <div class="text-toggles">
              <button
                type="button"
                class="text-toggle"
                :class="{ 'text-toggle--on': selectedText.italic }"
                title="Italic"
                aria-label="Italic"
                @click="
                  checkpoint();
                  patchSelectedText({ italic: !selectedText.italic });
                "
              >
                <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path
                    d="M10 5h9M5 19h9M15.5 5 8.5 19"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                  />
                </svg>
              </button>
              <button
                type="button"
                class="text-toggle"
                :class="{ 'text-toggle--on': selectedText.underline }"
                title="Underline"
                aria-label="Underline"
                @click="
                  checkpoint();
                  patchSelectedText({ underline: !selectedText.underline });
                "
              >
                <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path
                    d="M7 5v8.5a5 5 0 0 0 10 0V5M5 20h14"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                  />
                </svg>
              </button>
              <span class="text-toggles__split" />
              <button
                type="button"
                class="text-toggle"
                :class="{ 'text-toggle--on': selectedText.align === 'left' }"
                title="Align left"
                aria-label="Align left"
                @click="
                  checkpoint();
                  patchSelectedText({ align: 'left' });
                "
              >
                <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path
                    d="M4 7h16M4 12h10M4 17h14"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                  />
                </svg>
              </button>
              <button
                type="button"
                class="text-toggle"
                :class="{ 'text-toggle--on': selectedText.align === 'center' }"
                title="Align center"
                aria-label="Align center"
                @click="
                  checkpoint();
                  patchSelectedText({ align: 'center' });
                "
              >
                <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path
                    d="M4 7h16M7 12h10M5 17h14"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                  />
                </svg>
              </button>
              <button
                type="button"
                class="text-toggle"
                :class="{ 'text-toggle--on': selectedText.align === 'right' }"
                title="Align right"
                aria-label="Align right"
                @click="
                  checkpoint();
                  patchSelectedText({ align: 'right' });
                "
              >
                <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path
                    d="M4 7h16M10 12h10M6 17h14"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                  />
                </svg>
              </button>
            </div>
            <div class="text-toggles">
              <button
                type="button"
                class="text-toggle"
                :class="{ 'text-toggle--on': selectedText.valign === 'top' }"
                title="Align top"
                aria-label="Align top"
                @click="
                  checkpoint();
                  patchSelectedText({ valign: 'top' });
                "
              >
                <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path
                    d="M5 5h14M8 10h8M8 15h8"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                  />
                </svg>
              </button>
              <button
                type="button"
                class="text-toggle"
                :class="{ 'text-toggle--on': selectedText.valign === 'middle' }"
                title="Align middle"
                aria-label="Align middle"
                @click="
                  checkpoint();
                  patchSelectedText({ valign: 'middle' });
                "
              >
                <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path
                    d="M8 6h8M5 12h14M8 18h8"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                  />
                </svg>
              </button>
              <button
                type="button"
                class="text-toggle"
                :class="{ 'text-toggle--on': selectedText.valign === 'bottom' }"
                title="Align bottom"
                aria-label="Align bottom"
                @click="
                  checkpoint();
                  patchSelectedText({ valign: 'bottom' });
                "
              >
                <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path
                    d="M8 9h8M8 14h8M5 19h14"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                  />
                </svg>
              </button>
            </div>
            <label class="form-label">Color</label>
            <div class="color-editor__row">
              <input
                class="color-editor__picker"
                type="color"
                :value="selectedText.color"
                aria-label="Text color"
                @pointerdown="checkpoint"
                @input="
                  patchSelectedText({
                    color: ($event.target as HTMLInputElement).value,
                  })
                "
              />
              <input
                class="color-editor__hex"
                type="text"
                spellcheck="false"
                maxlength="7"
                :value="selectedText.color"
                aria-label="Text hex color"
                @pointerdown="checkpoint"
                @change="
                  patchSelectedText({
                    color: ($event.target as HTMLInputElement).value,
                  })
                "
              />
            </div>
            <label class="form-label">
              Letter spacing {{ selectedText.letterSpacing }}
            </label>
            <input
              type="range"
              min="-8"
              max="40"
              step="0.5"
              :value="selectedText.letterSpacing"
              class="form-range"
              @pointerdown="checkpoint"
              @input="
                patchSelectedText({
                  letterSpacing: Number(($event.target as HTMLInputElement).value),
                })
              "
            />
            <label class="form-label">
              Line height {{ selectedText.lineHeight.toFixed(2) }}
            </label>
            <input
              type="range"
              min="0.8"
              max="2.4"
              step="0.05"
              :value="selectedText.lineHeight"
              class="form-range"
              @pointerdown="checkpoint"
              @input="
                patchSelectedText({
                  lineHeight: Number(($event.target as HTMLInputElement).value),
                })
              "
            />
            <label class="form-label">
              Opacity {{ Math.round(selectedText.opacity * 100) }}%
            </label>
            <input
              type="range"
              min="0"
              max="1"
              step="0.01"
              :value="selectedText.opacity"
              class="form-range"
              @pointerdown="checkpoint"
              @input="
                patchSelectedText({
                  opacity: Number(($event.target as HTMLInputElement).value),
                })
              "
            />
            <button
              v-if="selectedAsset"
              type="button"
              class="btn-clear"
              @click="deleteSelectedAsset"
            >
              Delete
            </button>
          </template>

          <template v-else-if="selectedAsset">
            <div class="upload-card upload-card--filled">
              <video
                v-if="selectedAsset.kind === 'video'"
                :src="selectedAsset.src"
                class="upload-card-preview"
                muted
                loop
                playsinline
                autoplay
              />
              <img
                v-else
                :src="selectedAsset.src"
                :alt="selectedAsset.name"
                class="upload-card-preview"
              />
            </div>
            <button type="button" class="btn-clear" @click="deleteSelectedAsset">
              Delete
            </button>
          </template>
        </aside>
      </div>
    </div>
  </div>
</template>

<style scoped>
.screen-editor {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.screen-picker {
  flex: 1;
  overflow-y: auto;
  padding: 1.25rem;
}

.screen-picker__intro {
  font-family: var(--font-body);
  font-size: 0.95rem;
  color: var(--color-brown);
  margin: 0 0 1.25rem;
}

.screen-group {
  margin: 0 0 1.75rem;
}

.screen-group__head {
  margin: 0 0 0.85rem;
}

.screen-group__name {
  margin: 0;
  font-family: var(--font-display);
  font-size: 1.25rem;
  color: var(--color-brown-dark);
}

.screen-group__hint {
  margin: 0.2rem 0 0;
  font-family: var(--font-body);
  font-size: 0.88rem;
  color: var(--color-brown);
}

.screen-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 1rem;
}

.screen-card {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 0.65rem;
  padding: 0.75rem;
  text-align: left;
  background: var(--color-cream);
  border: 2px solid var(--color-brown-light);
  border-radius: 12px;
  cursor: pointer;
  transition:
    border-color 0.15s ease,
    background 0.15s ease;
}

.screen-card:hover,
.screen-card:focus-visible {
  border-color: var(--color-brown-dark);
  background: var(--color-cream-dark);
  outline: none;
}

.screen-card__thumb {
  position: relative;
  width: 100%;
  aspect-ratio: var(--editor-aspect, 16 / 9);
  overflow: hidden;
  border-radius: 8px;
  background: #2a1c14;
  border: 1px solid var(--color-brown-light);
  pointer-events: none;
}

.preview-stage {
  position: absolute;
  top: 0;
  left: 0;
  transform-origin: top left;
}

.screen-card__type {
  align-self: flex-start;
  padding: 0.12rem 0.5rem;
  border-radius: 999px;
  background: rgba(110, 74, 40, 0.12);
  color: var(--color-brown-dark);
  font-family: var(--font-display);
  font-size: 0.72rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.screen-card__name {
  font-family: var(--font-display);
  font-size: 1.15rem;
  font-weight: 700;
  color: var(--color-brown-dark);
}

.screen-card__desc {
  font-family: var(--font-body);
  font-size: 0.85rem;
  color: var(--color-brown);
  line-height: 1.4;
}

.screen-workspace {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.screen-toolbar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 1rem;
  padding: 0.75rem 1.25rem;
  border-bottom: 1px solid var(--color-brown-light);
}

.screen-back {
  font-family: var(--font-display);
  font-size: 0.9rem;
  font-weight: 600;
  color: var(--color-brown);
  background: transparent;
  border: 1px solid var(--color-brown-light);
  border-radius: 8px;
  padding: 0.4rem 0.75rem;
  cursor: pointer;
}

.screen-back:hover {
  color: var(--color-brown-dark);
  border-color: var(--color-brown);
}

.screen-toolbar__title {
  font-family: var(--font-display);
  font-size: 1.15rem;
  font-weight: 700;
  color: var(--color-brown-dark);
  margin: 0;
  flex: 1;
  display: flex;
  align-items: center;
  gap: 0.6rem;
}

.screen-orient-badge {
  font-size: 0.72rem;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  padding: 0.2rem 0.45rem;
  border-radius: 999px;
  background: var(--color-brown-dark);
  color: var(--color-cream, #f4ead5);
}

.screen-history,
.screen-add {
  display: flex;
  align-items: center;
  gap: 0.35rem;
}

.screen-icon-btn {
  width: 36px;
  height: 36px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--color-brown);
  background: transparent;
  border: 1px solid var(--color-brown-light);
  border-radius: 8px;
  cursor: pointer;
}

.screen-icon-btn svg {
  width: 18px;
  height: 18px;
}

.screen-icon-btn:hover:not(:disabled) {
  color: var(--color-brown-dark);
  border-color: var(--color-brown);
}

.screen-icon-btn:disabled {
  opacity: 0.35;
  cursor: default;
}

.screen-icon-btn--on {
  color: var(--color-brown-dark);
  border-color: var(--color-brown);
  background: rgba(61, 43, 31, 0.06);
}

.screen-shortcuts {
  position: relative;
}

.screen-shortcuts__panel {
  position: absolute;
  top: calc(100% + 8px);
  right: 0;
  z-index: 30;
  width: 300px;
  padding: 0.85rem 1rem 1rem;
  background: var(--color-cream);
  border: 2px solid var(--color-brown-light);
  border-radius: 10px;
  box-shadow: 0 10px 28px rgba(48, 18, 7, 0.2);
}

.screen-shortcuts__title {
  font-family: var(--font-display);
  font-size: 1rem;
  font-weight: 700;
  color: var(--color-brown-dark);
  margin: 0 0 0.65rem;
}

.screen-shortcuts__note {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  margin: 0 0 0.9rem;
  font-family: var(--font-body);
  font-size: 0.8rem;
  line-height: 1.4;
  color: var(--color-brown-dark);
}

.screen-shortcuts__lock {
  flex-shrink: 0;
  width: 1.15rem;
  height: 1.15rem;
  margin-top: 0.05rem;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--color-brown);
}

.screen-shortcuts__lock svg {
  width: 14px;
  height: 14px;
}

.screen-shortcuts__subtitle {
  font-family: var(--font-display);
  font-size: 0.85rem;
  font-weight: 700;
  color: var(--color-brown-dark);
  margin: 0 0 0.55rem;
}

.screen-shortcuts__list {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
  margin: 0;
}

.screen-shortcuts__list > div {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
}

.screen-shortcuts__list dt {
  font-family: var(--font-body);
  font-size: 0.85rem;
  color: var(--color-brown-dark);
}

.screen-shortcuts__list dd {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  margin: 0;
  font-family: var(--font-body);
  font-size: 0.75rem;
  color: var(--color-brown);
}

.screen-shortcuts__list kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 1.4rem;
  padding: 0.12rem 0.35rem;
  font-family: inherit;
  font-size: 0.7rem;
  font-weight: 700;
  color: var(--color-brown-dark);
  background: var(--color-cream-dark);
  border: 1px solid var(--color-brown-light);
  border-bottom-width: 2px;
  border-radius: 4px;
}

.screen-reset {
  font-family: var(--font-display);
  font-size: 0.85rem;
  font-weight: 600;
  color: var(--color-brown);
  background: transparent;
  border: 1px solid var(--color-brown-light);
  border-radius: 8px;
  padding: 0.4rem 0.75rem;
  cursor: pointer;
}

.screen-reset:hover {
  color: var(--color-brown-dark);
  border-color: var(--color-brown);
}

.screen-guides {
  font-family: var(--font-display);
  font-size: 0.85rem;
  font-weight: 600;
  color: var(--color-brown);
  background: transparent;
  border: 1px solid var(--color-brown-light);
  border-radius: 8px;
  padding: 0.4rem 0.75rem;
  cursor: pointer;
}

.screen-guides:hover {
  color: var(--color-brown-dark);
  border-color: var(--color-brown);
}

.screen-guides--on {
  color: #9a2d86;
  border-color: #e14ec8;
  background: rgba(225, 78, 200, 0.08);
}

.screen-save {
  font-family: var(--font-display);
  font-size: 0.85rem;
  font-weight: 700;
  color: var(--color-cream);
  background: var(--color-brown-dark);
  border: 1px solid var(--color-brown-dark);
  border-radius: 8px;
  padding: 0.4rem 1rem;
  cursor: pointer;
}

.screen-save:hover:not(:disabled) {
  background: var(--color-brown);
}

.screen-save:disabled {
  opacity: 0.45;
  cursor: default;
}

.screen-workspace__body {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 220px minmax(0, 1fr) 300px;
}

/* Portrait: the tall canvas takes the top; layers and inspector share
   the bottom so neither squeezes the preview sideways. */
html[data-orientation="portrait"] .screen-workspace__body {
  grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
  grid-template-rows: minmax(0, 1fr) minmax(0, 40%);
  grid-template-areas:
    "preview preview"
    "layers inspector";
}

html[data-orientation="portrait"] .preview-frame {
  grid-area: preview;
}

html[data-orientation="portrait"] .layers-panel {
  grid-area: layers;
  border-top: 2px solid var(--color-brown-light);
}

html[data-orientation="portrait"] .inspector {
  grid-area: inspector;
  border-left: 2px solid var(--color-brown-light);
  border-top: 2px solid var(--color-brown-light);
}

html[data-orientation="portrait"] .layer-box__head {
  flex-wrap: wrap;
}

html[data-orientation="portrait"] .screen-toolbar {
  flex-wrap: wrap;
  gap: 0.5rem 0.75rem;
  padding: 0.6rem 1rem;
}

html[data-orientation="portrait"] .screen-toolbar__title {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 1.05rem;
  white-space: nowrap;
}

html[data-orientation="portrait"] .screen-back {
  white-space: nowrap;
}

html[data-orientation="portrait"] .screen-save {
  margin-left: auto;
}

html[data-orientation="portrait"] .screen-grid {
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: 0.75rem;
}

html[data-orientation="portrait"] .screen-card {
  padding: 0.5rem;
  gap: 0.4rem;
}

html[data-orientation="portrait"] .screen-card__name {
  font-size: 1rem;
}

html[data-orientation="portrait"] .screen-card__desc {
  font-size: 0.78rem;
}

.preview-frame {
  min-width: 0;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #2a1c14;
  overflow: hidden;
}

.preview-sizer {
  position: relative;
  flex-shrink: 0;
  overflow: hidden;
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.45);
}

.inspector {
  min-height: 0;
  overflow-y: auto;
  padding: 1rem;
  background: var(--color-cream-dark);
  border-left: 2px solid var(--color-brown-light);
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
}

.inspector__title {
  font-family: var(--font-display);
  font-size: 1.15rem;
  font-weight: 700;
  color: var(--color-brown-dark);
  margin: 0;
}

.layers-panel {
  min-height: 0;
  overflow-y: auto;
  padding: 1rem 0.85rem;
  background: var(--color-cream-dark);
  border-right: 2px solid var(--color-brown-light);
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
}

.layer-box__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  font-family: var(--font-display);
  font-size: 0.85rem;
  font-weight: 700;
  color: var(--color-brown-dark);
}

.layer-box__actions {
  display: flex;
  gap: 0.3rem;
}

.layer-btn {
  padding: 0.2rem 0.45rem;
  font-family: var(--font-display);
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--color-brown);
  background: var(--color-cream);
  border: 1px solid var(--color-brown-light);
  border-radius: 6px;
  cursor: pointer;
}

.layer-btn:hover:not(:disabled) {
  color: var(--color-brown-dark);
  border-color: var(--color-brown);
}

.layer-btn:disabled {
  opacity: 0.35;
  cursor: default;
}

.layer-list {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}

.layer-row {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 0.4rem;
  text-align: left;
  padding: 0.4rem 0.45rem;
  font-family: var(--font-body);
  font-size: 0.85rem;
  color: var(--color-brown-dark);
  background: var(--color-cream);
  border: 1px solid transparent;
  border-radius: 6px;
  cursor: grab;
}

.layer-row:hover {
  border-color: var(--color-brown-light);
}

.layer-row--on {
  border-color: var(--color-brown-dark);
  background: #fff;
}

.layer-row--dragging {
  opacity: 0.45;
}

.layer-row--over {
  border-color: #e14ec8;
  box-shadow: 0 0 0 1px #e14ec8;
}

.layer-row--fixed {
  cursor: default;
  opacity: 0.75;
}

.layer-row__grip {
  flex-shrink: 0;
  width: 0.85rem;
  font-size: 0.65rem;
  letter-spacing: -0.08em;
  line-height: 1;
  color: var(--color-brown-light);
}

.layer-row__lock {
  flex-shrink: 0;
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 0.9rem;
  height: 0.9rem;
  color: var(--color-brown);
}

.layer-row__lock svg {
  width: 12px;
  height: 12px;
}

.layer-row__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.inspector__hint {
  font-family: var(--font-body);
  font-size: 0.8rem;
  color: var(--color-brown);
  margin: 0;
}

.inspector__error {
  font-family: var(--font-body);
  font-size: 0.8rem;
  color: #b23b3b;
  margin: 0;
}

.bg-tabs {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  padding: 3px;
  background: var(--color-cream);
  border: 2px solid var(--color-brown-light);
  border-radius: 10px;
}

.bg-tabs__tab {
  padding: 0.4rem 0.35rem;
  border: none;
  border-radius: 7px;
  background: transparent;
  font-family: var(--font-display);
  font-size: 0.85rem;
  font-weight: 600;
  color: var(--color-brown);
  cursor: pointer;
}

.bg-tabs__tab:hover:not(.bg-tabs__tab--on) {
  color: var(--color-brown-dark);
}

.bg-tabs__tab--on {
  background: var(--color-brown-dark);
  color: var(--color-cream);
}

.color-editor {
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
}

.color-editor__row {
  display: flex;
  align-items: center;
  gap: 0.6rem;
}

.color-editor__picker {
  width: 48px;
  height: 40px;
  padding: 0;
  border: 2px solid var(--color-brown-light);
  border-radius: 8px;
  background: transparent;
  cursor: pointer;
}

.color-editor__hex {
  flex: 1;
  min-width: 0;
  padding: 0.45rem 0.6rem;
  font-family: var(--font-body);
  font-size: 0.95rem;
  color: var(--color-brown-dark);
  background: var(--color-cream);
  border: 2px solid var(--color-brown-light);
  border-radius: 8px;
}

.color-editor__hex:focus {
  outline: none;
  border-color: var(--color-brown-dark);
}

.color-editor__swatches {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}

.color-swatch {
  width: 28px;
  height: 28px;
  padding: 0;
  border: 2px solid rgba(61, 43, 31, 0.25);
  border-radius: 6px;
  cursor: pointer;
}

.color-swatch--active {
  border-color: var(--color-brown-dark);
  box-shadow: 0 0 0 2px #c4a35a;
}

.form-label {
  font-family: var(--font-display);
  font-size: 0.95rem;
  font-weight: 600;
  color: var(--color-brown-dark);
}

.form-hint {
  font-family: var(--font-body);
  font-size: 0.8rem;
  color: var(--color-brown);
  margin: 0;
}

.form-error {
  font-family: var(--font-body);
  font-size: 0.85rem;
  color: #b23b3b;
  margin: 0;
}

.form-range {
  width: 100%;
  accent-color: var(--color-brown-dark);
}

.text-content,
.text-select,
.text-number {
  width: 100%;
  padding: 0.45rem 0.6rem;
  font-family: var(--font-body);
  font-size: 0.95rem;
  color: var(--color-brown-dark);
  background: var(--color-cream);
  border: 2px solid var(--color-brown-light);
  border-radius: 8px;
}

.text-content {
  min-height: 4.5rem;
  resize: vertical;
  line-height: 1.35;
  user-select: text;
  -webkit-user-select: text;
}

.text-number,
.text-select,
.color-editor__hex {
  user-select: text;
  -webkit-user-select: text;
}

.text-content:focus,
.text-select:focus,
.text-number:focus {
  outline: none;
  border-color: var(--color-brown-dark);
}

.text-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.5rem;
}

.text-field {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  min-width: 0;
}

.text-toggles {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
}

.text-toggles__split {
  width: 1px;
  margin: 0 0.15rem;
  background: var(--color-brown-light);
  align-self: stretch;
}

.text-toggle {
  width: 32px;
  height: 32px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--color-brown);
  background: var(--color-cream);
  border: 1px solid var(--color-brown-light);
  border-radius: 6px;
  cursor: pointer;
}

.text-toggle svg {
  width: 16px;
  height: 16px;
}

.text-toggle:hover {
  border-color: var(--color-brown);
  color: var(--color-brown-dark);
}

.text-toggle--on {
  color: var(--color-cream);
  background: var(--color-brown-dark);
  border-color: var(--color-brown-dark);
}

.upload-card {
  position: relative;
  min-height: 88px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.3rem;
  padding: 0.85rem;
  background: var(--color-cream);
  border: 2px dashed var(--color-brown-light);
  border-radius: 10px;
  color: var(--color-brown-light);
  cursor: pointer;
}

.upload-card:hover {
  border-color: var(--color-brown);
  color: var(--color-brown);
}

.upload-card--filled {
  border-style: solid;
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
  max-height: 120px;
  object-fit: contain;
  display: block;
  border-radius: 6px;
}

.upload-card-icon {
  font-size: 1.75rem;
  font-weight: 300;
  line-height: 1;
}

.upload-card-text {
  font-family: var(--font-display);
  font-size: 0.95rem;
  font-weight: 600;
}

.upload-card-hint {
  font-family: var(--font-body);
  font-size: 0.75rem;
  opacity: 0.8;
}

.upload-card-remove {
  position: absolute;
  top: 0.4rem;
  right: 0.4rem;
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: var(--color-brown-dark);
  color: var(--color-cream);
  font-size: 1.1rem;
  line-height: 1;
  cursor: pointer;
}

.carousel-steps {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.45rem;
  margin-top: 0.65rem;
}

.carousel-step {
  padding: 0.45rem 0.6rem;
  border: 2px solid var(--color-brown-dark);
  border-radius: 8px;
  background: var(--color-cream);
  color: var(--color-brown-dark);
  font-family: var(--font-display);
  font-size: 0.9rem;
  font-weight: 700;
  cursor: pointer;
}

.carousel-step:hover {
  background: var(--color-cream-dark, #efe2c8);
}

.btn-clear {
  font-family: var(--font-body);
  font-size: 0.85rem;
  color: var(--color-brown);
  background: transparent;
  border: 1px solid var(--color-brown-light);
  border-radius: 8px;
  padding: 0.45rem 0.7rem;
  cursor: pointer;
  align-self: flex-start;
}

.btn-clear:hover {
  border-color: var(--color-brown);
  color: var(--color-brown-dark);
}
</style>
