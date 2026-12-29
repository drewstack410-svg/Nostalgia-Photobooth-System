<script setup lang="ts">
import { defineAsyncComponent, h, ref, computed, onMounted, onUnmounted, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { applyBoothConfig, screenOrientation } from "@/lib/boothConfig";
import { useDashboardStore } from "@/stores/dashboard";
import { boothModeShort, useGalleryEventsStore } from "@/stores/galleryEvents";
import { usePhotoboothStore } from "@/stores/photobooth";
import UploadProgressOverlay from "@/components/UploadProgressOverlay.vue";

const TabLoading = {
  render: () => h("p", { class: "admin-tab-loading" }, "Loading…"),
};

function lazyTab(loader: () => Promise<unknown>) {
  return defineAsyncComponent({
    loader: loader as () => Promise<{ default: unknown }>,
    loadingComponent: TabLoading,
    delay: 0,
  });
}

type AdminTab = "settings" | "dashboard" | "gallery" | "screens" | "vouchers";

interface NavItem {
  id: AdminTab;
  label: string;
  hint: string;
  /** SVG path data, 24×24, stroked. */
  icon: string;
}

const NAV: NavItem[] = [
  {
    id: "dashboard",
    label: "Dashboard",
    hint: "Sales and pieces sold",
    icon: "M4 13h6V4H4zM14 20h6v-9h-6zM4 20h6v-3H4zM14 7h6V4h-6z",
  },
  {
    id: "gallery",
    label: "Gallery",
    hint: "Photos grouped by event",
    icon: "M4 6h16v12H4zM4 15l4.5-4.5L13 15l2.5-2.5L20 17M15.5 9.5h.01",
  },
  {
    id: "vouchers",
    label: "Vouchers",
    hint: "Codes guests redeem at payment",
    icon: "M4 7h16v3a2 2 0 0 0 0 4v3H4v-3a2 2 0 0 0 0-4zM10 7v10",
  },
  {
    id: "screens",
    label: "Screen Editor",
    hint: "Layouts for each guest screen",
    icon: "M4 5h16v11H4zM9 20h6M12 16v4",
  },
  {
    id: "settings",
    label: "Settings",
    hint: "Booth, look, and hardware",
    icon: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
  },
];

const navItem = computed(
  () => NAV.find((n) => n.id === activeTab.value) ?? NAV[0],
);

const SettingsView = lazyTab(() => import("./SettingsView.vue"));
const DashboardView = lazyTab(() => import("./DashboardView.vue"));
const GalleryView = lazyTab(() => import("./GalleryView.vue"));
const ScreenEditorView = lazyTab(() => import("./ScreenEditorView.vue"));
const VouchersView = lazyTab(() => import("./VouchersView.vue"));

const route = useRoute();
const router = useRouter();
const dashboardStore = useDashboardStore();
const eventsStore = useGalleryEventsStore();
eventsStore.load();

const now = ref(new Date());
let clockTimer: ReturnType<typeof setInterval> | undefined;
const clockLabel = computed(() =>
  now.value.toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }),
);

function tabFromQuery(raw: unknown): AdminTab {
  const t = String(raw || "");
  if (
    t === "settings" ||
    t === "dashboard" ||
    t === "gallery" ||
    t === "screens" ||
    t === "vouchers"
  ) {
    return t;
  }
  return "dashboard";
}

const activeTab = ref<AdminTab>(tabFromQuery(route.query.tab));
const isPortrait = computed(() => screenOrientation.value === "portrait");
const drawerOpen = ref(false);

function closeDrawer() {
  drawerOpen.value = false;
}

function toggleDrawer() {
  drawerOpen.value = !drawerOpen.value;
}

watch(
  () => route.query.tab,
  (tab) => {
    activeTab.value = tabFromQuery(tab);
  },
);

function setTab(tab: AdminTab) {
  activeTab.value = tab;
  closeDrawer();
  if (route.query.tab !== tab) {
    void router.replace({ query: { ...route.query, tab } });
  }
}

