<script setup lang="ts">
/**
 * Screen-Editor canvas for template / payment / camera / polaroid / printing / QR.
 * Same drag-resize chrome as WelcomeStage; widgets are live-ish previews.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { usePhotoboothStore } from "@/stores/photobooth";
import type { CameraFilter, Template } from "@/stores/photobooth";
import TemplatePreview from "@/components/TemplatePreview.vue";
import TemplateLivePreview from "@/components/TemplateLivePreview.vue";
import { cropBarPercentForTemplate } from "@/utils/viewfinderCrop";
import {
  allKioskItemBoxes,
  defaultKioskCarouselAnimation,
  defaultKioskLayout,
  getKioskItemBox,
  isKioskActionButton,
  isKioskCarouselScreen,
  isKioskFixedId,
  isDarkHex,
  isPolaroidKioskScreen,
  kioskBoxStyle,
  kioskCarouselAnimation,
  kioskButtonCssVars,
  kioskDotVars,
  kioskItemDef,
  kioskScreenDef,
  kioskTextCss,
  type KioskScreenId,
} from "@/utils/kioskLayout";
import {
  assetItemId,
  assetKey,
  isAssetId,
  parseTextStyle,
  resizeBox,
  snapBoxToGuides,
  type SnapLine,
  type WelcomeAsset,
  type WelcomeBox,
} from "@/utils/welcomeLayout";
import VintageScreenChrome from "@/components/VintageScreenChrome.vue";

type Handle = "nw" | "ne" | "sw" | "se";

const props = withDefaults(
  defineProps<{
    screenId: KioskScreenId;
    interactive?: boolean;
    selected?: string | null;
    canvas?: boolean;
    showGuides?: boolean;
    /** Bumped by Screen Editor to preview the carousel animation. */
    carouselPlay?: number;
    /** 1 steps forward, -1 steps back. */
    carouselDir?: 1 | -1;
  }>(),
  {
    interactive: false,
    selected: null,
    canvas: false,
    showGuides: false,
    carouselPlay: 0,
    carouselDir: 1,
  },
);

const emit = defineEmits<{
  select: [layer: string];
  "drop-files": [payload: { files: File[]; layer: string }];
  "history-checkpoint": [];
}>();

const store = usePhotoboothStore();
const stageRef = ref<HTMLElement | null>(null);
const bgVideoRef = ref<HTMLVideoElement | null>(null);

const layout = computed(
  () => store.kioskLayoutOf(props.screenId) || defaultKioskLayout(props.screenId),
);
const def = computed(() => kioskScreenDef(props.screenId));
const logoSrc = computed(
  () => store.customLogoUrl || `${import.meta.env.BASE_URL}Logo.svg`,
);
const DUMMY_PREVIEW_TEMPLATES: Template[] = [
  { id: "preview-dummy-1", name: "Template 1", photoCount: 3, layout: "vertical" },
  { id: "preview-dummy-2", name: "Template 2", photoCount: 4, layout: "vertical" },
  { id: "preview-dummy-3", name: "Template 3", photoCount: 2, layout: "horizontal" },
  { id: "preview-dummy-4", name: "Template 4", photoCount: 4, layout: "vertical" },
  { id: "preview-dummy-5", name: "Template 5", photoCount: 3, layout: "horizontal" },
];

const carouselPool = computed(() => {
  const polaroidScreen =
    props.screenId === "polaroidTemplates" || props.screenId === "polaroid";
  const newspaperScreen = props.screenId === "newspaperTemplates";
  const list = polaroidScreen
    ? store.activeTemplates.filter((template) =>
        (template.boothModes ?? []).includes("polaroid"),
      )
    : newspaperScreen
      ? store.activeTemplates.filter((template) =>
          (template.boothModes ?? []).includes("newspaper"),
        )
      : store.activeTemplates;
  if (list.length >= 5) return list;
  const padded = [...list];
  for (const dummy of DUMMY_PREVIEW_TEMPLATES) {
    if (padded.length >= 5) break;
    padded.push(dummy);
  }
  return padded;
});
const newspaperTemplatesRaw = computed(() =>
  store.activeTemplates.filter((template) =>
    (template.boothModes ?? []).includes("newspaper"),
  ),
);
const newspaperHasMany = computed(() => newspaperTemplatesRaw.value.length > 1);
const newspaperHeroTemplate = computed(() => carouselPool.value[0] ?? null);
const PREVIEW_START_INDEX = 1;
const carouselIndex = ref(PREVIEW_START_INDEX);
const carouselOpacity = ref(1);
const carouselMoving = ref(false);
const carouselEase = ref(false);
const carouselClip = ref<HTMLElement | null>(null);
const carouselClipW = ref(0);
let carouselTimer = 0;
let carouselClipObserver: ResizeObserver | null = null;

const currentPreviewIndex = computed(() => {
  const n = carouselPool.value.length;
  if (!n) return 0;
  return ((carouselIndex.value % n) + n) % n;
});

const templates = computed(() => carouselPool.value);

function resetCarouselPreview() {
  const n = carouselPool.value.length;
  const start = n > 1 ? Math.min(PREVIEW_START_INDEX, n - 1) : 0;
  carouselIndex.value = start;
  carouselEase.value = false;
  carouselMoving.value = false;
  carouselOpacity.value = 1;
}

function coverOffset(index: number) {
  const n = carouselPool.value.length;
  if (!n) return 0;
  let delta = index - currentPreviewIndex.value;
  if (delta > n / 2) delta -= n;
  if (delta < -n / 2) delta += n;
  return delta;
}

function coverCardStyle(index: number) {
  const delta = coverOffset(index);
  const distance = Math.abs(delta);
  const width = carouselClipW.value || 0;
  const shift = delta * width * 0.36;
  const scale = distance === 0 ? 1 : distance === 1 ? 0.78 : 0.7;
  const opacity =
    carouselAnimation.value === "fade"
      ? distance <= 1
        ? carouselOpacity.value
        : 0
      : distance === 0
        ? 1
        : distance === 1
          ? 0.72
          : 0;
  return {
    transform: `translate(-50%, -50%) translateX(${shift}px) scale(${scale})`,
    opacity,
    zIndex: 20 - distance,
  };
}

watch(
  () => carouselPool.value.map((template) => template.id).join("|"),
  () => resetCarouselPreview(),
);

function carouselClipEl(): HTMLElement | null {
  const raw = carouselClip.value as unknown;
  const el = Array.isArray(raw) ? raw.find((node) => node instanceof HTMLElement) : raw;
  return el instanceof HTMLElement ? el : null;
}

function measureCarouselClip() {
  carouselClipW.value = carouselClipEl()?.clientWidth ?? 0;
}

watch(carouselClip, () => {
  carouselClipObserver?.disconnect();
  carouselClipObserver = null;
  const el = carouselClipEl();
  if (!el) {
    carouselClipW.value = 0;
    return;
  }
  measureCarouselClip();
  if (typeof ResizeObserver === "undefined") return;
  carouselClipObserver = new ResizeObserver(() => measureCarouselClip());
  carouselClipObserver.observe(el);
});

const carouselAnimation = computed(() =>
  kioskCarouselAnimation(
    props.screenId,
    layout.value,
    defaultKioskCarouselAnimation(props.screenId),
  ),
);

function clearCarouselTimer() {
  if (!carouselTimer) return;
  window.clearTimeout(carouselTimer);
  carouselTimer = 0;
}

