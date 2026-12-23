<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from "vue";
import { useRouter } from "vue-router";
import { usePhotoboothStore } from "@/stores/photobooth";
import { usePaymentStore } from "@/stores/payment";
import { useGalleryEventsStore } from "@/stores/galleryEvents";
import TemplatePreview from "@/components/TemplatePreview.vue";
import KioskDecor from "@/components/KioskDecor.vue";
import GuestEmailField from "@/components/GuestEmailField.vue";
import PortraitTemplateSelect from "@/views/PortraitTemplateSelect.vue";
import PolaroidTemplateSelect from "@/views/PolaroidTemplateSelect.vue";
import ReceiptTemplateSelect from "@/views/ReceiptTemplateSelect.vue";
import { useKioskScreen } from "@/composables/useKioskScreen";
import { screenOrientation } from "@/lib/boothConfig";
import { isOperatorRoute } from "@/utils/operatorRoute";

const router = useRouter();
const store = usePhotoboothStore();
const paymentStore = usePaymentStore();
const eventsStore = useGalleryEventsStore();
const newspaper = computed(() => eventsStore.captureBoothMode === "newspaper");
const polaroid = computed(() => eventsStore.captureBoothMode === "polaroid");
const receipt = computed(() => eventsStore.captureBoothMode === "receipt");
const portrait = computed(() => screenOrientation.value === "portrait");
const props = withDefaults(
  defineProps<{
    screenId?: "templates" | "polaroidTemplates";
  }>(),
  { screenId: undefined },
);
const kioskScreenId = computed(() =>
  props.screenId ?? (polaroid.value ? "polaroidTemplates" : "templates"),
);
const {
  laidOut,
  boxStyle,
  textOf,
  textStyle,
  buttonLabel,
  buttonLook,
  buttonArt,
  carouselAnimation,
} = useKioskScreen(kioskScreenId.value);
const carouselMotion = computed(() => carouselAnimation("slide"));

const currentIndex = ref(0);
const paperLive = ref(false);
const templates = computed(() => store.boothTemplates);
const showInactivityWarning = ref(false);
const inactivityCountdown = ref(10);
let inactivityTimer: ReturnType<typeof setTimeout> | null = null;
let warningTimer: ReturnType<typeof setTimeout> | null = null;
let countdownInterval: ReturnType<typeof setInterval> | null = null;
let eventListeners: Array<{ event: string; handler: () => void }> = [];

const currentTemplate = computed(() => templates.value[currentIndex.value]);
const hasMultipleTemplates = computed(() => templates.value.length > 1);
const prevTemplate = computed(
  () =>
    templates.value[
      (currentIndex.value - 1 + templates.value.length) % templates.value.length
    ],
);
const nextTemplate = computed(
  () => templates.value[(currentIndex.value + 1) % templates.value.length],
);

// Inactivity timer: 1 minute (60000ms)
const INACTIVITY_TIMEOUT = 60000;
const WARNING_COUNTDOWN = 10; // seconds before auto-return

let isUnmounted = false;

function onGuestIdle(): boolean {
  return !isUnmounted && !isOperatorRoute(router.currentRoute.value.name);
}

function resetInactivityTimer() {
  // Clear existing timers
  if (inactivityTimer) {
    clearTimeout(inactivityTimer);
    inactivityTimer = null;
  }
  if (warningTimer) {
    clearTimeout(warningTimer);
    warningTimer = null;
  }
  if (countdownInterval) {
    clearInterval(countdownInterval);
    countdownInterval = null;
  }

  // Hide warning if shown
  showInactivityWarning.value = false;
  inactivityCountdown.value = WARNING_COUNTDOWN;

  if (isUnmounted || isOperatorRoute(router.currentRoute.value.name)) return;
  if ((newspaper.value || receipt.value || polaroid.value) && portrait.value) return;

  // Start new inactivity timer
  inactivityTimer = setTimeout(() => {
    if (!onGuestIdle()) return;
    showInactivityWarning.value = true;
    inactivityCountdown.value = WARNING_COUNTDOWN;

    // Start countdown after a small delay to ensure UI is updated
    warningTimer = setTimeout(() => {
      warningTimer = null;
      if (!onGuestIdle()) return;
      countdownInterval = setInterval(() => {
        if (!onGuestIdle()) {
          if (countdownInterval) {
            clearInterval(countdownInterval);
            countdownInterval = null;
          }
          return;
        }
        inactivityCountdown.value--;

        if (inactivityCountdown.value <= 0) {
          if (countdownInterval) {
            clearInterval(countdownInterval);
            countdownInterval = null;
          }
          returnToHome();
        }
      }, 1000);
    }, 100);
  }, INACTIVITY_TIMEOUT);
}

