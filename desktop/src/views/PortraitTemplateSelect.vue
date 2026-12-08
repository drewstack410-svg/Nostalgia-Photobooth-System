<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import type { Template } from "@/stores/photobooth";
import { usePhotoboothStore } from "@/stores/photobooth";
import { usePaymentStore } from "@/stores/payment";
import { useDashboardStore } from "@/stores/dashboard";
import { useVoucherStore, voucherLabel } from "@/stores/vouchers";
import { createBillAcceptorAdapter, type BillAcceptorAdapter } from "@/services/billAcceptor";
import TemplatePreview from "@/components/TemplatePreview.vue";
import TemplateLivePreview from "@/components/TemplateLivePreview.vue";
import { screenOrientation } from "@/lib/boothConfig";
import { onCanonLiveViewFrames, paintCanonEvfImages } from "@/utils/liveViewFrames";
import { openVideoStream, stopWebcamTracks } from "@/utils/openCamera";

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
const paymentStore = usePaymentStore();
const dashboardStore = useDashboardStore();
const voucherStore = useVoucherStore();
const portrait = computed(() => screenOrientation.value === "portrait");
const current = computed(() => props.templates[props.modelValue]);
const hasMany = computed(() => props.templates.length > 1);

const PAPER_VISIBLE = 4;
const CATALOG_GAP = 4;
const SWIPE_START_PX = 10;
const SWIPE_COMMIT_PX = 48;
const SWIPE_MS = 340;

const paperShowClip = ref<HTMLElement | null>(null);
const paperHero = ref<HTMLElement | null>(null);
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

const paperStream = ref<MediaStream | null>(null);
const paperCanon = ref(false);
const shooting = ref(false);
const countdownValue = ref(0);
let stopped = false;

function noteCatalogStep(next: number) {
  catalogGlide.value = Math.abs(next - props.modelValue) === 1;
  if (catalogGlide.value) return;
  nextTick(() => {
    catalogGlide.value = true;
  });
}