function advanceCarouselPreview(dir: 1 | -1) {
  const n = carouselPool.value.length;
  if (n < 2) return;
  carouselIndex.value = (currentPreviewIndex.value + dir + n) % n;
}

function playCarouselPreview(dir: 1 | -1 = props.carouselDir === -1 ? -1 : 1) {
  if (!isKioskCarouselScreen(props.screenId) || carouselPool.value.length < 2) {
    return;
  }
  if (carouselMoving.value) return;
  clearCarouselTimer();
  measureCarouselClip();
  const mode = carouselAnimation.value;
  if (mode === "none") {
    carouselEase.value = false;
    carouselOpacity.value = 1;
    advanceCarouselPreview(dir);
    return;
  }
  carouselMoving.value = true;
  if (mode === "fade") {
    carouselEase.value = false;
    carouselOpacity.value = 0;
    carouselTimer = window.setTimeout(() => {
      advanceCarouselPreview(dir);
      carouselOpacity.value = 1;
      carouselTimer = window.setTimeout(() => {
        carouselMoving.value = false;
        carouselTimer = 0;
      }, 280);
    }, 280);
    return;
  }
  carouselOpacity.value = 1;
  carouselEase.value = true;
  void nextTick(() => {
    requestAnimationFrame(() => {
      advanceCarouselPreview(dir);
      carouselTimer = window.setTimeout(() => {
        carouselEase.value = false;
        carouselMoving.value = false;
        carouselTimer = 0;
      }, 420);
    });
  });
}

watch(
  () => props.carouselPlay,
  (play, prev) => {
    if (!play || play === prev) return;
    playCarouselPreview();
  },
);
const shootTemplate = computed(() => {
  if (
    props.screenId === "polaroidChoose" ||
    props.screenId === "polaroid" ||
    props.screenId === "polaroidPrinting"
  ) {
    const polaroids = store.activeTemplates.filter((template) =>
      (template.boothModes ?? []).includes("polaroid"),
    );
    const selected = store.selectedTemplate;
    if (
      selected &&
      (selected.boothModes ?? []).includes("polaroid")
    ) {
      return selected;
    }
    return polaroids[0] || selected || store.activeTemplates[0] || null;
  }
  return store.selectedTemplate || store.activeTemplates[0] || null;
});
const polaroidShotDots = computed(() => {
  const t = shootTemplate.value;
  const max = t?.maxShots ?? t?.photoCount ?? 4;
  return Math.max(1, Math.floor(max) || 4);
});
const cropBarW = computed(() =>
  cropBarPercentForTemplate(shootTemplate.value),
);

function filterToneClass(f: CameraFilter): string {
  const name = (f.name || "").toLowerCase();
  const type = f.effectType;
  if (type === "bw" || name.includes("b & w") || name.includes("b&w")) {
    return "tone-bw";
  }
  if (type === "fujifilm" || name.includes("fujifilm")) return "tone-fujifilm";
  if (type === "original" || name === "original") return "tone-original";
  return "tone-sepia";
}

const fill = computed(() => layout.value.backgroundFill);
const colorBg = computed(() => layout.value.backgroundColor);
const mediaUrl = computed(() => {
  if (fill.value === "color" || fill.value === "theme") return null;
  if (store.kioskHasCustomBackground(props.screenId)) {
    return store.kioskBackgroundUrl(props.screenId);
  }
  if (props.screenId === "payment" || props.screenId === "polaroidPayment") {
    return store.hasLoadedPaymentBackground ||
      store.kioskHasCustomBackground(props.screenId)
      ? store.kioskBackgroundUrl(props.screenId)
      : null;
  }
  return store.hasLoadedTitleBackground
    ? store.kioskThemeBackgroundUrl(props.screenId)
    : null;
});
const mediaType = computed(() => store.kioskBackgroundType(props.screenId));
const polaroid = computed(() => isPolaroidKioskScreen(props.screenId));
const showBoothChrome = computed(
  () =>
    !polaroid.value &&
    (fill.value === "theme" || (fill.value !== "color" && !mediaUrl.value)),
);
const stageColor = computed(() => {
  if (fill.value === "color") return colorBg.value;
  return polaroid.value ? "#000000" : "var(--color-cream, #f4ead5)";
});
const whiteLogo = computed(
  () =>
    polaroid.value &&
    !store.customLogoUrl &&
    (fill.value !== "color" || isDarkHex(colorBg.value)),
);

onMounted(() => {
  if (props.interactive) store.ensureKioskLayout(props.screenId);
  playBgVideo();
});

function playBgVideo() {
  bgVideoRef.value?.play().catch(() => {});
}

watch(mediaUrl, () => nextTick(playBgVideo));

function boxStyle(id: string) {
  const box = getKioskItemBox(layout.value, id);
  if (!box) return undefined;
  return kioskBoxStyle(box, layout.value.order, id);
}

function pick(layer: string, event?: Event) {
  if (!props.interactive) return;
  event?.stopPropagation();
  emit("select", layer);
}

type Drag = {
  id: string;
  mode: "move" | Handle;
  startPtr: { x: number; y: number };
  startBox: WelcomeBox;
};
let drag: Drag | null = null;
const dragging = ref(false);
const activeGuides = ref<SnapLine[]>([]);

function toFrac(clientX: number, clientY: number) {
  const r = stageRef.value?.getBoundingClientRect();
  if (!r || r.width < 1 || r.height < 1) return { x: 0, y: 0 };
  return {
    x: (clientX - r.left) / r.width,
    y: (clientY - r.top) / r.height,
  };
}

function beginDrag(e: PointerEvent, id: string, mode: "move" | Handle) {
  if (!props.interactive) return;
  if (editingTextId.value === id && mode === "move") return;
  e.preventDefault();
  e.stopPropagation();
  emit("select", id);
  emit("history-checkpoint");
  const laid = store.ensureKioskLayout(props.screenId);
  const startBox = getKioskItemBox(laid, id);
  if (!startBox) return;
  drag = {
    id,
    mode,
    startPtr: toFrac(e.clientX, e.clientY),
    startBox: { ...startBox },
  };
  dragging.value = true;
  window.addEventListener("pointermove", onDragMove);
  window.addEventListener("pointerup", onDragEnd);
  window.addEventListener("pointercancel", onDragEnd);
}

function isTextLayer(id: string): boolean {
  if (kioskItemDef(props.screenId, id)?.kind === "text") return true;
  if (!isAssetId(id)) return false;
  return layout.value.assets.some(
    (a) => a.id === assetKey(id) && a.kind === "text",
  );
}

function shouldLockAspect(id: string): boolean {
  if (isTextLayer(id)) return false;
  const kind = kioskItemDef(props.screenId, id)?.kind;
  return kind !== "widget" && kind !== "button";
}

function applyDragBox(raw: WelcomeBox, skipSnap: boolean) {
  if (!drag) return;
  const others = allKioskItemBoxes(layout.value, props.screenId)
    .filter((item) => item.id !== drag?.id)
    .map((item) => item.box);
  if (props.showGuides && !skipSnap) {
    const snapped = snapBoxToGuides(raw, others);
    activeGuides.value = snapped.lines;
    store.setKioskItem(props.screenId, drag.id, snapped.box);
    return;
  }
  activeGuides.value = [];
  store.setKioskItem(props.screenId, drag.id, raw);
}

