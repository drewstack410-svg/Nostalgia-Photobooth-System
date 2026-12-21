<script setup lang="ts">
import { onMounted, ref, onUnmounted, watch } from "vue";
import { useRouter } from "vue-router";
import {
  boothModeShort,
  useGalleryEventsStore,
} from "@/stores/galleryEvents";
import WelcomeStage from "@/components/WelcomeStage.vue";
import { useAdminAccess } from "@/composables/useAdminAccess";

/** Once per app launch — send operator to Gallery to Launch an event. */
const BOOT_EVENT_REDIRECT_KEY = "nostalgia-boot-event-redirected";

/** How long the live-event reminder banner stays on the title screen. */
const EVENT_BANNER_MS = 2000;

const router = useRouter();
const eventsStore = useGalleryEventsStore();
const { openAdminPinDialog } = useAdminAccess();

const bannerDismissed = ref(false);
let bannerAutoHideTimeout: ReturnType<typeof setTimeout> | null = null;

function clearBannerAutoHide() {
  if (bannerAutoHideTimeout) {
    clearTimeout(bannerAutoHideTimeout);
    bannerAutoHideTimeout = null;
  }
}

function endLaunchedEvent() {
  clearBannerAutoHide();
  eventsStore.stopActiveEvent();
  bannerDismissed.value = false;
}

function dismissEventBanner() {
  clearBannerAutoHide();
  bannerDismissed.value = true;
}

function scheduleBannerAutoHide() {
  clearBannerAutoHide();
  bannerDismissed.value = false;
  bannerAutoHideTimeout = setTimeout(() => {
    bannerDismissed.value = true;
    bannerAutoHideTimeout = null;
  }, EVENT_BANNER_MS);
}

watch(
  () => eventsStore.activeEvent?.id ?? null,
  (id) => {
    if (id) scheduleBannerAutoHide();
    else {
      clearBannerAutoHide();
      bannerDismissed.value = false;
    }
  },
  { immediate: true },
);

const badgeClickCount = ref(0);
const badgeClickTimeout = ref<ReturnType<typeof setTimeout> | null>(null);

function startPhotobooth() {
  router.push("/templates");
}

/**
 * Hidden admin gesture — three taps on the invisible badge within 2
 * seconds opens the admin PIN dialog. Pressing X on a keyboard does
 * the same from any booth screen.
 */
function handleBadgeClick() {
  badgeClickCount.value++;

  if (badgeClickTimeout.value) {
    clearTimeout(badgeClickTimeout.value);
  }

  if (badgeClickCount.value >= 3) {
    badgeClickCount.value = 0;
    openAdminPinDialog();
    return;
  }

  badgeClickTimeout.value = setTimeout(() => {
    badgeClickCount.value = 0;
  }, 2000);
}

function redirectToEventPageOnBoot() {
  let already = false;
  try {
    already = sessionStorage.getItem(BOOT_EVENT_REDIRECT_KEY) === "1";
  } catch {
    already = false;
  }
  if (already) return;
  try {
    sessionStorage.setItem(BOOT_EVENT_REDIRECT_KEY, "1");
  } catch {
    /* ignore */
  }
  // Operator picks a booth mode, then an event, then Launch.
  eventsStore.clearBoothMode();
  void router.replace({ path: "/admin", query: { tab: "gallery" } });
}

onMounted(() => {
  eventsStore.load();
  redirectToEventPageOnBoot();
});

onUnmounted(() => {
  if (badgeClickTimeout.value) {
    clearTimeout(badgeClickTimeout.value);
  }
  clearBannerAutoHide();
});
</script>

<template>
  <div class="title-screen">
    <WelcomeStage @start="startPhotobooth" />

    <div
      v-if="eventsStore.activeEvent && !bannerDismissed"
      class="event-launch-banner"
      role="status"
    >
      <span class="event-launch-banner__text">
        <span
          v-if="eventsStore.captureBoothMode"
          class="event-launch-banner__type"
        >{{ boothModeShort(eventsStore.captureBoothMode) }}</span>
        Live event:
        <strong>{{ eventsStore.activeEvent.name }}</strong>
        — new shots go here
      </span>
      <button
        type="button"
        class="event-launch-banner__end"
        @click="endLaunchedEvent"
      >
        End
      </button>
      <button
        type="button"
        class="event-launch-banner__close"
        aria-label="Hide reminder"
        title="Hide reminder"
        @click="dismissEventBanner"
      >
        ×
      </button>
    </div>

    <!-- Hidden admin tap zone (Top Right) — no visible icon at all, just an
         invisible 3-tap target that opens the PIN pad. -->
    <div
      class="admin-badge"
      role="presentation"
      aria-hidden="true"
      @click="handleBadgeClick"
    ></div>
  </div>
</template>

<style scoped>
.title-screen {
  height: 100%;
  width: 100%;
  position: relative;
  overflow: hidden;
}

.event-launch-banner {
  position: absolute;
  top: 1rem;
  left: 50%;
  transform: translateX(-50%);
  z-index: 20;
  display: flex;
  align-items: center;
  gap: 0.75rem;
  max-width: min(92vw, 36rem);
  padding: 0.55rem 0.75rem 0.55rem 1rem;
  border-radius: 999px;
  background: rgba(59, 42, 20, 0.92);
  color: #f4e6c3;
  box-shadow: 0 4px 18px rgba(0, 0, 0, 0.35);
  font-family: var(--font-display);
  font-size: 0.95rem;
}

.event-launch-banner__type {
  flex: 0 0 auto;
  margin-right: 0.35rem;
  padding: 0.12rem 0.45rem;
  border-radius: 999px;
  background: rgba(244, 230, 195, 0.18);
  letter-spacing: 0.04em;
  text-transform: uppercase;
  font-size: 0.72rem;
}

.event-launch-banner__text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.event-launch-banner__text strong {
  font-weight: 700;
  color: #fee2a0;
}

.event-launch-banner__end {
  flex: 0 0 auto;
  padding: 0.3rem 0.75rem;
  border: none;
  border-radius: 999px;
  background: #c2822e;
  color: #3b2a14;
  font-family: var(--font-display);
  font-weight: 700;
  font-size: 0.85rem;
  cursor: pointer;
}

.event-launch-banner__close {
  flex: 0 0 auto;
  width: 1.85rem;
  height: 1.85rem;
  margin: 0;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: rgba(244, 230, 195, 0.18);
  color: #f4e6c3;
  font-size: 1.25rem;
  font-weight: 700;
  line-height: 1;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.event-launch-banner__close:hover {
  background: rgba(244, 230, 195, 0.32);
}

.admin-badge {
  position: absolute;
  top: 1.5rem;
  right: 1.5rem;
  width: 48px;
  height: 48px;
  cursor: pointer;
  z-index: 15;
  opacity: 0;
}

@media (max-width: 1200px) {
  .admin-badge {
    width: 40px;
    height: 40px;
    top: 1rem;
    right: 1rem;
  }
}
</style>