function returnToHome() {
  if (!onGuestIdle()) return;
  resetInactivityTimer();
  router.push("/");
}

function cancelInactivityWarning() {
  resetInactivityTimer();
}

const carouselOpacity = ref(1);
const carouselFading = ref(false);
let carouselFadeTimer = 0;

function stepPrev() {
  currentIndex.value =
    (currentIndex.value - 1 + templates.value.length) % templates.value.length;
}

function stepNext() {
  currentIndex.value = (currentIndex.value + 1) % templates.value.length;
}

function clearCarouselFade() {
  if (!carouselFadeTimer) return;
  window.clearTimeout(carouselFadeTimer);
  carouselFadeTimer = 0;
}

function fadeTo(step: () => void) {
  clearCarouselFade();
  carouselFading.value = true;
  carouselOpacity.value = 0;
  carouselFadeTimer = window.setTimeout(() => {
    step();
    carouselOpacity.value = 1;
    carouselFadeTimer = window.setTimeout(() => {
      carouselFading.value = false;
      carouselFadeTimer = 0;
    }, 280);
  }, 280);
}

function goToPrev() {
  resetInactivityTimer();
  if (carouselMotion.value === "fade") {
    fadeTo(stepPrev);
    return;
  }
  stepPrev();
}

function goToNext() {
  resetInactivityTimer();
  if (carouselMotion.value === "fade") {
    fadeTo(stepNext);
    return;
  }
  stepNext();
}

const carouselEl = ref<HTMLElement | null>(null);
const dragX = ref(0);
const dragging = ref(false);
const settling = ref(false);
let swipeStartX = 0;
let swipeStartY = 0;
let swipeAxis: "h" | "v" | null = null;
let suppressClick = false;
let settleToken = 0;
let settleTimer = 0;
let settleDir: -1 | 0 | 1 = 0;

const SWIPE_START_PX = 10;
const SWIPE_COMMIT_PX = 48;
const SWIPE_MS = 340;

const carouselDragStyle = computed(() => {
  if (carouselMotion.value === "fade" || carouselFading.value) {
    return { opacity: carouselOpacity.value };
  }
  if (!dragX.value && !settling.value && !dragging.value) return undefined;
  return { transform: `translate3d(${dragX.value}px, 0, 0)` };
});

function clearSettleTimer() {
  if (!settleTimer) return;
  window.clearTimeout(settleTimer);
  settleTimer = 0;
}

function detachSwipeListeners() {
  window.removeEventListener("pointermove", onCarouselPointerMove);
  window.removeEventListener("pointerup", onCarouselPointerUp);
  window.removeEventListener("pointercancel", onCarouselPointerCancel);
}

function finishSettle(token: number) {
  if (token !== settleToken || isUnmounted) return;
  const dir = settleDir;
  settleToken += 1;
  settleDir = 0;
  clearSettleTimer();
  settling.value = false;
  dragX.value = 0;
  if (dir < 0) stepNext();
  else if (dir > 0) stepPrev();
}