function goBack() {
  closeDrawer();
  router.push("/");
}

function onDrawerKey(e: KeyboardEvent) {
  if (e.key === "Escape" && drawerOpen.value) {
    e.preventDefault();
    closeDrawer();
  }
}

watch(isPortrait, (portrait) => {
  if (!portrait) closeDrawer();
});

onMounted(async () => {
  window.addEventListener("keydown", onDrawerKey);
  clockTimer = setInterval(() => (now.value = new Date()), 30_000);
  usePhotoboothStore();
  await applyBoothConfig();
  void dashboardStore.initFromPocketBase();
  activeTab.value = tabFromQuery(route.query.tab);
});

onUnmounted(() => {
  window.removeEventListener("keydown", onDrawerKey);
  clearInterval(clockTimer);
});
</script>

<template>
  <div class="admin-panel" :class="{ 'admin-panel--portrait': isPortrait }">
    <button
      v-if="isPortrait && drawerOpen"
      type="button"
      class="admin-backdrop"
      aria-label="Close menu"
      @click="closeDrawer"
    />
    <aside
      class="admin-sidebar"
      :class="{ 'admin-sidebar--open': drawerOpen }"
      :inert="isPortrait && !drawerOpen"
    >
      <div class="admin-brand">
        <span class="admin-brand__text">
          <span class="admin-brand__name">Nostalgia</span>
          <span class="admin-brand__sub">Admin</span>
        </span>
        <button
          v-if="isPortrait"
          type="button"
          class="admin-brand__close"
          aria-label="Close menu"
          @click="closeDrawer"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" stroke-linecap="round" />
          </svg>
        </button>
      </div>

      <nav class="admin-nav" aria-label="Admin sections">
        <button
          v-for="item in NAV"
          :key="item.id"
          type="button"
          class="admin-nav__item"
          :class="{ 'is-active': activeTab === item.id }"
          :aria-current="activeTab === item.id ? 'page' : undefined"
          @click="setTab(item.id)"
        >
          <svg
            class="admin-nav__icon"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path :d="item.icon" />
          </svg>
          <span class="admin-nav__label">{{ item.label }}</span>
        </button>
      </nav>

      <div class="admin-sidebar__foot">
        <button type="button" class="admin-nav__item admin-nav__item--back" @click="goBack">
          <svg
            class="admin-nav__icon"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M10 17l-5-5 5-5M5 12h11a4 4 0 0 1 4 4v3" />
          </svg>
          <span class="admin-nav__label">Back to booth</span>
        </button>
      </div>
    </aside>

    <main class="admin-main">
      <header class="admin-main__header">
        <button
          v-if="isPortrait"
          type="button"
          class="admin-burger"
          :aria-expanded="drawerOpen"
          :aria-label="drawerOpen ? 'Close menu' : 'Open menu'"
          @click="toggleDrawer"
        >
          <span class="admin-burger__bar" />
          <span class="admin-burger__bar" />
          <span class="admin-burger__bar" />
        </button>
        <div class="admin-main__titles">
          <h1 class="admin-main__title">{{ navItem.label }}</h1>
          <p class="admin-main__hint">{{ navItem.hint }}</p>
        </div>
        <div class="admin-main__end">
          <UploadProgressOverlay />
          <button
            v-if="eventsStore.activeEvent"
            type="button"
            class="admin-live"
            :title="`Live event: ${eventsStore.activeEvent.name}`"
            @click="setTab('gallery')"
          >
            <span class="admin-live__dot" aria-hidden="true" />
            <span class="admin-live__label">Live</span>
            <span class="admin-live__name">{{ eventsStore.activeEvent.name }}</span>
            <span v-if="eventsStore.captureBoothMode" class="admin-live__mode">
              {{ boothModeShort(eventsStore.captureBoothMode) }}
            </span>
          </button>
          <span class="admin-clock">{{ clockLabel }}</span>
        </div>
      </header>

      <DashboardView v-if="activeTab === 'dashboard'" />
      <SettingsView v-else-if="activeTab === 'settings'" />
      <GalleryView v-else-if="activeTab === 'gallery'" />
      <VouchersView v-else-if="activeTab === 'vouchers'" />
      <ScreenEditorView v-else-if="activeTab === 'screens'" />
    </main>
  </div>