function onDragMove(e: PointerEvent) {
  if (!drag) return;
  const p = toFrac(e.clientX, e.clientY);
  const dx = p.x - drag.startPtr.x;
  const dy = p.y - drag.startPtr.y;
  if (drag.mode === "move") {
    applyDragBox(
      {
        ...drag.startBox,
        x: drag.startBox.x + dx,
        y: drag.startBox.y + dy,
      },
      e.altKey,
    );
    return;
  }
  applyDragBox(
    resizeBox(
      drag.startBox,
      drag.mode,
      dx,
      dy,
      shouldLockAspect(drag.id),
    ),
    e.altKey,
  );
}

function onDragEnd() {
  drag = null;
  dragging.value = false;
  activeGuides.value = [];
  window.removeEventListener("pointermove", onDragMove);
  window.removeEventListener("pointerup", onDragEnd);
  window.removeEventListener("pointercancel", onDragEnd);
}

onBeforeUnmount(onDragEnd);

function textCss(style: ReturnType<typeof parseTextStyle>) {
  return kioskTextCss(style);
}

/** The countdown shows a sample number where the guest sees seconds left. */
function previewText(itemId: string, content = "") {
  if (itemId !== "countdown") return content;
  return content.includes("{n}") ? content.split("{n}").join("4") : "4";
}

function assetBoxStyle(asset: WelcomeAsset) {
  const id = assetItemId(asset.id);
  const t = asset.kind === "text" ? parseTextStyle(asset.text) : null;
  return {
    ...boxStyle(id),
    ...(t
      ? {
          display: "flex",
          flexDirection: "column" as const,
          justifyContent:
            t.valign === "top"
              ? "flex-start"
              : t.valign === "bottom"
                ? "flex-end"
                : "center",
        }
      : {}),
  };
}

const editingTextId = ref<string | null>(null);
const textEditEl = ref<HTMLElement | null>(null);

async function startTextEdit(id: string, content: string, e: MouseEvent) {
  if (!props.interactive) return;
  e.preventDefault();
  e.stopPropagation();
  onDragEnd();
  emit("select", id);
  emit("history-checkpoint");
  editingTextId.value = id;
  await nextTick();
  const el = textEditEl.value;
  if (!el) return;
  el.innerText = content;
  el.focus();
}

function finishFixedText(e: FocusEvent, itemId: string) {
  const el = e.target as HTMLElement;
  editingTextId.value = null;
  store.updateKioskText(props.screenId, itemId, {
    content: el.innerText ?? "",
  });
}

function finishAssetText(e: FocusEvent, asset: WelcomeAsset) {
  const el = e.target as HTMLElement;
  editingTextId.value = null;
  store.updateKioskAssetText(props.screenId, assetItemId(asset.id), {
    content: el.innerText ?? "",
  });
}

function onDragOver(e: DragEvent) {
  if (!props.interactive) return;
  if (![...((e.dataTransfer?.types as string[] | undefined) || [])].includes("Files")) {
    return;
  }
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
}

function hitLayer(e: DragEvent): string {
  const t = e.target as HTMLElement | null;
  const item = t?.closest("[data-kiosk-item]") as HTMLElement | null;
  const id = item?.dataset.kioskItem;
  if (id && (isKioskFixedId(props.screenId, id) || isAssetId(id))) return id;
  return "background";
}

function onDrop(e: DragEvent) {
  if (!props.interactive) return;
  e.preventDefault();
  e.stopPropagation();
  const files = [...(e.dataTransfer?.files || [])];
  if (!files.length) return;
  const layer = hitLayer(e);
  emit("select", layer);
  emit("drop-files", { files, layer });
}

const HANDLES: Handle[] = ["nw", "ne", "sw", "se"];

function buttonClass(itemId: string) {
  const variant = kioskItemDef(props.screenId, itemId)?.buttonVariant || "wood";
  const action = isKioskActionButton(props.screenId, itemId)
    ? " kiosk-action-btn"
    : "";
  if (
    variant === "start" ||
    (props.screenId === "polaroidChoose" && itemId === "printBtn")
  ) {
    return polaroid.value
      ? "kiosk-start-btn kiosk-start-btn--polaroid"
      : "kiosk-start-btn";
  }
  if (variant === "ghost" || polaroid.value) return `ghost-btn${action}`;
  return `wood-btn${action}`;
}

function buttonLabel(itemId: string) {
  return (
    layout.value.buttons[itemId]?.label ||
    kioskItemDef(props.screenId, itemId)?.buttonLabel ||
    "Button"
  );
}

function buttonCss(itemId: string) {
  const style = layout.value.buttons[itemId];
  return style ? kioskButtonCssVars(style) : undefined;
}

function buttonArt(itemId: string) {
  return layout.value.buttons[itemId]?.imageSrc;
}

function dotsCount() {
  return Math.max(5, carouselPool.value.length);
}

function dotsOn() {
  const n = carouselPool.value.length || 1;
  return currentPreviewIndex.value + 1;
}

onBeforeUnmount(() => {
  clearCarouselTimer();
  carouselClipObserver?.disconnect();
  carouselClipObserver = null;
});
</script>