function beginSettle(dir: -1 | 0 | 1, fromX: number) {
  if (carouselMotion.value !== "slide") {
    dragging.value = false;
    dragX.value = 0;
    settling.value = false;
    if (dir < 0) {
      if (carouselMotion.value === "fade") fadeTo(stepNext);
      else stepNext();
    } else if (dir > 0) {
      if (carouselMotion.value === "fade") fadeTo(stepPrev);
      else stepPrev();
    }
    return;
  }
  const width = carouselEl.value?.clientWidth ?? 0;
  const distance = Math.max(180, Math.round(width * 0.36));
  const token = ++settleToken;
  settleDir = dir;
  dragging.value = false;
  if (dir !== 0 && Math.abs(fromX) >= distance) {
    finishSettle(token);
    return;
  }
  settling.value = true;
  dragX.value = fromX;
  const target = dir < 0 ? -distance : dir > 0 ? distance : 0;
  // Let the finger position paint with the ease turned on, then glide
  // the rest of the way. A skipped frame must still finish the slide.
  window.setTimeout(() => {
    if (token !== settleToken) return;
    dragX.value = target;
    clearSettleTimer();
    settleTimer = window.setTimeout(() => finishSettle(token), SWIPE_MS + 50);
  }, 32);
}

function onCarouselPointerDown(e: PointerEvent) {
  if (!hasMultipleTemplates.value || e.button !== 0) return;
  if (settling.value) {
    settleToken += 1;
    clearSettleTimer();
    settling.value = false;
    dragX.value = 0;
    settleDir = 0;
  }
  swipeStartX = e.clientX;
  swipeStartY = e.clientY;
  swipeAxis = null;
  dragging.value = true;
  dragX.value = 0;
  window.addEventListener("pointermove", onCarouselPointerMove);
  window.addEventListener("pointerup", onCarouselPointerUp);
  window.addEventListener("pointercancel", onCarouselPointerCancel);
}

function onCarouselPointerMove(e: PointerEvent) {
  if (!dragging.value) return;
  const dx = e.clientX - swipeStartX;
  const dy = e.clientY - swipeStartY;
  if (!swipeAxis) {
    if (Math.abs(dx) < SWIPE_START_PX && Math.abs(dy) < SWIPE_START_PX) return;
    swipeAxis = Math.abs(dx) >= Math.abs(dy) ? "h" : "v";
  }
  if (swipeAxis !== "h") return;
  dragX.value = dx;
}

function onCarouselPointerUp(e: PointerEvent) {
  if (!dragging.value) return;
  detachSwipeListeners();
  const dx = e.clientX - swipeStartX;
  const swiped = swipeAxis === "h" && Math.abs(dx) >= SWIPE_COMMIT_PX;
  swipeAxis = null;
  dragging.value = false;
  if (!swiped) {
    if (dragX.value !== 0) beginSettle(0, dragX.value);
    return;
  }
  suppressClick = true;
  beginSettle(dx < 0 ? -1 : 1, dx);
}

function onCarouselPointerCancel() {
  if (!dragging.value) return;
  detachSwipeListeners();
  const x = dragX.value;
  swipeAxis = null;
  dragging.value = false;
  if (x !== 0) beginSettle(0, x);
  else dragX.value = 0;
}

function onCarouselTransitionEnd(e: TransitionEvent) {
  if (e.target !== carouselEl.value) return;
  if (e.propertyName !== "transform" || !settling.value) return;
  finishSettle(settleToken);
}

function onCarouselClickCapture(e: MouseEvent) {
  if (!suppressClick) return;
  suppressClick = false;
  e.preventDefault();
  e.stopPropagation();
}

function isEscapeKeyEvent(e: KeyboardEvent) {
  return (
    e.key === "Escape" ||
    e.code === "Escape" ||
    e.keyCode === 27 ||
    e.which === 27
  );
}

function onTemplateEscape(e: KeyboardEvent) {
  if (!isEscapeKeyEvent(e)) return;
  e.preventDefault();
  e.stopPropagation();
  if (showInactivityWarning.value) {
    cancelInactivityWarning();
    return;
  }
  goBack();
}

let unsubscribeEscapeHotkey: (() => void) | null = null;

function shootFromPortrait() {
  resetInactivityTimer();
  store.selectTemplate(currentTemplate.value);
  if (!store.paymentEnabled) paymentStore.grantSessionAccess();
  router.push("/camera");
}