function step(delta: number) {
  if (shooting.value) return;
  const n = props.templates.length;
  if (n < 2) return;
  const next = (props.modelValue + delta + n) % n;
  noteCatalogStep(next);
  emit("update:modelValue", next);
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

const heroStyle = computed(() => {
  if (!heroDrag.value && !heroSettling.value && !heroDragging.value) return undefined;
  return { transform: `translate3d(${heroDrag.value}px, 0, 0)` };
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
  heroToken += 1;
  heroDir = 0;
  clearHeroTimer();
  heroSettling.value = false;
  heroDrag.value = 0;
  if (dir < 0) step(1);
  else if (dir > 0) step(-1);
}

function beginHero(dir: -1 | 0 | 1, fromX: number) {
  const width = paperHero.value?.clientWidth ?? 0;
  const distance = Math.max(180, Math.round(width * 0.36));
  const token = ++heroToken;
  heroDir = dir;
  heroDragging.value = false;
  if (dir !== 0 && Math.abs(fromX) >= distance) {
    finishHero(token);
    return;
  }
  heroSettling.value = true;
  heroDrag.value = fromX;
  const target = dir < 0 ? -distance : dir > 0 ? distance : 0;
  window.setTimeout(() => {
    if (token !== heroToken) return;
    heroDrag.value = target;
    clearHeroTimer();
    heroTimer = window.setTimeout(() => finishHero(token), SWIPE_MS + 50);
  }, 32);
}

function onHeroPointerDown(e: PointerEvent) {
  if (shooting.value || !hasMany.value || e.button !== 0) return;
  if (heroSettling.value) {
    heroToken += 1;
    clearHeroTimer();
    heroSettling.value = false;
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
    if (heroDrag.value !== 0) beginHero(0, heroDrag.value);
    return;
  }
  suppressHeroClick = true;
  beginHero(dx < 0 ? -1 : 1, dx);
}

function onHeroPointerCancel() {
  if (!heroDragging.value) return;
  detachHeroListeners();
  const x = heroDrag.value;
  heroAxis = null;
  heroDragging.value = false;
  if (x !== 0) beginHero(0, x);
  else heroDrag.value = 0;
}

function onHeroTransitionEnd(e: TransitionEvent) {
  if (e.target !== paperHero.value) return;
  if (e.propertyName !== "transform" || !heroSettling.value) return;
  finishHero(heroToken);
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
  return canvas.toDataURL("image/jpeg", 0.92);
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
  for (let shot = 0; shot < shots; shot += 1) {
    if (stopped) return;
    const seconds = Math.max(1, store.shootingFirstCountdownSeconds);
    for (let n = seconds; n >= 1; n -= 1) {
      if (stopped) return;
      countdownValue.value = n;
      document.dispatchEvent(new Event("mousemove"));
      await sleep(1000);
    }
    countdownValue.value = 0;
    const frame = grabFrame();
    if (!frame) {
      shooting.value = false;
      return;
    }
    store.addPhoto(frame);
    if (shot < shots - 1) await sleep(350);
  }
  countdownValue.value = 0;
  if (!stopped && store.capturedPhotos.length > 0) {
    router.push("/printing");
    return;
  }
  shooting.value = false;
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
  heroToken += 1;
  clearHeroTimer();
  detachHeroListeners();
  detachCatalogListeners();
  catalogObserver?.disconnect();
  catalogObserver = null;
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
  <div class="portrait-template">
    <h1 class="screen-title kiosk-title">
      <template v-if="portrait">Choose Your Template</template>
      <template v-else>Choose Your<br />Template</template>
    </h1>
    <p v-if="templates.length === 0" class="portrait-empty">No templates available.</p>
    <div v-if="templates.length > 0" class="paper-pick">
      <button
        v-if="hasMany"
        type="button"
        class="paper-arrow paper-arrow--left"
        aria-label="Previous template"
        @click="step(-1)"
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
        }"
        :style="heroStyle"
        @pointerdown="onHeroPointerDown"
        @dragstart.prevent
        @transitionend="onHeroTransitionEnd"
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
          :countdown="countdownValue"
          fluid
        />
      </div>
      <button
        v-if="hasMany"
        type="button"
        class="paper-arrow paper-arrow--right"
        aria-label="Next template"
        @click="step(1)"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M9 18l6-6-6-6" />
        </svg>
      </button>
    </div>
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
    <footer class="portrait-dock">
      <div v-if="store.paymentEnabled" class="portrait-dock__pay">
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
      <button
        type="button"
        class="portrait-dock__shoot"
        :disabled="!canShoot || shooting"
        @click="shoot"
      >
        Start
      </button>
    </footer>
  </div>
</template>

<style scoped>
.portrait-template {
  width: 100%;
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-start;
}

.screen-title {
  font-family: var(--font-display);
  font-size: 2.5rem;
  font-weight: 700;
  line-height: 1.3;
  color: var(--color-brown-dark);
  text-align: center;
  margin: 0 0 0.2rem;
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
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.paper-hero {
  flex: 1 1 auto;
  min-height: 0;
  width: 100%;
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
  transition: transform 0.34s cubic-bezier(0.22, 0.82, 0.24, 1);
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
  border-radius: 50%;
  background: rgba(255, 248, 236, 0.88);
  color: var(--color-brown-dark);
  cursor: pointer;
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
  display: flex;
  align-items: center;
  gap: 0.85rem;
  margin: 0 -1.25rem;
  padding: 0.7rem 0.95rem 0.85rem;
  background: linear-gradient(180deg, var(--color-wood) 0%, var(--color-wood-dark) 100%);
  color: rgba(251, 242, 222, 0.78);
  box-shadow: inset 0 1px 0 rgba(0, 0, 0, 0.35);
}

.portrait-dock__pay {
  display: flex;
  align-items: center;
  gap: 0.7rem;
  flex: 1 1 auto;
  min-width: 0;
}

.portrait-dock__qr {
  width: 9rem;
  height: 9rem;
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
  font-size: 0.95rem;
  font-weight: 700;
  line-height: 1.25;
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
  height: 2.6rem;
  padding: 0 0.7rem;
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
  height: 2.6rem;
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
  flex: 0 0 9rem;
  width: 9rem;
  height: 9rem;
  min-width: 9rem;
  padding: 0;
  border: none;
  border-radius: 14px;
  background: #e4c48a;
  color: #1c140e;
  font-family: var(--font-display);
  font-size: 1.45rem;
  font-weight: 700;
  cursor: pointer;
}

.portrait-dock__shoot:disabled {
  opacity: 0.4;
  cursor: default;
}
</style>