<template>
  <div
    ref="stageRef"
    class="kiosk-stage"
    :class="{
      'kiosk-stage--interactive': interactive,
      'kiosk-stage--canvas': canvas,
      'kiosk-stage--dragging': dragging,
      'kiosk-stage--theme': showBoothChrome,
      'polaroid-theme': polaroid,
    }"
    @click="pick('background', $event)"
    @dragover="onDragOver"
    @drop="onDrop"
  >
    <div
      class="kiosk-bg kiosk-bg--color"
      :style="{ backgroundColor: stageColor }"
    />
    <div v-if="fill !== 'color' && mediaUrl" class="kiosk-bg">
      <img
        v-if="mediaType === 'image'"
        :src="mediaUrl"
        alt=""
        class="kiosk-bg-media"
      />
      <video
        v-else
        ref="bgVideoRef"
        :src="mediaUrl"
        class="kiosk-bg-media"
        autoplay
        muted
        loop
        playsinline
        @loadeddata="playBgVideo"
      />
    </div>
    <VintageScreenChrome v-if="showBoothChrome" />

    <div
      v-for="item in def.items"
      :key="item.id"
      class="kiosk-item"
      :class="{
        'kiosk-item--selected': interactive && selected === item.id,
        [`kiosk-item--${item.kind}`]: true,
      }"
      :data-kiosk-item="item.id"
      :style="
        screenId === 'newspaperTemplates' &&
        ['dock', 'qrFrame', 'emailField', 'paymentBar', 'selectBtn'].includes(item.id)
          ? {
              ...boxStyle(item.id),
              zIndex: item.id === 'dock' ? 50 : 55,
            }
          : boxStyle(item.id)
      "
      @click="pick(item.id, $event)"
      @pointerdown="beginDrag($event, item.id, 'move')"
      @dblclick="
        item.kind === 'text'
          ? startTextEdit(
              item.id,
              layout.texts[item.id]?.content || item.text?.content || '',
              $event,
            )
          : undefined
      "
    >
      <template v-if="item.id === 'status'">
        <div class="print-status-pill">
          <span class="print-status-icon" aria-hidden="true">🖨️</span>
          <span>{{
            layout.texts.status?.content || item.text?.content
          }}</span>
        </div>
      </template>

      <template v-else-if="item.kind === 'text'">
        <div
          v-if="interactive && editingTextId === item.id"
          ref="textEditEl"
          class="kiosk-text kiosk-text--editing"
          contenteditable="true"
          :style="textCss(parseTextStyle(layout.texts[item.id] || item.text))"
          @blur="finishFixedText($event, item.id)"
        />
        <div
          v-else
          class="kiosk-text"
          :style="{
            ...textCss(parseTextStyle(layout.texts[item.id] || item.text)),
            display: 'flex',
            flexDirection: 'column',
            justifyContent:
              parseTextStyle(layout.texts[item.id] || item.text).valign === 'top'
                ? 'flex-start'
                : parseTextStyle(layout.texts[item.id] || item.text).valign ===
                    'bottom'
                  ? 'flex-end'
                  : 'center',
          }"
        >
          {{ previewText(item.id, layout.texts[item.id]?.content || item.text?.content) }}
          <span
            v-if="screenId === 'newspaperTemplates' && item.id === 'title'"
            class="mock-paper-subtitle"
          >Choose the template you want.</span>
        </div>
      </template>

      <template v-else-if="item.kind === 'button'">
        <span
          :class="buttonClass(item.id)"
          class="kiosk-btn"
          :style="buttonCss(item.id)"
        >
          <img
            v-if="buttonArt(item.id)"
            :src="buttonArt(item.id)"
            alt=""
            class="kiosk-btn-art"
          />
          <template v-else>{{ buttonLabel(item.id) }}</template>
        </span>
      </template>

      <template v-else-if="item.kind === 'logo'">
        <img
          :src="logoSrc"
          alt="Logo"
          class="kiosk-logo-img"
          :class="{ 'kiosk-logo-img--on-dark': whiteLogo }"
        />
      </template>

      <template v-else-if="item.id === 'carousel'">
        <div v-if="screenId === 'newspaperTemplates'" class="mock-paper-pick">
          <div v-if="newspaperHasMany" class="mock-paper-arrow mock-paper-arrow--left">‹</div>
          <div class="mock-paper-hero">
            <TemplateLivePreview
              v-if="newspaperHeroTemplate"
              :template="newspaperHeroTemplate"
              :photos="[]"
              :active-index="0"
              fluid
            />
          </div>
          <div v-if="newspaperHasMany" class="mock-paper-arrow mock-paper-arrow--right">›</div>
        </div>
        <div v-else ref="carouselClip" class="mock-carousel-clip">
          <div
            class="mock-carousel mock-carousel--cover"
            :class="{
              'mock-carousel--slide': carouselEase,
              'mock-carousel--fade': carouselMoving && carouselAnimation === 'fade',
            }"
          >
            <div
              v-for="(t, i) in templates"
              :key="t.id"
              class="mock-card"
              :class="{
                'mock-card--center': i === currentPreviewIndex,
                'mock-card--near': Math.abs(coverOffset(i)) === 1,
              }"
              :style="coverCardStyle(i)"
              :data-tone="(i % 5) + 1"
            >
              <TemplatePreview
                :template="t"
                size="full"
                :active="i === currentPreviewIndex"
              />
              <span
                v-if="Math.abs(coverOffset(i)) <= 1"
                class="mock-card-name"
              >{{ t.name }}</span>
            </div>
          </div>
        </div>
      </template>

      <template v-else-if="item.id === 'dots'">
        <div class="mock-dots">
          <span
            v-for="n in dotsCount()"
            :key="n"
            class="mock-dot"
            :class="{ 'mock-dot--on': n === dotsOn() }"
          />
        </div>
      </template>

      <template v-else-if="item.id === 'shots'">
        <div
          class="polaroid-shot-dots"
          :style="[kioskDotVars(layout.dots), { '--dots': polaroidShotDots }]"
        >
          <span
            v-for="n in polaroidShotDots"
            :key="n"
            class="polaroid-shot-dot"
            :class="{ 'polaroid-shot-dot--on': n === 1 }"
          />
        </div>
      </template>

      <template v-else-if="item.id === 'qrFrame'">
        <div
          class="mock-qr-frame"
          :class="{ 'mock-qr-frame--paper': screenId === 'newspaperTemplates' }"
        >
          <div class="mock-qr-inner">
            <img
              v-if="(screenId === 'payment' || screenId === 'polaroidPayment' || screenId === 'newspaperPayment' || screenId === 'newspaperTemplates') && store.paymentQrUrl"
              :src="store.paymentQrUrl"
              alt="Payment QR"
            />
            <span v-else class="mock-qr-mark">PHP200</span>
          </div>
        </div>
      </template>

      <template v-else-if="item.id === 'dock'">
        <div class="mock-portrait-dock" />
      </template>

      <template v-else-if="item.id === 'paymentBar'">
        <div
          class="mock-payment-bar__body"
          :class="{ 'mock-payment-bar__body--paper': screenId === 'newspaperTemplates' }"
        >
          <div class="mock-payment-bar__text">
            Insert a PHP200 bill to operate, or scan the QR code for online payment.
          </div>
          <div class="mock-voucher-field">
            <div class="mock-voucher-input--paper">Voucher code</div>
            <div class="mock-voucher-btn--paper">Apply</div>
          </div>
        </div>
      </template>

      <template v-else-if="item.id === 'emailField'">
        <div
          class="mock-email-field"
          :class="{ 'mock-email-field--paper': screenId === 'newspaperTemplates' }"
        >
          <span
            class="mock-email-label"
            :class="{ 'mock-email-label--light': screenId === 'newspaperTemplates' }"
          >Email (optional)</span>
          <div class="mock-input-box">Enter your email (optional)</div>
          <span
            v-if="screenId === 'newspaperTemplates'"
            class="mock-email-hint"
          >Optional — leave blank if you don't have one.</span>
        </div>
      </template>

      <template v-else-if="item.id === 'voucherField'">
        <div class="mock-voucher-field">
          <div class="mock-input-box mock-voucher-input">Voucher code</div>
          <div class="mock-voucher-btn">Apply</div>
        </div>
      </template>

      <template v-else-if="item.id === 'progress'">
        <div class="mock-progress">
          <div class="mock-progress-bar">
            <div class="mock-progress-fill" />
          </div>
          <span>Waiting for payment…</span>
        </div>
      </template>

      <template v-else-if="item.id === 'strip'">
        <div class="shoot-strip">
          <div class="shoot-strip-tilt">
            <TemplateLivePreview
              v-if="shootTemplate"
              :template="shootTemplate"
              :photos="[]"
              :active-index="0"
              fluid
            />
            <div v-else class="shoot-strip-empty">Strip preview</div>
          </div>
        </div>
      </template>

      <template v-else-if="item.id === 'viewfinder'">
        <div
          class="shoot-viewfinder"
          :class="{ 'shoot-viewfinder--polaroid': screenId === 'polaroid' }"
        >
          <div
            class="shoot-frame"
            :class="{ 'shoot-frame--polaroid': screenId === 'polaroid' }"
          >
            <div class="shoot-feed">
              <div
                v-if="screenId !== 'polaroid'"
                class="shoot-crop-bars"
                :style="{ '--crop-bar-w': cropBarW + '%' }"
              >
                <div class="shoot-crop-bar shoot-crop-bar--left" />
                <div class="shoot-crop-bar shoot-crop-bar--right" />
              </div>
            </div>
          </div>
        </div>
      </template>

      <template v-else-if="item.id === 'filters'">
        <div class="shoot-filters">
          <div class="shoot-filter-row">
            <span
              v-for="(f, i) in store.guestFilters.slice(0, 4)"
              :key="f.id"
              class="shoot-filter-btn"
              :class="[filterToneClass(f), { active: i === 0 }]"
            >
              {{ f.name }}
            </span>
            <span v-if="!store.guestFilters.length" class="shoot-filter-btn">
              Filter
            </span>
          </div>
          <div v-if="screenId !== 'polaroid'" class="shoot-mirror">
            <span
              class="shoot-mirror-track"
              :class="{ active: store.mirrorMode }"
            >
              <span class="shoot-mirror-thumb" />
            </span>
            <span class="shoot-mirror-label">Mirror</span>
          </div>
        </div>
      </template>

      <template v-else-if="item.id === 'slot'">
        <div class="print-slot">
          <div class="print-slot-frame">
            <div class="print-slot-screen">
              <svg
                class="print-slot-svg"
                viewBox="0 0 657 439"
                fill="none"
                aria-hidden="true"
              >
                <defs>
                  <linearGradient
                    :id="'slotGrad-' + screenId"
                    x1="328.45"
                    y1="438.66"
                    x2="328.45"
                    y2="3.54"
                    gradientUnits="userSpaceOnUse"
                  >
                    <stop />
                    <stop offset="0.12" stop-color="#151313" />
                    <stop offset="0.36" stop-color="#3D3738" />
                    <stop offset="0.49" stop-color="#4D4547" />
                    <stop offset="1" stop-color="#1F1B1C" />
                  </linearGradient>
                </defs>
                <path
                  d="M529.83 138.5C529.83 89.63 530.19 42.92 533.04 0H130.44C132.97 41.41 133.3 86.23 133.3 133.03C133.3 258.01 80.89 368.89 0 438.17H656.92C579.57 368.6 529.84 260.23 529.84 138.49L529.83 138.5Z"
                  :fill="'url(#slotGrad-' + screenId + ')'"
                />
              </svg>
              <div class="print-slot-content">
                <div class="print-slot-strip">
                  <div class="print-slot-strip-cq">
                    <TemplateLivePreview
                      v-if="shootTemplate"
                      :template="shootTemplate"
                      :photos="[]"
                      :active-index="-1"
                      fluid
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </template>

      <template v-else-if="item.id === 'grid'">
        <div class="choose-grid-mock">
          <span
            v-for="n in 4"
            :key="n"
            class="choose-grid-mock__shot"
          />
        </div>
      </template>

      <template v-else-if="item.id === 'preview'">
        <div class="choose-preview-mock">
          <TemplateLivePreview
            v-if="shootTemplate"
            :template="shootTemplate"
            :photos="[]"
            :active-index="-1"
            fluid
          />
          <span v-else>Polaroid preview</span>
        </div>
      </template>

      <template v-else-if="item.id === 'sheet'">
        <div class="choose-preview-mock choose-preview-mock--sheet">
          <TemplateLivePreview
            v-if="shootTemplate"
            :template="shootTemplate"
            :photos="[]"
            :active-index="-1"
            fluid
            blank
          />
          <span v-else>Polaroid sheet</span>
        </div>
      </template>

      <template v-else-if="item.id === 'plaque'">
        <div class="print-plaque">
          <span class="print-plaque-bolt print-plaque-bolt--tl" />
          <span class="print-plaque-bolt print-plaque-bolt--tr" />
          <span class="print-plaque-bolt print-plaque-bolt--bl" />
          <span class="print-plaque-bolt print-plaque-bolt--br" />
          <div class="print-plaque-content">
            <svg class="print-plaque-arrow" viewBox="0 0 64 40" aria-hidden="true">
              <path d="M32 2 62 28h-16v10H18V28H2z" />
            </svg>
            <p class="print-plaque-photos">Photos</p>
            <p class="print-plaque-line">Delivered</p>
            <p class="print-plaque-line">Here</p>
            <p class="print-plaque-seconds">In 20 Seconds</p>
          </div>
        </div>
      </template>

      <span v-if="interactive" class="kiosk-lock" aria-hidden="true">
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
      <template v-if="interactive && selected === item.id">
        <span
          v-for="h in HANDLES"
          :key="h"
          class="handle"
          :class="`handle--${h}`"
          @pointerdown="beginDrag($event, item.id, h)"
        />
      </template>
    </div>

    <div
      v-for="asset in layout.assets"
      :key="asset.id"
      class="kiosk-item kiosk-item--asset"
      :class="{
        'kiosk-item--selected':
          interactive && selected === assetItemId(asset.id),
      }"
      :data-kiosk-item="assetItemId(asset.id)"
      :style="assetBoxStyle(asset)"
      @click="pick(assetItemId(asset.id), $event)"
      @pointerdown="beginDrag($event, assetItemId(asset.id), 'move')"
      @dblclick="
        asset.kind === 'text'
          ? startTextEdit(
              assetItemId(asset.id),
              parseTextStyle(asset.text).content,
              $event,
            )
          : undefined
      "
    >
      <div
        v-if="asset.kind === 'text' && interactive && editingTextId === assetItemId(asset.id)"
        ref="textEditEl"
        class="kiosk-text kiosk-text--editing"
        contenteditable="true"
        :style="textCss(parseTextStyle(asset.text))"
        @blur="finishAssetText($event, asset)"
      />
      <div
        v-else-if="asset.kind === 'text'"
        class="kiosk-text"
        :style="textCss(parseTextStyle(asset.text))"
      >
        {{ parseTextStyle(asset.text).content }}
      </div>
      <video
        v-else-if="asset.kind === 'video'"
        :src="asset.src"
        muted
        loop
        playsinline
        autoplay
      />
      <img v-else :src="asset.src" :alt="asset.name" />
      <template v-if="interactive && selected === assetItemId(asset.id)">
        <span
          v-for="h in HANDLES"
          :key="h"
          class="handle"
          :class="`handle--${h}`"
          @pointerdown="beginDrag($event, assetItemId(asset.id), h)"
        />
      </template>
    </div>

    <div
      v-if="interactive && showGuides"
      class="kiosk-guides"
      aria-hidden="true"
    >
      <span class="guide guide--v guide--idle" style="left: 50%" />
      <span class="guide guide--h guide--idle" style="top: 50%" />
      <span
        v-for="(g, i) in activeGuides"
        :key="`${g.axis}-${g.at}-${i}`"
        class="guide guide--live"
        :class="g.axis === 'x' ? 'guide--v' : 'guide--h'"
        :style="g.axis === 'x' ? { left: `${g.at * 100}%` } : { top: `${g.at * 100}%` }"
      />
    </div>
  </div>