function selectTemplate() {
  resetInactivityTimer();
  store.selectTemplate(currentTemplate.value);
  if (store.paymentEnabled) {
    paymentStore.clearSessionAccess();
    router.push("/bill-acceptor");
    return;
  }
  if (!paymentStore.hasGuestEmail) return;
  paymentStore.grantSessionAccess();
  router.push("/camera");
}

function goBack() {
  // Clear all timers before navigating
  resetInactivityTimer();
  router.push("/");
}

// Watch templates to reset index if out of bounds
watch(
  templates,
  (newTemplates) => {
    if (currentIndex.value >= newTemplates.length) {
      currentIndex.value = 0;
    }
  },
  { immediate: true },
);

onMounted(() => {
  resetInactivityTimer();
  if (newspaper.value) paperLive.value = true;

  window.addEventListener("keydown", onTemplateEscape, true);
  window.addEventListener("keypress", onTemplateEscape, true);
  unsubscribeEscapeHotkey =
    window.electronAPI?.onEscapeHotkey?.(() => {
      if (showInactivityWarning.value) {
        cancelInactivityWarning();
        return;
      }
      goBack();
    }) ?? null;

  // Track user interactions
  const events = ["click", "touchstart", "keydown", "mousemove"];
  events.forEach((event) => {
    const handler = resetInactivityTimer;
    eventListeners.push({ event, handler });
    document.addEventListener(event, handler, { passive: true });
  });
});

onUnmounted(() => {
  isUnmounted = true;
  clearCarouselFade();
  window.removeEventListener("keydown", onTemplateEscape, true);
  window.removeEventListener("keypress", onTemplateEscape, true);
  unsubscribeEscapeHotkey?.();
  unsubscribeEscapeHotkey = null;
  settleToken += 1;
  clearSettleTimer();
  detachSwipeListeners();
  // Clear all timers immediately
  if (inactivityTimer) {
    clearTimeout(inactivityTimer);
    inactivityTimer = null;
  }
  if (warningTimer) {
    clearTimeout(warningTimer);
    warningTimer = null;
  }
  if (countdownInterval) {
    clearInterval(countdownInterval);
    countdownInterval = null;
  }

  // Remove all event listeners
  eventListeners.forEach(({ event, handler }) => {
    document.removeEventListener(event, handler);
  });
  eventListeners = [];

  // Reset state
  showInactivityWarning.value = false;
  inactivityCountdown.value = WARNING_COUNTDOWN;
});
</script>

