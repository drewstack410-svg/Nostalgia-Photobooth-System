<script setup lang="ts">
import { onMounted, onUnmounted, computed, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { usePhotoboothStore } from "@/stores/photobooth";
import { useGalleryEventsStore } from "@/stores/galleryEvents";
import {
  orientationFromViewport,
  screenOrientation,
} from "@/lib/boothConfig";
import { checkPocketBaseConnection } from "@/lib/pocketbase";
import { checkR2Connection } from "@/services/r2";
import {
  getUploadQueueStatus,
  startUploadQueueWatcher,
  syncCompletedBoothSessions,
} from "@/services/uploadQueue";
import {
  initializeBoothCloud,
  queueBoothUploadStatus,
  syncBoothEvents,
} from "@/services/boothCloud";
import { useCustomFonts } from "@/composables/useCustomFonts";
import VintageTheme from "@/components/VintageTheme.vue";
import ConfirmDialog from "@/components/ConfirmDialog.vue";
import GlobalOnScreenKeyboard from "@/components/GlobalOnScreenKeyboard.vue";
import AdminPinDialog from "@/components/AdminPinDialog.vue";
import { useAdminAccess } from "@/composables/useAdminAccess";

const route = useRoute();
const router = useRouter();
const store = usePhotoboothStore();
const galleryEvents = useGalleryEventsStore();
const { showPinModal, openAdminPinDialog } = useAdminAccess();

/**
 * True when THIS screen renders its own full-bleed background media.
 *
 * The client's background videos already contain the wooden frame, the
 * corner ornaments and the cream paper. Drawing the app's own chrome as
 * well produced the doubled border they reported ("may naiwan padin
 * border kaya nag doble") — two wooden frames and two sets of
 * ornaments, one inside the other.
 *
 * This previously only considered the TITLE screen with a CUSTOM upload,
 * so the payment screen — and both screens once the supplied videos
 * became the defaults — kept drawing the app's frame underneath.
 */
const GUEST_FLOW_ROUTES = [
  "title",
  "templates",
  "bill-acceptor",
  "camera",
  "polaroid-choose",
  "printing",
  "qr",
];
/** A guest page of the Polaroid flow: black behind it, including mid-fade. */
// A gallery reprint names its own booth on the route (see BoothFlowPages).
const polaroidBooth = computed(() =>
  route.query.booth
    ? route.query.booth === "polaroid"
    : galleryEvents.captureBoothMode === "polaroid",
);

const polaroidFlowPage = computed(
  () =>
    polaroidBooth.value &&
    GUEST_FLOW_ROUTES.includes(String(route.name || "")),
);

const newspaperBooth = computed(() =>
  route.query.booth
    ? route.query.booth === "newspaper"
    : galleryEvents.captureBoothMode === "newspaper",
);

const screenHasOwnBackground = computed(() => {
  const name = String(route.name || "");
  const polaroid = polaroidBooth.value;
  const newspaper = newspaperBooth.value;
  const kioskMap: Record<
    string,
    | "templates"
    | "payment"
    | "camera"
    | "polaroid"
    | "printing"
    | "qr"
    | "polaroidTemplates"
    | "polaroidPayment"
    | "polaroidChoose"
    | "polaroidPrinting"
    | "polaroidQr"
    | "newspaperTemplates"
    | "newspaperPayment"
    | "newspaperCamera"
    | "newspaperPrinting"
    | "newspaperQr"
  > = {
    templates: polaroid
      ? "polaroidTemplates"
      : newspaper
        ? "newspaperTemplates"
        : "templates",
    "bill-acceptor": polaroid
      ? "polaroidPayment"
      : newspaper
        ? "newspaperPayment"
        : "payment",
    camera: polaroid
      ? "polaroid"
      : newspaper
        ? "newspaperCamera"
        : "camera",
    "polaroid-choose": "polaroidChoose",
    printing: polaroid
      ? "polaroidPrinting"
      : newspaper
        ? "newspaperPrinting"
        : "printing",
    qr: polaroid ? "polaroidQr" : newspaper ? "newspaperQr" : "qr",
  };
  const kiosk = kioskMap[name];
  // Polaroid screens are black by default and never wear the booth frame.
  if (polaroidFlowPage.value) return true;
  if (kiosk) {
    const layout = store.kioskLayoutOf(kiosk);
    if (!layout) return false;
    if (layout.backgroundFill === "theme") return false;
    if (layout.backgroundFill === "color") return true;
    if (
      kiosk === "payment" ||
      kiosk === "polaroidPayment" ||
      kiosk === "newspaperPayment"
    ) {
      return store.hasLoadedPaymentBackground || store.kioskHasCustomBackground(kiosk);
    }
    return (
      store.kioskHasCustomBackground(kiosk) || store.hasLoadedTitleBackground
    );
  }
  return (
    (route.name === "title" &&
      (store.welcomeBackgroundFill === "color" ||
        (store.welcomeBackgroundFill === "media" &&
          store.hasLoadedTitleBackground))) ||
    (route.name === "bill-acceptor" && store.hasLoadedPaymentBackground)
  );
});

const isAdmin = computed(() => route.name === "admin");

const liveShowFrame = computed(
  () => !isAdmin.value && !screenHasOwnBackground.value,
);

const liveHideWoodenFrame = computed(
  () => isAdmin.value || screenHasOwnBackground.value,
);

const liveShowVintageBg = computed(() => !screenHasOwnBackground.value);

// Decorative CSS film strips only return when a title background isn't available.
const liveShowFilmRoll = computed(() => {
  if (route.name !== "title") return false;
  if (galleryEvents.captureBoothMode === "polaroid") return false;
  const fill = store.welcomeBackgroundFill;
  if (fill === "color") return false;
  if (fill === "theme") return true;
  return !store.effectiveTitleBackgroundUrl;
});

const liveFilmRollVariant = computed<"home" | "payment">(() =>
  route.name === "bill-acceptor" ? "payment" : "home",
);

const frozenChrome = ref<{
  showFrame: boolean;
  hideWoodenFrame: boolean;
  showVintageBg: boolean;
  showFilmRoll: boolean;
  filmRollVariant: "home" | "payment";
} | null>(null);

const showFrame = computed(
  () => frozenChrome.value?.showFrame ?? liveShowFrame.value,
);
const hideWoodenFrame = computed(
  () => frozenChrome.value?.hideWoodenFrame ?? liveHideWoodenFrame.value,
);
const showVintageBg = computed(
  () => frozenChrome.value?.showVintageBg ?? liveShowVintageBg.value,
);
const showFilmRoll = computed(
  () => frozenChrome.value?.showFilmRoll ?? liveShowFilmRoll.value,
);
const filmRollVariant = computed<"home" | "payment">(
  () => frozenChrome.value?.filmRollVariant ?? liveFilmRollVariant.value,
);

function releaseOutgoingChrome() {
  frozenChrome.value = null;
}

router.beforeEach((to, from) => {
  if (to.name === "admin" || from.name === "admin") return true;
  if (!from.name || to.name === from.name) return true;
  frozenChrome.value = {
    showFrame: liveShowFrame.value,
    hideWoodenFrame: liveHideWoodenFrame.value,
    showVintageBg: liveShowVintageBg.value,
    showFilmRoll: liveShowFilmRoll.value,
    filmRollVariant: liveFilmRollVariant.value,
  };
  return true;
});

useCustomFonts();

watch(
  screenOrientation,
  (orientation) => {
    document.documentElement.dataset.orientation = orientation;
  },
  { immediate: true },
);

/**
 * Portrait when the window is taller than it is wide. Switching writes the
 * layout that was on screen into its own key, then loads the other shape.
 */
function syncOrientationToScreen() {
  const next = orientationFromViewport();
  if (next === screenOrientation.value) return;
  store.flushScreenLayouts();
  screenOrientation.value = next;
  store.reloadScreenLayouts();
}

syncOrientationToScreen();

function onViewportChange() {
  syncOrientationToScreen();
}

function isTypingTarget(el: EventTarget | null) {
  if (!el || !(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    el.isContentEditable
  );
}

/** Debounce so keydown + main-process IPC don't toggle twice. */
let lastFToggleAt = 0;
function toggleWindowedFromHotkey() {
  if (isTypingTarget(document.activeElement)) return;
  const now = Date.now();
  if (now - lastFToggleAt < 250) return;
  lastFToggleAt = now;
  void window.electronAPI?.toggleWindowed?.();
}

/**
 * F shows the Windows title-bar controls (exit kiosk / fullscreen).
 * Main also forwards F via IPC when kiosk swallows the key.
 */
function onGlobalHotkey(e: KeyboardEvent) {
  if (isTypingTarget(e.target)) return;
  if (e.key === "f" || e.key === "F") {
    e.preventDefault();
    toggleWindowedFromHotkey();
  }
}

const isBoothModePicker = computed(
  () =>
    route.name === "admin" &&
    route.query.tab === "gallery" &&
    !galleryEvents.selectedBoothMode,
);

/** Debounce so keydown + keypress + main-process IPC don't open twice. */
let lastXHotkeyAt = 0;
function requestAdminFromXHotkey() {
  if (showPinModal.value) return;
  if (route.name === "admin" && !isBoothModePicker.value) return;
  if (isTypingTarget(document.activeElement)) return;
  const now = Date.now();
  if (now - lastXHotkeyAt < 250) return;
  lastXHotkeyAt = now;
  openAdminPinDialog();
}

/**
 * X on a physical or on-screen keyboard opens the admin PIN dialog.
 * Windows Touch Keyboard often delivers the click as keypress/`char`.
 */
function onAdminXHotkey(e: KeyboardEvent) {
  if (showPinModal.value) return;
  if (e.key !== "x" && e.key !== "X") return;
  if (isTypingTarget(e.target) || isTypingTarget(document.activeElement)) return;
  e.preventDefault();
  requestAdminFromXHotkey();
}

let unsubscribeFHotkey: (() => void) | null = null;
let unsubscribeXHotkey: (() => void) | null = null;
let portraitMedia: MediaQueryList | null = null;
let boothCloudRetryTimer: ReturnType<typeof setInterval> | null = null;

onMounted(async () => {
  window.addEventListener("keydown", onGlobalHotkey);
  window.addEventListener("keydown", onAdminXHotkey, true);
  window.addEventListener("keypress", onAdminXHotkey, true);
  window.addEventListener("resize", onViewportChange);
  portraitMedia = window.matchMedia("(orientation: portrait)");
  portraitMedia.addEventListener("change", onViewportChange);
  syncOrientationToScreen();
  unsubscribeFHotkey = window.electronAPI?.onFHotkey?.(toggleWindowedFromHotkey) ?? null;
  unsubscribeXHotkey = window.electronAPI?.onXHotkey?.(requestAdminFromXHotkey) ?? null;
  void initializeBoothCloud().then((cloud) => {
    if (!cloud.initialized) return;
    queueBoothUploadStatus(getUploadQueueStatus());
    void syncBoothEvents(galleryEvents.events).catch((error) => {
      console.warn("[Booth] Could not save events to Firebase:", error);
    });
  });
  boothCloudRetryTimer = setInterval(() => {
    void initializeBoothCloud().then((cloud) => {
      if (!cloud.initialized) return;
      if (boothCloudRetryTimer) {
        clearInterval(boothCloudRetryTimer);
        boothCloudRetryTimer = null;
      }
      queueBoothUploadStatus(getUploadQueueStatus());
      void syncBoothEvents(galleryEvents.events).catch((error) => {
        console.warn("[Booth] Could not save events to Firebase:", error);
      });
    });
  }, 15000);
  watch(
    () => galleryEvents.events,
    (events) => {
      void syncBoothEvents(events).catch((error) => {
        console.warn("[Booth] Could not save events to Firebase:", error);
      });
    },
    { deep: true },
  );
  store.reloadScreenLayouts();
  // Fire-and-forget so a down PocketBase never delays the title screen.
  void checkPocketBaseConnection();
  void checkR2Connection();
  startUploadQueueWatcher();
  // Templates next: they come off disk now (localStorage could not hold
  // them), and this must land before the operator can reach /templates.
  await store.hydrateTemplatesFromDisk();
  store.loadRecentStrips();
  await store.loadSavedPhotos();
  void syncCompletedBoothSessions();
  await store.loadTitleBackgroundFromDisk();
  if (typeof store.loadPolaroidTitleBackgroundFromDisk === "function") {
    await store.loadPolaroidTitleBackgroundFromDisk();
  }
  await store.loadPaymentBackgroundFromDisk();
  if (typeof store.loadKioskBackgroundsFromDisk === "function") {
    await store.loadKioskBackgroundsFromDisk();
  }
  await store.loadFilterOverlayMediaFromDisk();
  await store.loadFilterLuts();
});

onUnmounted(() => {
  window.removeEventListener("keydown", onGlobalHotkey);
  window.removeEventListener("keydown", onAdminXHotkey, true);
  window.removeEventListener("keypress", onAdminXHotkey, true);
  window.removeEventListener("resize", onViewportChange);
  portraitMedia?.removeEventListener("change", onViewportChange);
  portraitMedia = null;
  unsubscribeFHotkey?.();
  unsubscribeFHotkey = null;
  unsubscribeXHotkey?.();
  unsubscribeXHotkey = null;
  if (boothCloudRetryTimer) {
    clearInterval(boothCloudRetryTimer);
    boothCloudRetryTimer = null;
  }
});
</script>

<template>
  <VintageTheme
    :show-frame="showFrame"
    :hide-wooden-frame="hideWoodenFrame"
    :show-vintage-bg="showVintageBg"
    :show-film-roll="showFilmRoll"
    :film-roll-variant="filmRollVariant"
    :dark="polaroidFlowPage"
  >
    <div class="kiosk-stage">
      <RouterView v-slot="{ Component }">
        <transition
          :name="isAdmin ? '' : 'page'"
          :mode="isAdmin ? undefined : 'out-in'"
          @after-leave="releaseOutgoingChrome"
          @after-enter="releaseOutgoingChrome"
        >
          <!-- Keyed by route: most guest pages share BoothFlowPages, and
               without a key Vue swaps them with no transition. -->
          <component :is="Component" :key="String(route.name)" />
        </transition>
      </RouterView>
    </div>
  </VintageTheme>
  <ConfirmDialog />
  <AdminPinDialog />
  <GlobalOnScreenKeyboard />
</template>

<style scoped>
/* The scrollwork and frame line stay behind the screen. The stage is
   transparent, so the ornaments still show in the empty corners. */
.kiosk-stage {
  position: relative;
  z-index: 30;
  height: 100%;
  width: 100%;
}

/* Fade only — scaling the page left a gap around the static inner
   border, so the cream line sat on the film strip / wood. */
:deep(.page-enter-active),
:deep(.page-leave-active) {
  position: relative;
  z-index: 1;
  transition: opacity 0.4s ease-in-out;
}

/* A fading page takes no more taps. */
:deep(.page-leave-active) {
  pointer-events: none;
}

:deep(.page-enter-from),
:deep(.page-leave-to) {
  opacity: 0;
}
</style>