</template>

<style scoped>
.admin-panel {
  height: 100%;
  display: flex;
  background: var(--color-cream, #f4ead5);
  overflow: hidden;
  position: relative;
}

/* Sidebar */
.admin-sidebar {
  flex-shrink: 0;
  width: 220px;
  display: flex;
  flex-direction: column;
  background: linear-gradient(180deg, var(--color-wood) 0%, var(--color-wood-dark) 100%);
  color: rgba(251, 242, 222, 0.78);
  box-shadow: inset -1px 0 0 rgba(0, 0, 0, 0.35);
}

.admin-brand {
  display: flex;
  align-items: center;
  gap: 0.7rem;
  padding: 1.1rem 1rem 1rem 1.25rem;
  border-bottom: 1px solid rgba(251, 242, 222, 0.12);
}

.admin-brand__text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  line-height: 1.1;
}

.admin-brand__name {
  font-family: var(--font-display);
  font-size: 1.2rem;
  font-style: italic;
  font-weight: 700;
  color: var(--color-cream);
}

.admin-brand__sub {
  margin-top: 0.15rem;
  font-family: var(--font-display);
  font-size: 0.68rem;
  font-weight: 700;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: var(--color-gold-light);
}

.admin-brand__close {
  flex: 0 0 auto;
  width: 34px;
  height: 34px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 1px solid rgba(251, 242, 222, 0.25);
  border-radius: 8px;
  background: transparent;
  color: var(--color-cream);
  cursor: pointer;
}

.admin-brand__close svg {
  width: 16px;
  height: 16px;
}

.admin-nav {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  padding: 0.9rem 0.65rem;
}

.admin-nav__item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 0.7rem;
  width: 100%;
  padding: 0.62rem 0.8rem;
  border: 0;
  border-radius: 9px;
  background: transparent;
  font-family: var(--font-display);
  font-size: 0.95rem;
  font-weight: 600;
  color: inherit;
  text-align: left;
  cursor: pointer;
  transition:
    background 0.15s ease,
    color 0.15s ease;
}

.admin-nav__item:hover {
  background: rgba(251, 242, 222, 0.08);
  color: var(--color-cream);
}

.admin-nav__item.is-active {
  background: var(--color-cream);
  color: var(--color-brown-dark);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.25);
}

.admin-nav__item.is-active::before {
  content: "";
  position: absolute;
  left: -0.65rem;
  top: 0.45rem;
  bottom: 0.45rem;
  width: 4px;
  border-radius: 0 4px 4px 0;
  background: var(--color-gold);
}

.admin-nav__item.is-active .admin-nav__icon {
  color: var(--color-sepia);
}

.admin-nav__icon {
  flex: 0 0 auto;
  width: 20px;
  height: 20px;
}

.admin-nav__label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.admin-sidebar__foot {
  padding: 0.65rem;
  border-top: 1px solid rgba(251, 242, 222, 0.12);
}

.admin-nav__item--back {
  border: 1px solid rgba(251, 242, 222, 0.22);
}

/* Navbar */
.admin-main {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow: hidden;
}

.admin-main__header {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 0.85rem;
  min-height: 64px;
  box-sizing: border-box;
  padding: 0.65rem 1.25rem;
  background: var(--color-cream);
  border-bottom: 1px solid var(--color-brown-light);
  box-shadow: 0 1px 0 rgba(255, 255, 255, 0.6) inset;
}

.admin-main__titles {
  flex: 1;
  min-width: 0;
}