<template>
  <div
    class="template-screen"
    :class="{
      'template-screen--empty': templates.length === 0,
      'template-screen--paper': (newspaper || receipt || polaroid) && portrait,
      'kiosk-laid-out': laidOut,
      'polaroid-theme': kioskScreenId === 'polaroidTemplates',
    }"
  >
    <KioskDecor :screen-id="kioskScreenId" />
    <PortraitTemplateSelect
      v-if="newspaper && portrait"
      v-model="currentIndex"
      :templates="templates"
      :mirror="store.mirrorMode"
      :live="paperLive"
      @shoot="shootFromPortrait"
    />
    <ReceiptTemplateSelect
      v-else-if="receipt && portrait"
      v-model="currentIndex"
      :templates="templates"
      :mirror="store.mirrorMode"
      :live="paperLive"
      @shoot="shootFromPortrait"
    />
    <PolaroidTemplateSelect
      v-else-if="polaroid && portrait"
      v-model="currentIndex"
      :templates="templates"
      :mirror="store.mirrorMode"
    />
    <template v-else>
    <header class="template-header">
      <h1
        class="screen-title kiosk-title"
        :style="laidOut ? { ...boxStyle('title'), ...textStyle('title') } : undefined"
      >
        <template v-if="laidOut">{{ textOf("title").content }}</template>
        <template v-else-if="portrait">Choose Your Template</template>
        <template v-else>Choose Your<br />Template</template>
      </h1>
      <div
        v-if="templates.length > 0"
        class="template-indicator"
        role="tablist"
        :aria-label="`${templates.length} templates, ${currentIndex + 1} of ${templates.length} selected`"
        :style="laidOut ? boxStyle('dots') : undefined"
      >
        <span
          v-for="(t, i) in templates"
          :key="t.id"
          class="indicator-dot"
          :class="{ 'indicator-dot--active': i === currentIndex }"
        />
      </div>
    </header>
    <div class="template-content" :style="laidOut ? boxStyle('carousel') : undefined">
      <div v-if="templates.length === 0" class="template-empty">
        <p>No templates available.</p>
      </div>

      <div
        v-else
        ref="carouselEl"
        class="template-carousel"
        :class="{
          'single-template': !hasMultipleTemplates,
          'template-carousel--dragging': dragging,
          'template-carousel--settle': settling,
          'template-carousel--fade': carouselFading,
        }"
        :style="carouselDragStyle"
        @pointerdown="onCarouselPointerDown"
        @dragstart.prevent
        @transitionend="onCarouselTransitionEnd"
        @click.capture="onCarouselClickCapture"
      >
        <!-- Previous Template (Left) - Only show if multiple templates -->
        <div
          v-if="hasMultipleTemplates"
          class="template-preview template-side"
          @click="goToPrev"
        >
          <TemplatePreview :template="prevTemplate" size="full" />
          <p class="template-name">{{ prevTemplate.name }}</p>
        </div>

        <!-- Navigation Arrow Left - Only show if multiple templates -->
        <button
          v-if="hasMultipleTemplates"
          class="nav-arrow nav-arrow-left"
          @click="goToPrev"
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path d="M15 18l-6-6 6-6" />
          </svg>
        </button>

        <!-- Current Template (Center) -->
        <div class="template-preview template-center" @click="selectTemplate">
          <TemplatePreview
            :template="currentTemplate"
            size="full"
            :active="true"
          />
          <p class="template-name-center">{{ currentTemplate.name }}</p>
        </div>

        <!-- Navigation Arrow Right - Only show if multiple templates -->
        <button
          v-if="hasMultipleTemplates"
          class="nav-arrow nav-arrow-right"
          @click="goToNext"
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path d="M9 18l6-6-6-6" />
          </svg>
        </button>

        <!-- Next Template (Right) - Only show if multiple templates -->
        <div
          v-if="hasMultipleTemplates"
          class="template-preview template-side"
          @click="goToNext"
        >
          <TemplatePreview :template="nextTemplate" size="full" />
          <p class="template-name">{{ nextTemplate.name }}</p>
        </div>
      </div>
    </div>
    </template>

    <!-- Bottom action row — v2: Back (cream outline) bottom-left,
         Select (gold) bottom-right. -->
    <button
      v-if="!portrait"
      type="button"
      class="ghost-btn kiosk-action-btn tpl-back-btn"
      :style="buttonLook('backBtn')"
      @click="goBack"
    >
      <img
        v-if="buttonArt('backBtn')"
        :src="buttonArt('backBtn')"
        alt=""
        class="kiosk-btn-art"
      />
      <template v-else>{{ buttonLabel("backBtn", "Back") }}</template>
    </button>
    <GuestEmailField
      v-if="!store.paymentEnabled && !portrait && !receipt"
      class="tpl-email"
    />
    <button
      v-if="templates.length > 0 && !portrait"
      type="button"
      class="wood-btn kiosk-action-btn tpl-select-btn"
      :disabled="!store.paymentEnabled && !paymentStore.hasGuestEmail"
      :style="buttonLook('selectBtn')"
      @click="selectTemplate"
    >
      <img
        v-if="buttonArt('selectBtn')"
        :src="buttonArt('selectBtn')"
        alt=""
        class="kiosk-btn-art"
      />
      <template v-else>{{ buttonLabel("selectBtn", "Select") }}</template>
    </button>

    <!-- Inactivity Warning Modal -->
    <div
      v-if="showInactivityWarning && !((newspaper || receipt || polaroid) && portrait)"
      class="inactivity-modal-overlay"
      @click="cancelInactivityWarning"
    >
      <div class="inactivity-modal" @click.stop>
        <div class="modal-content">
          <h2 class="modal-title">⚠️ Inactivity Detected</h2>
          <p class="modal-message">
            The photobooth will return to the home page due to inactivity.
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
  </div>