</template>

<style scoped>
.kiosk-stage {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: #f4ead5;
}

.kiosk-bg {
  position: absolute;
  inset: 0;
  z-index: 0;
}

.kiosk-bg-media {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  pointer-events: none;
}

.kiosk-stage--theme .kiosk-bg--color {
  background-color: var(--color-cream, #f4ead5);
  background-image:
    linear-gradient(rgba(245, 240, 225, 0.9), rgba(245, 240, 225, 0.9)),
    radial-gradient(
      ellipse at 20% 30%,
      rgba(139, 115, 85, 0.05) 0%,
      transparent 50%
    ),
    radial-gradient(
      ellipse at 80% 70%,
      rgba(139, 115, 85, 0.05) 0%,
      transparent 50%
    );
}

.kiosk-stage--theme .kiosk-bg--color::after {
  content: "";
  position: absolute;
  inset: 0;
  background: url("/background-texture.svg") center / cover no-repeat;
  mix-blend-mode: soft-light;
  pointer-events: none;
}

.kiosk-item {
  position: absolute;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 0;
  min-height: 0;
}

.kiosk-stage--interactive .kiosk-item {
  cursor: grab;
  outline: 2px solid transparent;
  outline-offset: 0;
  user-select: none;
  touch-action: none;
}

.kiosk-stage--interactive .kiosk-item--selected {
  outline-color: #c4a35a;
}

.kiosk-stage--dragging .kiosk-item {
  cursor: grabbing;
}

.kiosk-text {
  width: 100%;
  height: 100%;
  overflow: hidden;
  white-space: pre-wrap;
  word-break: break-word;
  pointer-events: none;
}

.kiosk-text--editing {
  pointer-events: auto;
  cursor: text;
  user-select: text;
  -webkit-user-select: text;
  outline: none;
}

.kiosk-btn {
  pointer-events: none;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  padding: 0 1.25rem;
  font-family: var(--btn-font, var(--font-display));
  font-weight: var(--btn-font-weight, 700);
  font-style: var(--btn-font-style, normal);
  font-size: var(--btn-font-size, 1.7rem);
  line-height: 1;
  white-space: nowrap;
}

.kiosk-btn:has(> .kiosk-btn-art) {
  padding: 0;
  background: transparent;
  border-color: transparent;
  box-shadow: none;
  overflow: hidden;
}

.kiosk-logo-img,
.kiosk-item--asset img,
.kiosk-item--asset video {
  width: 100%;
  height: 100%;
  object-fit: contain;
  pointer-events: none;
  display: block;
}

.kiosk-logo-img--on-dark {
  filter: brightness(0) invert(1);
}

.kiosk-item:has(.kiosk-start-btn) {
  container-type: size;
}

.kiosk-start-btn.kiosk-btn {
  width: 100%;
  height: 100%;
  padding: 0;
  border-radius: var(--btn-radius, 50%);
  font-family: var(--btn-font, var(--font-display));
  font-size: var(--btn-font-size, 2rem);
  font-weight: var(--btn-font-weight, 700);
  font-style: var(--btn-font-style, normal);
  color: var(--btn-label-color, var(--color-brown-dark));
  background: radial-gradient(
    circle at 50% 38%,
    var(--btn-face-mid, #fee2a0) 0%,
    var(--btn-face-from, #fed582) 38%,
    var(--btn-face-to, #fdc66c) 100%
  );
  border: 8px solid var(--btn-bezel-from, #9c6b3f);
  box-shadow:
    0 8px 0 var(--btn-shadow, var(--color-wood-dark)),
    0 12px 40px rgba(61, 43, 31, 0.4),
    inset 0 2px 15px rgba(255, 255, 255, 0.45);
}

.kiosk-start-btn--polaroid.kiosk-btn {
  border-radius: var(--btn-radius, 2px);
  border-width: 2px;
  background: var(--btn-face-from, #000);
  color: var(--btn-label-color, #fff);
  letter-spacing: 0.06em;
  text-transform: uppercase;
  box-shadow: none;
}

.mock-carousel-clip {
  width: 100%;
  height: 100%;
  overflow: hidden;
  pointer-events: none;
}

.mock-carousel {
  position: relative;
  width: 100%;
  height: 100%;
  pointer-events: none;
  min-height: 0;
}

.mock-carousel--fade {
  transition: opacity 0.28s ease;
}

.mock-card {
  position: absolute;
  left: 50%;
  top: 50%;
  width: 28%;
  height: 70%;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  justify-content: center;
  transform-origin: center center;
}

.mock-carousel--slide .mock-card {
  transition:
    transform 0.42s cubic-bezier(0.22, 0.82, 0.24, 1),
    opacity 0.42s ease;
}

.mock-card--near {
  width: 24%;
  height: 74%;
}

.mock-card--center {
  width: 34%;
  height: 86%;
}

.mock-card[data-tone="1"] :deep(.preview-strip) {
  background: #f3e2c4;
}
.mock-card[data-tone="2"] :deep(.preview-strip) {
  background: #e7d3b0;
}
.mock-card[data-tone="3"] :deep(.preview-strip) {
  background: #f6ead2;
}
.mock-card[data-tone="4"] :deep(.preview-strip) {
  background: #ead7b8;
}
.mock-card[data-tone="5"] :deep(.preview-strip) {
  background: #f0dfc0;
}

.mock-card :deep(.template-preview-root) {
  width: 100%;
  flex: 1 1 auto;
  min-height: 0;
  max-height: 100%;
}

.mock-card :deep(.preview-strip--full),
.mock-card :deep(.preview-thumbnail--full),
.mock-card :deep(.preview-frame-overlay--full) {
  max-height: 100%;
}

.mock-card-name {
  flex-shrink: 0;
  margin-top: 0.35rem;
  font-family: var(--font-display);
  font-size: 0.85rem;
  font-style: italic;
  color: var(--color-brown-light);
  text-align: center;
}

.mock-card--center .mock-card-name {
  font-style: normal;
  font-weight: 700;
  color: var(--color-brown-dark);
}

.mock-dots {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
  width: 100%;
  pointer-events: none;
}

.mock-dot {
  width: 54px;
  height: 16px;
  border-radius: 4px;
  box-shadow: 0 0 0 2px var(--color-brown-light) inset;
}

.mock-dot--on {
  background: var(--color-brown-light);
}

.mock-qr-frame {
  width: 100%;
  height: 100%;
  border-radius: 8%;
  padding: 4%;
  background: repeating-linear-gradient(
    92deg,
    #4e3121 0px,
    #5c3b28 2px,
    #4e3121 4px,
    #402719 6px
  );
  box-sizing: border-box;
  pointer-events: none;
}

.mock-qr-inner {
  width: 100%;
  height: 100%;
  border-radius: 6%;
  background: #f1f2f2;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}

.mock-qr-inner img {
  width: 88%;
  height: 88%;
  object-fit: contain;
}

.mock-qr-mark {
  font-family: var(--font-display);
  font-weight: 700;
  color: var(--color-brown);
  font-size: 2rem;
}

.mock-email-field {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 0.35rem;
  pointer-events: none;
  font-family: var(--font-body);
}

.mock-email-label {
  font-size: 0.92rem;
  font-weight: 700;
  color: var(--color-brown-dark);
}

.mock-email-label--light {
  color: #fff8ec;
}

.mock-email-field--paper {
  gap: 0.35rem;
}

.mock-email-field--paper .mock-email-label {
  font-size: 1.4rem;
}

.mock-email-field--paper .mock-input-box {
  height: 54px;
  font-size: 1.35rem;
  border-radius: 10px;
}

.mock-email-hint {
  font-size: 1.05rem;
  line-height: 1.15;
  color: rgba(255, 248, 236, 0.85);
}

.mock-payment-bar__body--paper {
  gap: 0.55rem;
}

.mock-payment-bar__body--paper .mock-payment-bar__text {
  font-size: 1.35rem;
  line-height: 1.2;
}

.mock-payment-bar__body--paper .mock-voucher-input--paper {
  height: 54px;
  font-size: 1.35rem;
  border-radius: 10px;
}

.mock-payment-bar__body--paper .mock-voucher-btn--paper {
  height: 54px;
  padding: 0 1.4rem;
  font-size: 1.3rem;
  border-radius: 10px;
}

.mock-paper-subtitle {
  display: block;
  margin-top: 0.35rem;
  font-family: var(--font-display);
  font-size: 0.62em;
  font-weight: 600;
  color: var(--color-brown);
}

.mock-qr-frame--paper {
  padding: 0;
  border: none;
  background: transparent;
  box-shadow: none;
}

.mock-qr-frame--paper .mock-qr-inner {
  border-radius: 14px;
  background: #fff;
}

.mock-qr-frame--paper .mock-qr-mark {
  color: #1c140e;
  font-size: 2.3rem;
}

.mock-portrait-dock {
  width: 100%;
  height: 100%;
  background: linear-gradient(180deg, var(--color-wood) 0%, var(--color-wood-dark) 100%);
  box-shadow: inset 0 1px 0 rgba(0, 0, 0, 0.35);
  pointer-events: none;
}

.mock-payment-bar {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  gap: 0.7rem;
  pointer-events: none;
  font-family: var(--font-body);
}

.mock-payment-bar__qr {
  flex: 0 0 auto;
  height: 100%;
  aspect-ratio: 1 / 1;
  max-height: 120px;
  border-radius: 8px;
  background: #fff;
  color: var(--color-brown-dark);
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 700;
  overflow: hidden;
}

.mock-payment-bar__qr img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.mock-payment-bar__body {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 0.45rem;
}

.mock-payment-bar__text {
  font-family: var(--font-display);
  font-size: 0.95rem;
  font-weight: 700;
  line-height: 1.2;
  color: var(--color-cream, #fbf2de);
}

.mock-voucher-input--paper {
  flex: 1 1 auto;
  min-width: 0;
  height: 2.6rem;
  padding: 0 0.75rem;
  border: 1px solid rgba(255, 248, 236, 0.28);
  border-radius: 8px;
  background: #2a211a;
  color: rgba(255, 248, 236, 0.65);
  font-family: var(--font-display);
  font-size: 0.95rem;
  display: flex;
  align-items: center;
}

.mock-voucher-btn--paper {
  flex: 0 0 auto;
  height: 2.6rem;
  padding: 0 1rem;
  border-radius: 8px;
  background: #fff8ec;
  color: #1c140e;
  font-family: var(--font-display);
  font-size: 0.92rem;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
}

.mock-paper-pick {
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
}

.mock-paper-hero {
  width: 78%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  container-type: size;
}

.mock-paper-arrow {
  position: absolute;
  top: 50%;
  width: 56px;
  height: 56px;
  margin-top: -28px;
  border-radius: 14px;
  background: linear-gradient(180deg, var(--color-wood) 0%, var(--color-wood-dark) 100%);
  color: var(--color-cream, #fbf2de);
  box-shadow: inset 0 1px 0 rgba(255, 248, 236, 0.28), 0 2px 0 rgba(0, 0, 0, 0.35);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 2rem;
  font-weight: 700;
}

.mock-paper-arrow--left {
  left: 0.4rem;
}

.mock-paper-arrow--right {
  right: 0.4rem;
}

.mock-voucher-input--dark {
  background: rgba(255, 255, 255, 0.95);
}

.mock-input-box {
  height: 44px;
  border: 2px solid var(--color-brown-light);
  border-radius: 8px;
  padding: 0 0.75rem;
  background: #fff;
  color: rgba(61, 43, 31, 0.55);
  display: flex;
  align-items: center;
  font-size: 0.95rem;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.mock-voucher-field {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  gap: 0.5rem;
  pointer-events: none;
  font-family: var(--font-body);
}

.mock-voucher-input {
  flex: 1 1 auto;
  min-width: 0;
}

.mock-voucher-btn {
  flex: 0 0 auto;
  height: 44px;
  padding: 0 1rem;
  border: 2px solid var(--color-brown-light);
  border-radius: 8px;
  background: var(--color-brown-dark);
  color: #fff;
  font-weight: 700;
  font-size: 0.95rem;
  display: flex;
  align-items: center;
  justify-content: center;
}

.mock-progress {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  pointer-events: none;
  font-family: var(--font-body);
  color: var(--color-brown-dark);
  font-size: 0.95rem;
}

.mock-progress-bar {
  height: 10px;
  border-radius: 999px;
  background: rgba(61, 43, 31, 0.15);
  overflow: hidden;
}

.mock-progress-fill {
  width: 28%;
  height: 100%;
  background: var(--color-brown);
}

.mock-slot {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-family: var(--font-display);
  font-weight: 700;
  color: var(--color-cream);
  pointer-events: none;
}

.shoot-strip,
.shoot-viewfinder,
.shoot-filters {
  width: 100%;
  height: 100%;
  pointer-events: none;
}

.shoot-strip {
  display: flex;
  align-items: center;
  justify-content: center;
}

.shoot-strip-tilt {
  width: 88%;
  height: 92%;
  display: flex;
  align-items: center;
  justify-content: center;
  container-type: size;
  transform: rotate(-3deg);
}

.shoot-strip-empty {
  width: 100%;
  height: 100%;
  background: #3d2b1f;
  border-radius: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-family: var(--font-display);
  font-weight: 700;
  color: var(--color-cream);
}

.shoot-viewfinder {
  display: flex;
  align-items: center;
  justify-content: center;
  container-type: size;
}

.shoot-frame {
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  padding: 16px;
  border-radius: 8px;
  background: url("/wood.svg") repeat;
  background-color: var(--color-wood);
  box-shadow: var(--shadow-hard);
}

.shoot-frame--polaroid {
  padding: 0;
  border-radius: 0;
  background: #111;
  box-shadow: none;
}

.polaroid-shot-dots {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  container-type: size;
  pointer-events: none;
}

/* Grows with the box; shrinks when there are many shots to fit across. */
.polaroid-shot-dot {
  --dot: calc(
    var(--dot-scale, 1) * min(50cqh, 100cqw / (var(--dots) * 2))
  );
  flex: 0 0 auto;
  width: var(--dot);
  height: var(--dot);
  margin: 0 calc(var(--dot) * var(--dot-gap, 1) / 2);
  border-radius: 50%;
  border: max(1.5px, calc(var(--dot) * 0.1)) solid var(--dot-color, #fff);
  box-sizing: border-box;
}

.polaroid-shot-dot--on {
  background: var(--dot-color, #fff);
}

.shoot-feed {
  position: relative;
  width: 100%;
  height: 100%;
  background: #000;
  overflow: hidden;
}

.shoot-crop-bars {
  position: absolute;
  inset: 0;
}

.shoot-crop-bar {
  position: absolute;
  top: 0;
  bottom: 0;
  width: var(--crop-bar-w, 16.6667%);
  background: rgba(0, 0, 0, 0.55);
}

.shoot-crop-bar--left {
  left: 0;
}

.shoot-crop-bar--right {
  right: 0;
}

.shoot-filters {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.85rem;
}

.shoot-filter-row {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 1.2rem;
  flex-wrap: wrap;
}

.shoot-filter-btn {
  font-family: var(--font-display);
  font-size: 1.05rem;
  font-weight: 700;
  padding: 0.7rem 1.5rem;
  min-width: 6rem;
  border-radius: 10px;
  background: #d9d9d9;
  color: #7a7a7a;
  box-shadow: 0 2px 3px rgba(0, 0, 0, 0.18);
}

.shoot-filter-btn.active {
  color: #fff;
  box-shadow:
    0 2px 4px rgba(0, 0, 0, 0.25),
    inset 0 2px 5px rgba(0, 0, 0, 0.18);
}

.shoot-filter-btn.tone-sepia.active {
  background: #b17c45;
}

.shoot-filter-btn.tone-bw.active {
  background: #575757;
}

.shoot-filter-btn.tone-original.active {
  background: linear-gradient(180deg, #3a80c0 0%, #152652 100%);
}

.shoot-filter-btn.tone-fujifilm.active {
  background: #fff3b2;
  color: #6f583d;
}

.shoot-mirror {
  display: flex;
  align-items: center;
  gap: 1rem;
}

.shoot-mirror-track {
  width: 60px;
  height: 32px;
  background: #cbb9a3;
  border-radius: 16px;
  position: relative;
}

.shoot-mirror-track.active {
  background: #683017;
}

.shoot-mirror-thumb {
  width: 26px;
  height: 26px;
  background: #c2822e;
  border-radius: 50%;
  position: absolute;
  top: 3px;
  left: 3px;
}

.shoot-mirror-track.active .shoot-mirror-thumb {
  transform: translateX(28px);
}

.shoot-mirror-label {
  font-family: var(--font-display);
  font-size: 1.25rem;
  font-weight: 600;
  color: var(--color-brown-dark);
}

.mock-slot {
  background: linear-gradient(180deg, #4d4547, #1f1b1c);
  border-radius: 12px;
  clip-path: polygon(20% 0, 80% 0, 100% 100%, 0 100%);
}

.print-slot,
.print-plaque,
.print-status-pill {
  pointer-events: none;
  box-sizing: border-box;
}

.print-slot {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.print-slot-frame {
  width: min(500px, 100%);
  height: min(340px, 100%);
  box-sizing: border-box;
  padding: 20px;
  border-radius: 16px;
  background: linear-gradient(150deg, #fcaf4a 0%, #ffdd8f 52%, #fcaf4a 100%);
  box-shadow:
    0 10px 40px rgba(61, 43, 31, 0.4),
    inset 0 2px 10px rgba(255, 255, 255, 0.3);
}

.print-slot-screen {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  border-radius: 8px;
  background: linear-gradient(0deg, #4d4547 0%, #000 100%);
}

.print-slot-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
}

.print-slot-content {
  position: relative;
  z-index: 1;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px 48px 28px;
  box-sizing: border-box;
}

.print-slot-strip {
  width: 72%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  transform: rotate(10deg);
  transform-origin: center center;
}

.print-slot-strip-cq {
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  container-type: size;
}

.print-status-pill {
  width: auto;
  height: auto;
  max-width: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.75rem;
  font-family: var(--font-display);
  font-size: 1.1rem;
  font-weight: 600;
  color: var(--color-brown-dark);
  background: rgba(61, 43, 31, 0.08);
  border: 1.5px solid var(--color-brown-light);
  border-radius: 12px;
  padding: 0.75rem 1.5rem;
}

.print-status-icon {
  font-size: 1.4rem;
}

.print-plaque {
  position: relative;
  width: min(280px, 100%);
  height: min(280px, 100%);
  aspect-ratio: 1;
  box-sizing: border-box;
  padding: 1.35rem 1.1rem 1.15rem;
  border-radius: 12px;
  background:
    radial-gradient(ellipse at 50% 38%, #f7f7f7 0%, #d4d4d4 52%, #b0b0b0 100%);
  border: 2px solid #6e6e6e;
  box-shadow:
    0 10px 22px rgba(0, 0, 0, 0.28),
    inset 0 1px 0 rgba(255, 255, 255, 0.75),
    inset 0 -2px 4px rgba(0, 0, 0, 0.12);
}

.print-plaque-bolt {
  position: absolute;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background:
    radial-gradient(circle at 35% 30%, #8a8a8a 0%, #3a3a3a 58%, #141414 100%);
  box-shadow:
    inset 0 1px 1px rgba(0, 0, 0, 0.55),
    0 1px 0 rgba(255, 255, 255, 0.4);
}

.print-plaque-bolt::after {
  content: "";
  position: absolute;
  left: 20%;
  right: 20%;
  top: 46%;
  height: 2px;
  background: #111;
  border-radius: 1px;
}

.print-plaque-bolt--tl {
  top: 10px;
  left: 10px;
}
.print-plaque-bolt--tr {
  top: 10px;
  right: 10px;
}
.print-plaque-bolt--bl {
  bottom: 10px;
  left: 10px;
}
.print-plaque-bolt--br {
  bottom: 10px;
  right: 10px;
}

.print-plaque-content {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  color: #111;
}

.print-plaque-arrow {
  width: 2.4rem;
  height: auto;
  fill: #111;
}

.print-plaque-photos,
.print-plaque-line,
.print-plaque-seconds {
  margin: 0;
  line-height: 1.05;
}

.print-plaque-photos {
  font-family: "Playfair Display", Times, serif;
  font-size: 2.15rem;
  font-weight: 800;
  font-style: italic;
  text-transform: uppercase;
  margin: 0.1rem 0 0.35rem;
}

.print-plaque-line {
  font-family: Arial, Helvetica, sans-serif;
  font-size: 1.05rem;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: 0.06em;
}

.print-plaque-seconds {
  font-family: Arial, Helvetica, sans-serif;
  font-size: 0.82rem;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  margin-top: 0.55rem;
}

.kiosk-lock {
  position: absolute;
  top: 0;
  right: 0;
  z-index: 4;
  width: 36px;
  height: 36px;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  color: #fff;
  background: rgba(61, 43, 31, 0.62);
  border-radius: 50%;
}

.kiosk-lock svg {
  width: 18px;
  height: 18px;
}

.handle {
  position: absolute;
  width: 16px;
  height: 16px;
  background: #fff;
  border: 2px solid #c4a35a;
  border-radius: 2px;
  z-index: 13;
}

.handle--nw {
  top: -8px;
  left: -8px;
  cursor: nwse-resize;
}
.handle--ne {
  top: -8px;
  right: -8px;
  cursor: nesw-resize;
}
.handle--sw {
  bottom: -8px;
  left: -8px;
  cursor: nesw-resize;
}
.handle--se {
  bottom: -8px;
  right: -8px;
  cursor: nwse-resize;
}

.kiosk-guides {
  position: absolute;
  inset: 0;
  z-index: 80;
  pointer-events: none;
}

.guide {
  position: absolute;
}

.guide--v {
  top: 0;
  bottom: 0;
  width: 0;
  border-left: 1px dashed rgba(225, 78, 200, 0.45);
}

.guide--h {
  left: 0;
  right: 0;
  height: 0;
  border-top: 1px dashed rgba(225, 78, 200, 0.45);
}

.guide--live {
  border-color: #e14ec8;
  border-style: solid;
}

.kiosk-item:has(.choose-grid-mock),
.kiosk-item:has(.choose-preview-mock) {
  overflow: hidden;
}

.choose-grid-mock {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  grid-template-rows: repeat(2, minmax(0, 1fr));
  gap: 10px;
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
}

.choose-grid-mock__shot {
  display: block;
  min-width: 0;
  min-height: 0;
  background:
    linear-gradient(180deg, #d7c2a4 0%, #8d6a4e 100%);
}

.choose-preview-mock {
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  display: grid;
  place-items: center;
  overflow: hidden;
  container-type: size;
  background: transparent;
  color: #fff;
  font-family: Arial, Helvetica, sans-serif;
}

.choose-preview-mock :deep(.tlp--fluid) {
  min-width: 0;
  min-height: 0;
  max-width: 100%;
  max-height: 100%;
}

.choose-preview-mock--sheet :deep(.tlp--blank .tlp-cell--empty) {
  background: #fdfdfb;
}
.kiosk-item--button :deep(.kiosk-btn-art) {
  display: block;
}

.kiosk-item--button:has(.kiosk-btn-art) > * {
  border: none !important;
  background: transparent !important;
  box-shadow: none !important;
  padding: 0 !important;
}
</style>