.admin-main__title {
  margin: 0;
  font-family: var(--font-display);
  font-size: 1.4rem;
  font-weight: 700;
  line-height: 1.15;
  color: var(--color-brown-dark);
}

.admin-main__hint {
  margin: 0.1rem 0 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--font-body);
  font-size: 0.9rem;
  color: var(--color-brown);
}

.admin-main__end {
  flex: 0 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 0.75rem;
}

.admin-live {
  min-width: 0;
  max-width: 22rem;
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  padding: 0.35rem 0.75rem 0.35rem 0.6rem;
  border: 1px solid rgba(79, 122, 58, 0.45);
  border-radius: 999px;
  background: rgba(79, 122, 58, 0.1);
  font-family: var(--font-display);
  font-size: 0.82rem;
  color: var(--color-brown-dark);
  cursor: pointer;
}

.admin-live:hover {
  background: rgba(79, 122, 58, 0.18);
}

.admin-live__dot {
  flex: 0 0 auto;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #4f7a3a;
  box-shadow: 0 0 0 0 rgba(79, 122, 58, 0.5);
  animation: admin-live-pulse 1.8s ease-out infinite;
}

@keyframes admin-live-pulse {
  70% {
    box-shadow: 0 0 0 7px rgba(79, 122, 58, 0);
  }
  100% {
    box-shadow: 0 0 0 0 rgba(79, 122, 58, 0);
  }
}

.admin-live__label {
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  font-size: 0.7rem;
  color: #3d6129;
}

.admin-live__name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
}

.admin-live__mode {
  flex: 0 0 auto;
  padding: 0.05rem 0.4rem;
  border-radius: 999px;
  background: rgba(61, 43, 31, 0.1);
  font-family: var(--font-body);
  font-size: 0.75rem;
  font-weight: 700;
}

.admin-clock {
  flex: 0 0 auto;
  font-family: var(--font-body);
  font-size: 0.9rem;
  font-weight: 600;
  color: var(--color-brown);
  white-space: nowrap;
}

.admin-burger {
  display: none;
  flex-shrink: 0;
  width: 2.75rem;
  height: 2.75rem;
  padding: 0;
  border: 1px solid var(--color-brown-light);
  border-radius: 10px;
  background: #fff;
  color: var(--color-brown-dark);
  cursor: pointer;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5px;
}

.admin-burger__bar {
  display: block;
  width: 1.15rem;
  height: 2px;
  border-radius: 2px;
  background: currentColor;
}

.admin-backdrop {
  position: absolute;
  inset: 0;
  z-index: 30;
  border: 0;
  padding: 0;
  background: rgba(42, 28, 20, 0.45);
  cursor: pointer;
}

html[data-orientation="portrait"] .admin-burger {
  display: inline-flex;
}

html[data-orientation="portrait"] .admin-sidebar {
  position: absolute;
  z-index: 40;
  top: 0;
  bottom: 0;
  left: 0;
  width: min(280px, 82vw);
  transform: translateX(-105%);
  transition: transform 0.22s ease;
  box-shadow: none;
}

html[data-orientation="portrait"] .admin-sidebar--open {
  transform: translateX(0);
  box-shadow: 8px 0 28px rgba(61, 43, 31, 0.35);
}

html[data-orientation="portrait"] .admin-main__header {
  padding: 0.6rem 1rem;
}

/* Narrow: keep the title; the live chip shrinks to a dot + name. */
@media (max-width: 640px) {
  .admin-clock,
  .admin-live__mode,
  .admin-live__label {
    display: none;
  }

  .admin-live {
    max-width: 9rem;
  }

  .admin-main__hint {
    font-size: 0.82rem;
  }
}

.admin-main > :not(.admin-main__header) {
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.admin-tab-loading {
  margin: 2rem 1.25rem;
  font-family: var(--font-display);
  font-size: 1.1rem;
  color: var(--color-brown);
}
</style>