</template>

<style scoped>
.template-screen {
  height: 100%;
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  /* Header pins to the top rail; the carousel centres in what's left
     (see .template-content). */
  justify-content: flex-start;
  /* Same rails every other screen uses: 2.5rem top (QR/Printing Done),
     7rem sides (every Back/Done button — clears the 150px corner
     ornaments), 9rem bottom to reserve the Back/Select action row
     (bottom:3rem + ~4.8rem button height). At the old uniform 5rem the
     heading and progress bars started at x=90px, i.e. underneath the
     corner ornament. */
  padding: 2.5rem 7rem 9rem;
  position: relative;
}

.kiosk-laid-out {
  padding: 0;
}

.kiosk-laid-out .template-header {
  display: contents;
}

.kiosk-laid-out .screen-title,
.kiosk-laid-out .template-indicator,
.kiosk-laid-out .template-content,
.kiosk-laid-out .tpl-back-btn,
.kiosk-laid-out .tpl-select-btn {
  position: absolute;
  margin: 0;
}

.kiosk-laid-out .screen-title {
  white-space: pre-wrap;
}

.kiosk-laid-out .template-content {
  flex: none;
  display: flex;
  min-height: 0;
}

.kiosk-laid-out .template-carousel {
  flex: 1;
}

.template-screen--empty {
  align-items: stretch;
  justify-content: flex-start;
}

.template-content {
  width: 100%;
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  justify-content: center;
  overflow: hidden;
}

.template-screen--empty .template-content {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
}

.template-empty {
  text-align: center;
  width: 100%;
}

.template-empty p {
  font-family: var(--font-display);
  font-size: 1.5rem;
  color: var(--color-brown);
  margin: 0;
}

/* v2: title top-left, progress bars top-right. */
.template-header {
  width: 100%;
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  margin-bottom: 1rem;
  gap: 1.5rem;
}

.template-indicator {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
  /* Optically centres the 16px bars on the title's first line box
     (2.5rem x 1.3 = 52px -> (52-16)/2 = 18px). */
  margin-top: 1.1rem;
}

/* Segmented progress bars (v2) — thin rounded bars, current one filled. */
.indicator-dot {
  width: 54px;
  height: 16px;
  box-shadow: 0 0 0 2px var(--color-brown-light) inset;
  border-radius: 4px;
  background: transparent;
  transition:
    background 0.2s ease,
    border-color 0.2s ease;
}

.indicator-dot--active {
  background: var(--color-brown-light);
}

/* Placement only — size and type come from .kiosk-action-btn so the
   Screen Editor preview stays pixel-identical. */
.tpl-email {
  position: absolute;
  left: 50%;
  bottom: 6.5rem;
  transform: translateX(-50%);
  z-index: 20;
}

.tpl-back-btn,
.tpl-select-btn {
  position: absolute;
  /* Inset past the 150px corner ornaments (which sit 20px from each
     corner, so occupy ~170px) so the buttons never overlap them. */
  bottom: 3rem;
  z-index: 10;
}

.tpl-back-btn {
  left: 7rem;
}

.tpl-select-btn {
  right: 7rem;
}

.screen-title {
  font-family: var(--font-display);
  /* App heading scale: QRScanView .qr-title 2.5rem/1.3,
     BillAcceptorView .pay-instruction 2.4rem/1.35. The line-height was
     dropped in an earlier commit, so this two-line title fell back to
     the body's 1.5 while every other heading sat at 1.3–1.35. */
  font-size: 2.5rem;
  font-weight: 700;
  line-height: 1.3;
  color: var(--color-brown-dark);
  text-align: left;
  margin: 0;
}

.template-carousel {
  display: flex;
  align-items: stretch;
  justify-content: center;
  gap: 1.5rem;
  width: 100%;
  height: 100%;
  min-height: 0;
  touch-action: pan-y;
  user-select: none;
}

.template-carousel--settle {
  transition: transform 0.34s cubic-bezier(0.22, 0.82, 0.24, 1);
}

.template-carousel--fade {
  transition: opacity 0.28s ease;
}

.template-carousel--dragging {
  cursor: grabbing;
  transition: none;
}

/* The picture sits on top of the row. Its image drag was swallowing the
   swipe, and touch-action does not inherit, so the finger on the photo
   never moved the carousel. Events fall through to the row instead. */
.template-carousel :deep(.template-preview-root) {
  pointer-events: none;
}

.template-carousel :deep(img) {
  -webkit-user-drag: none;
  user-select: none;
}

.template-carousel.single-template {
  gap: 0;
}

.template-preview {
  display: flex;
  flex-direction: column;
  align-items: center;
  min-width: 0;
  min-height: 0;
  cursor: pointer;
  touch-action: pan-y;
  transition: opacity 0.3s ease;
}

.template-preview :deep(.template-preview-root) {
  flex: 1 1 auto;
  min-height: 0;
}

.template-side {
  width: 18%;
  height: 72%;
  align-self: center;
  opacity: 0.5;
}

.template-side:hover {
  opacity: 0.7;
}

.template-center {
  flex: 1 1 44%;
  width: 42%;
  max-width: 48%;
  height: 100%;
}

.template-carousel.single-template .template-center {
  width: min(48%, 520px);
  max-width: 520px;
  flex: 0 1 auto;
}

.template-name {
  font-family: var(--font-display);
  font-size: 1rem;
  font-style: italic;
  color: var(--color-brown-light);
  margin-top: 0.75rem;
  text-align: center;
  flex-shrink: 0;
  touch-action: pan-y;
}

.template-name-center {
  font-family: var(--font-display);
  font-size: 1.5rem;
  font-weight: 700;
  color: var(--color-brown-dark);
  margin-top: 0.85rem;
  text-align: center;
  flex-shrink: 0;
  touch-action: pan-y;
}

/* Navigation Arrows */
.nav-arrow {
  flex-shrink: 0;
  align-self: center;
  min-width: 50px;
  min-height: 50px;
  width: 50px;
  height: 50px;
  border: none;
  background: transparent;
  color: var(--color-brown-light);
  cursor: pointer;
  transition: color 0.2s ease;
  touch-action: pan-y;
}

.nav-arrow:active {
  transform: scale(0.9);
  color: var(--color-brown-dark);
}

.nav-arrow svg {
  width: 100%;
  height: 100%;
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
  margin-bottom: 1.5rem;
  line-height: 1.5;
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
  flex-shrink: 0;
  white-space: nowrap;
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

/* One large template — newspaper and receipt layouts are tall. */
html[data-orientation="portrait"] .template-screen:not(.kiosk-laid-out) {
  padding: 1.35rem 1.25rem 1.35rem;
}

html[data-orientation="portrait"]
  .template-screen.template-screen--paper:not(.kiosk-laid-out) {
  padding-bottom: 0;
}

html[data-orientation="portrait"]
  .template-screen:not(.kiosk-laid-out)
  .template-header {
  flex-direction: column;
  align-items: center;
  text-align: center;
}

html[data-orientation="portrait"]
  .template-screen:not(.kiosk-laid-out)
  .screen-title {
  text-align: center;
}

html[data-orientation="portrait"]
  .template-screen:not(.kiosk-laid-out)
  .template-indicator {
  margin-top: 0;
}

html[data-orientation="portrait"]
  .template-screen:not(.kiosk-laid-out)
  .template-side {
  display: none;
}

html[data-orientation="portrait"]
  .template-screen:not(.kiosk-laid-out)
  .template-center,
html[data-orientation="portrait"]
  .template-screen:not(.kiosk-laid-out)
  .template-carousel.single-template
  .template-center {
  width: min(78%, 680px);
  max-width: 680px;
  flex: 1 1 auto;
  height: 100%;
}

html[data-orientation="portrait"]
  .template-screen:not(.kiosk-laid-out)
  .tpl-back-btn {
  left: 1.15rem;
  bottom: 1.15rem;
}

html[data-orientation="portrait"]
  .template-screen:not(.kiosk-laid-out)
  .tpl-select-btn {
  right: 1.15rem;
  bottom: 1.15rem;
}

</style>
