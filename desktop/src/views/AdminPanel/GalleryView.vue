<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed, watch, nextTick } from "vue";
import { useRouter } from "vue-router";
import { usePhotoboothStore } from "@/stores/photobooth";
import type { MediaUploadStatus } from "@/stores/photobooth";
import { useDashboardStore } from "@/stores/dashboard";
import {
  BOOTH_MODES,
  boothModeLabel,
  boothModeShort,
  isBoothMode,
  useGalleryEventsStore,
  type BoothMode,
} from "@/stores/galleryEvents";
import AdminFormModal from "@/components/AdminFormModal.vue";
import { confirmDelete } from "@/composables/useConfirmDialog";
import QRCode from "qrcode";
import { makePreviewDataUrl } from "@/utils/imagePreview";
import { printCropSiblingPath } from "@/utils/gallerySession";
import {
  cropBarPercentForTemplate,
  cropDataUrlToHighlightedView,
} from "@/utils/viewfinderCrop";
import {
  jobForSession,
  onUploadQueueChange,
  pendingUploadCount,
  retryPendingUploads,
  retrySessionUpload,
  retryUploadFromFolder,
  type CloudReadyReason,
} from "@/services/uploadQueue";
import { composeStripVideo, type StripSlot } from "@/utils/composeStripVideo";
import { cellCaptureIndex, templateShotCount } from "@/utils/photoLayoutFile";
import { isPlayableMp4, remuxToGuestMp4 } from "@/utils/guestMp4";
import { mediaUrlToBytes, objectUrlFromBlob, revokeMediaUrl } from "@/utils/mediaBytes";

interface GalleryPhoto {
  id: string;
  src: string;
  name: string;
  timestamp: Date;
  path?: string;
  isLocal?: boolean;
  // Session metadata (present for "session"-view photos that came
  // from recent strips). Needed to rebuild the templated print for
  // a real reprint. "saved"-view raw files won't have these.
  sessionId?: string;
  templateId?: string;
  /** Photobooth product this sitting was shot as. */
  boothMode?: BoothMode;
  sessionIndex?: number;
  /** True for the finished templated print (frame applied), shown
   *  alongside the individual captures. */
  isComposite?: boolean;
  /** Unfiltered local copy — admin gallery only, never uploaded. */
  isOriginal?: boolean;
  /**
   * The public gallery link this session's QR encodes. It was already
   * stamped onto every recent-strip entry by PrintingView but discarded
   * when mapping into the view, so staff had no way to re-show a QR the
   * guest missed.
   */
  shareUrl?: string;
  uploadStatus?: MediaUploadStatus;
}

/** One card in the browse grid — cover thumb + all shots in the session. */
interface GallerySessionCard {
  key: string;
  label: string;
  timestamp: Date;
  photos: GalleryPhoto[];
  thumb: GalleryPhoto;
  count: number;
  /** Enclose, newspaper, receipt, or polaroid — when known. */
  boothMode?: BoothMode;
}

const router = useRouter();
const store = usePhotoboothStore();
const dashboardStore = useDashboardStore();
const eventsStore = useGalleryEventsStore();
const savedPhotos = ref<GalleryPhoto[]>([]);
/** Disk session files that never made it into localStorage (quota / R2 retry). */
const diskSessionPhotos = ref<GalleryPhoto[]>([]);
const localPreviewByPath = ref<Record<string, string>>({});
const isLoading = ref(false);
/** Shown when hydrate / thumbs / listing stall or finish slowly. */
const perfNotice = ref("");
let perfNoticeClearTimer: ReturnType<typeof setTimeout> | null = null;
const selectedPhoto = ref<GalleryPhoto | null>(null);
/** Browse mode: open session dialog (photos listed inside). */
const selectedSession = ref<GallerySessionCard | null>(null);
const viewMode = ref<"session" | "saved">("session");
/** When set, checkboxes are shown and user can select photos for reprint or delete */
const selectionMode = ref<"reprint" | "delete" | "add-to-event" | "remove-from-event" | null>(null);
const selectedIds = ref<Set<string>>(new Set());
/** Confirmation modal: 'reprint' | 'delete' | null */
const confirmAction = ref<"reprint" | "delete" | null>(null);
/** Number of reprint copies to make (when confirmAction === 'reprint') */
const reprintCount = ref(1);

const showEventForm = ref(false);
const editingEventId = ref<string | null>(null);
const eventFormName = ref("");
const eventFormDate = ref("");
const eventFormDescription = ref("");
const eventFormError = ref("");
const confirmDeleteEvent = ref(false);

const isElectron = computed(() => !!window.electronAPI);
const selectedCount = computed(() => selectedIds.value.size);
const hasSelection = computed(() => selectedCount.value > 0);

function looksLikeOriginalFile(nameOrPath?: string): boolean {
  return /-original\.(jpe?g|png)$/i.test(nameOrPath || "");
}

function normalizePath(filePath?: string): string {
  return (filePath || "").replace(/\\/g, "/").toLowerCase();
}

/** Match Electron main's session folder naming for Events/<name>/…. */
function sanitizeEventFolderName(name: string): string {
  const cleaned = String(name || "")
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "")
    .replace(/\s+/g, " ")
    .replace(/[. ]+$/g, "")
    .slice(0, 60);
  return cleaned || "Event";
}

/**
 * A photo belongs to an event if it was tagged in photoIds OR it was
 * saved under that event's disk folder (Events/<name>/…). Disk is the
 * durable index — photoIds alone disappear when recentStrips rotate.
 */
interface EventMatcher {
  id: string;
  ids: Set<string>;
  folder: string;
}

/** Built once per event edit — Set lookups, not photoIds.includes on every row. */
const eventMatchers = computed((): EventMatcher[] =>
  eventsStore.events.map((event) => ({
    id: event.id,
    ids: new Set(event.photoIds),
    folder: sanitizeEventFolderName(event.name).toLowerCase(),
  })),
);

function photoMatchesMatcher(photo: GalleryPhoto, matcher: EventMatcher): boolean {
  if (matcher.ids.has(photo.id)) return true;
  if (photo.path && matcher.ids.has(photo.path)) return true;
  if (!matcher.folder) return false;
  const norm = normalizePath(photo.path);
  if (!norm) return false;
  return (
    norm.includes(`/events/${matcher.folder}/`) ||
    norm.startsWith(`events/${matcher.folder}/`)
  );
}

function photoBelongsToEvent(
  photo: GalleryPhoto,
  event: { id: string; name: string; photoIds: string[] },
): boolean {
  const matcher =
    eventMatchers.value.find((m) => m.id === event.id) ??
    ({
      id: event.id,
      ids: new Set(event.photoIds),
      folder: sanitizeEventFolderName(event.name).toLowerCase(),
    } satisfies EventMatcher);
  return photoMatchesMatcher(photo, matcher);
}

function fileNameOf(filePath?: string): string {
  return normalizePath(filePath).split("/").pop() || "";
}

function isSessionDiskFile(filePath?: string): boolean {
  return /\/session \d+\//i.test(normalizePath(filePath));
}

function isPrintCropName(name: string): boolean {
  return /photo-\d+-print\.(jpe?g|png)$/i.test(name);
}

function sessionIndexFromName(name: string): number {
  const m = name.match(/photo-(\d+)/i);
  return m ? Number(m[1]) - 1 : 0;
}

function sortSessionPhotos(a: GalleryPhoto, b: GalleryPhoto): number {
  const at = new Date(a.timestamp).getTime();
  const bt = new Date(b.timestamp).getTime();
  if (at !== bt) return bt - at;
  if (a.isComposite !== b.isComposite) return a.isComposite ? 1 : -1;
  const ai = a.sessionIndex ?? 0;
  const bi = b.sessionIndex ?? 0;
  if (ai !== bi) return ai - bi;
  if (a.isOriginal !== b.isOriginal) return a.isOriginal ? 1 : -1;
  return 0;
}

function localDateKey(date: Date | string | undefined): string {
  const d = date instanceof Date ? date : date ? new Date(date) : new Date(NaN);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function formatDateKey(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  if (!y || !m || !d) return key;
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium" }).format(
    new Date(y, m - 1, d),
  );
}

function sessionNumberFromPath(filePath?: string): number | null {
  const m = sessionFolderOf(filePath).match(/\/session (\d+)$/i);
  return m ? Number(m[1]) : null;
}

function photoSessionKey(photo: GalleryPhoto): string {
  const folder = sessionFolderOf(photo.path);
  const folderMatch = folder.match(
    /((?:events\/[^/]+\/)?\d{2}-\d{2}-\d{2}\/session \d+)$/i,
  );
  if (folderMatch) return `folder:${folderMatch[1].toLowerCase()}`;
  if (photo.sessionId) return `id:${photo.sessionId}`;
  return `item:${photo.id}`;
}

function photoSessionLabel(photo: GalleryPhoto, includeDate: boolean): string {
  const n = sessionNumberFromPath(photo.path);
  const sessionPart = n != null ? `Session ${n}` : photo.sessionId ? "Session" : "Other";
  if (!includeDate) return sessionPart;
  const date = formatDateKey(localDateKey(photo.timestamp));
  return `${date} · ${sessionPart}`;
}

const filterDate = ref("");
const filterSession = ref("");

const allPhotos = computed(() => {
  if (viewMode.value === "session") {
    const used = new Set<string>();
    const fromStrips: GalleryPhoto[] = store.recentStrips.map((p) => {
      const key = normalizePath(p.path);
      if (key) used.add(key);
      return {
        id: p.id,
        src: p.dataUrl || "",
        name: p.isComposite
          ? "Printed strip"
          : p.isOriginal
            ? `Original photo ${(p.sessionIndex ?? 0) + 1}`
            : `Photo ${(p.sessionIndex ?? 0) + 1}`,
        timestamp: p.timestamp,
        path: p.path,
        isLocal: true,
        sessionId: p.sessionId,
        templateId: p.templateId,
        boothMode: isBoothMode(p.boothMode) ? p.boothMode : undefined,
        sessionIndex: p.sessionIndex,
        isComposite: p.isComposite,
        isOriginal: p.isOriginal,
        shareUrl:
          p.shareableUrl || p.cloudinaryUrl || p.cloudinaryPhotos?.[0]?.url || "",
        uploadStatus: p.isOriginal ? undefined : p.uploadStatus,
      };
    });
    const extras = diskSessionPhotos.value.filter((p) => {
      const key = normalizePath(p.path);
      return key && !used.has(key);
    });
    return fromStrips.concat(extras).sort(sortSessionPhotos);
  }
  return savedPhotos.value.map((p) => ({
    ...p,
    isOriginal: p.isOriginal || looksLikeOriginalFile(p.name) || looksLikeOriginalFile(p.path),
  }));
});

const dateOptions = computed(() => {
  const keys = new Set<string>();
  for (const photo of allPhotos.value) {
    const key = localDateKey(photo.timestamp);
    if (key) keys.add(key);
  }
  return [...keys].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
});

const photosForDate = computed(() => {
  if (!filterDate.value) return allPhotos.value;
  return allPhotos.value.filter((p) => localDateKey(p.timestamp) === filterDate.value);
});

const sessionOptions = computed(() => {
  const includeDate = !filterDate.value;
  const seen = new Map<string, { key: string; label: string; sort: number }>();
  for (const photo of photosForDate.value) {
    const key = photoSessionKey(photo);
    if (seen.has(key)) continue;
    const n = sessionNumberFromPath(photo.path);
    seen.set(key, {
      key,
      label: photoSessionLabel(photo, includeDate),
      sort: n ?? Number.MAX_SAFE_INTEGER,
    });
  }
  return [...seen.values()].sort((a, b) => {
    if (a.sort !== b.sort) return a.sort - b.sort;
    return a.label.localeCompare(b.label);
  });
});

const catalogPhotos = computed(() => {
  let photos = photosForDate.value;
  if (filterSession.value) {
    photos = photos.filter((p) => photoSessionKey(p) === filterSession.value);
  }
  return photos;
});

/**
 * One pass over the filtered catalog. Sidebar counts and the open event
 * both read this, so a thumb arriving does not rescan every event.
 */
const photosByEventId = computed(() => {
  const buckets = new Map<string, GalleryPhoto[]>();
  const matchers = eventMatchers.value;
  for (const matcher of matchers) buckets.set(matcher.id, []);
  for (const photo of catalogPhotos.value) {
    for (const matcher of matchers) {
      if (photoMatchesMatcher(photo, matcher)) buckets.get(matcher.id)!.push(photo);
    }
  }
  return buckets;
});

/** Event photos only — never the full catalog. */
const displayPhotos = computed(() => {
  const id = eventsStore.selectedEventId;
  if (!id) return [];
  return photosByEventId.value.get(id) ?? [];
});

/** Full gallery — only while picking existing shots to add. */
const addablePhotos = computed(() => {
  const id = eventsStore.selectedEventId;
  if (!id) return [];
  const inEvent = new Set((photosByEventId.value.get(id) ?? []).map((p) => p.id));
  return catalogPhotos.value.filter((p) => !inEvent.has(p.id));
});

const gridPhotos = computed(() =>
  selectionMode.value === "add-to-event" ? addablePhotos.value : displayPhotos.value,
);

function orderPhotosInSession(photos: GalleryPhoto[]): GalleryPhoto[] {
  return [...photos].sort((a, b) => {
    if (a.isComposite !== b.isComposite) return a.isComposite ? -1 : 1;
    if (a.isOriginal !== b.isOriginal) return a.isOriginal ? 1 : -1;
    const ai = a.sessionIndex ?? 0;
    const bi = b.sessionIndex ?? 0;
    if (ai !== bi) return ai - bi;
    return (
      new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
    );
  });
}

function pickSessionThumb(photos: GalleryPhoto[]): GalleryPhoto {
  return (
    photos.find((p) => p.isComposite) ||
    photos.find((p) => !p.isOriginal) ||
    photos[0]!
  );
}

/**
 * Type for a sitting: the stamp written at save time, otherwise the
 * event this card is filed under.
 */
function boothModeForSession(photos: GalleryPhoto[]): BoothMode | undefined {
  for (const photo of photos) {
    if (isBoothMode(photo.boothMode)) return photo.boothMode;
  }
  const eventMode = eventsStore.selectedEvent?.mode;
  return isBoothMode(eventMode) ? eventMode : undefined;
}

/** Browse grid: one card per session (not every individual file). */
const gridSessions = computed((): GallerySessionCard[] => {
  const map = new Map<string, GalleryPhoto[]>();
  for (const photo of gridPhotos.value) {
    const key = photoSessionKey(photo);
    const list = map.get(key);
    if (list) list.push(photo);
    else map.set(key, [photo]);
  }
  const cards: GallerySessionCard[] = [];
  for (const [key, photos] of map) {
    const ordered = orderPhotosInSession(photos);
    const thumb = pickSessionThumb(ordered);
    cards.push({
      key,
      label: photoSessionLabel(ordered[0]!, !filterDate.value),
      timestamp: new Date(thumb.timestamp),
      photos: ordered,
      thumb,
      count: ordered.length,
      boothMode: boothModeForSession(ordered),
    });
  }
  return cards.sort(
    (a, b) => b.timestamp.getTime() - a.timestamp.getTime(),
  );
});

const isAddingExisting = computed(() => selectionMode.value === "add-to-event");

/** Mount a page at a time so a 400-photo event does not build the whole grid. */
const GRID_PAGE = 36;
const visibleGridCount = ref(GRID_PAGE);

watch(
  () =>
    [
      eventsStore.selectedEventId,
      filterDate.value,
      filterSession.value,
      selectionMode.value,
      viewMode.value,
    ].join("|"),
  () => {
    visibleGridCount.value = GRID_PAGE;
  },
);

const visibleSessions = computed(() =>
  gridSessions.value.slice(0, visibleGridCount.value),
);
const visibleGridPhotos = computed(() =>
  gridPhotos.value.slice(0, visibleGridCount.value),
);
const gridHasMore = computed(() =>
  selectionMode.value
    ? visibleGridCount.value < gridPhotos.value.length
    : visibleGridCount.value < gridSessions.value.length,
);

function loadMoreGrid() {
  if (!gridHasMore.value) return;
  visibleGridCount.value += GRID_PAGE;
  requestAnimationFrame(() => {
    if (gridHasMore.value && sentinelInView()) loadMoreGrid();
  });
}

function focusDefaultEvent() {
  if (!eventsStore.selectedBoothMode) {
    eventsStore.selectEvent(null);
    return;
  }
  const visible = eventsStore.eventsForSelectedMode;
  if (eventsStore.selectedEventId) {
    if (visible.some((e) => e.id === eventsStore.selectedEventId)) {
      return;
    }
  }
  const preferred =
    eventsStore.activeEventId &&
    visible.some((e) => e.id === eventsStore.activeEventId)
      ? eventsStore.activeEventId
      : visible[0]?.id ?? null;
  eventsStore.selectEvent(preferred);
}

function chooseBoothMode(mode: BoothMode) {
  eventsStore.selectBoothMode(mode);
  focusDefaultEvent();
}

function changeBoothMode() {
  cancelSelectionMode();
  closeEventForm();
  selectedSession.value = null;
  selectedPhoto.value = null;
  eventsStore.clearBoothMode();
}

const allSelected = computed(
  () =>
    gridPhotos.value.length > 0 &&
    selectedIds.value.size === gridPhotos.value.length,
);

const filtersActive = computed(() => !!filterDate.value || !!filterSession.value);

function clearGalleryFilters() {
  filterDate.value = "";
  filterSession.value = "";
}

function openCreateEvent() {
  if (!eventsStore.selectedBoothMode) return;
  editingEventId.value = null;
  eventFormName.value = "";
  eventFormDate.value = localDateKey(new Date());
  eventFormDescription.value = "";
  eventFormError.value = "";
  showEventForm.value = true;
}

function openEditEvent() {
  const event = eventsStore.selectedEvent;
  if (!event) return;
  editingEventId.value = event.id;
  eventFormName.value = event.name;
  eventFormDate.value = event.date || "";
  eventFormDescription.value = event.description || "";
  eventFormError.value = "";
  showEventForm.value = true;
}

function closeEventForm() {
  showEventForm.value = false;
  eventFormError.value = "";
}

function saveEventForm() {
  const name = eventFormName.value.trim();
  if (!name) {
    eventFormError.value = "Name is required.";
    return;
  }
  try {
    if (editingEventId.value) {
      eventsStore.updateEvent(editingEventId.value, {
        name,
        date: eventFormDate.value,
        description: eventFormDescription.value,
        mode: eventsStore.selectedEvent?.mode || eventsStore.selectedBoothMode || undefined,
      });
    } else {
      eventsStore.createEvent({
        name,
        date: eventFormDate.value,
        description: eventFormDescription.value,
        mode: eventsStore.selectedBoothMode || undefined,
      });
    }
    closeEventForm();
  } catch (e) {
    eventFormError.value =
      e instanceof Error ? e.message : "Could not save event.";
  }
}

function askDeleteEvent() {
  if (!eventsStore.selectedEvent) return;
  confirmDeleteEvent.value = true;
}

function confirmDeleteEventAction() {
  const id = eventsStore.selectedEventId;
  if (id) eventsStore.deleteEvent(id);
  confirmDeleteEvent.value = false;
  cancelSelectionMode();
  focusDefaultEvent();
}

function startAddToEvent() {
  if (!eventsStore.selectedEvent) return;
  selectedIds.value = new Set();
  selectionMode.value = "add-to-event";
  selectedPhoto.value = null;
  selectedSession.value = null;
  if (viewMode.value === "saved" && !savedPhotos.value.length) {
    void loadSavedPhotos();
  }
}

function startRemoveFromEvent() {
  if (!eventsStore.selectedEvent) return;
  selectedIds.value = new Set();
  selectionMode.value = "remove-from-event";
  selectedPhoto.value = null;
  selectedSession.value = null;
}

function applyAddToEvent() {
  const event = eventsStore.selectedEvent;
  if (!event || !selectedIds.value.size) return;
  eventsStore.addPhotos(event.id, [...selectedIds.value]);
  cancelSelectionMode();
}

async function applyRemoveFromEvent() {
  const event = eventsStore.selectedEvent;
  if (!event || !selectedIds.value.size) return;
  const count = selectedIds.value.size;
  const ok = await confirmDelete({
    title: "Remove from event?",
    message: `Remove ${count} photo${count === 1 ? "" : "s"} from “${event.name}”? The files stay on disk — only this event grouping changes.`,
    confirmLabel: "Remove",
  });
  if (!ok) return;
  eventsStore.removePhotos(event.id, [...selectedIds.value]);
  cancelSelectionMode();
}

/** One pass over the catalog — template used to re-filter for every event. */
const eventCountById = computed(() => {
  const map: Record<string, number> = {};
  for (const [id, photos] of photosByEventId.value) {
    map[id] = photos.length;
  }
  return map;
});

function eventCountLabel(eventId: string): number {
  return eventCountById.value[eventId] ?? 0;
}

/** Sittings per event — one sitting saves several files. */
const eventSessionCountById = computed(() => {
  const map: Record<string, number> = {};
  for (const [id, photos] of photosByEventId.value) {
    map[id] = new Set(photos.map(photoSessionKey)).size;
  }
  return map;
});

function eventMetaLine(event: { id: string; date?: string }): string {
  const n = eventSessionCountById.value[event.id] ?? 0;
  const sessions = `${n} session${n === 1 ? "" : "s"}`;
  return event.date ? `${formatDateKey(event.date)} · ${sessions}` : sessions;
}

const eventSearch = ref("");
const eventsListEl = ref<HTMLElement | null>(null);

/** In the horizontal strip the selected event can sit off-screen. */
watch(
  () => eventsStore.selectedEventId,
  () =>
    void nextTick(() =>
      eventsListEl.value
        ?.querySelector(".gallery-event-item--active")
        ?.scrollIntoView({ block: "nearest", inline: "nearest" }),
    ),
  { immediate: true },
);

/** Live event first, then newest; search matches name or description. */
const visibleEvents = computed(() => {
  const q = eventSearch.value.trim().toLowerCase();
  const list = eventsStore.eventsForSelectedMode.filter(
    (e) =>
      !q ||
      e.name.toLowerCase().includes(q) ||
      e.description.toLowerCase().includes(q),
  );
  const liveId = eventsStore.activeEventId;
  return liveId
    ? [...list.filter((e) => e.id === liveId), ...list.filter((e) => e.id !== liveId)]
    : list;
});

function launchSelectedEvent() {
  const event = eventsStore.selectedEvent;
  if (!event) return;
  eventsStore.launchEvent(event.id);
  cancelSelectionMode();
  router.push("/");
}

function stopLaunchedEvent() {
  eventsStore.stopActiveEvent();
}

watch([filterDate, viewMode, dateOptions, sessionOptions], () => {
  if (filterDate.value && !dateOptions.value.includes(filterDate.value)) {
    filterDate.value = "";
  }
  if (
    filterSession.value &&
    !sessionOptions.value.some((s) => s.key === filterSession.value)
  ) {
    filterSession.value = "";
  }
});

watch(gridPhotos, (photos) => {
  if (!selectedIds.value.size) return;
  const ids = new Set(photos.map((p) => p.id));
  const next = new Set([...selectedIds.value].filter((id) => ids.has(id)));
  if (next.size !== selectedIds.value.size) selectedIds.value = next;
});

const sessionPhotoCount = computed(() => {
  const used = new Set(
    store.recentStrips.map((s) => normalizePath(s.path)).filter(Boolean),
  );
  let extra = 0;
  for (const p of diskSessionPhotos.value) {
    const key = normalizePath(p.path);
    if (key && !used.has(key)) extra += 1;
  }
  return store.recentStrips.length + extra;
});

async function loadSavedPhotos() {
  if (!window.electronAPI) return;

  isLoading.value = true;
  try {
    await timedGalleryOp("list saved photos", 3_000, 8_000, async () => {
      const photos = await window.electronAPI!.listSavedPhotos();

      // Metadata first — full parallel readPhoto of every file froze the booth.
      savedPhotos.value = photos.map((photo) => {
        const folder = sessionFolderOf(photo.path);
        const sib = store.recentStrips.find(
          (s) =>
            !!s.shareableUrl &&
            (s.path === photo.path || sessionFolderOf(s.path) === folder),
        );
        const key = normalizePath(photo.path);
        return {
          id: photo.path,
          src: (key && localPreviewByPath.value[key]) || "",
          name: looksLikeOriginalFile(photo.name)
            ? photo.name.replace(/.*\//, "").replace(/-original/i, " (original)")
            : photo.name,
          timestamp: new Date(photo.created || Date.now()),
          path: photo.path,
          isLocal: false,
          isOriginal: looksLikeOriginalFile(photo.name) || looksLikeOriginalFile(photo.path),
          shareUrl: sib?.shareableUrl || "",
        };
      });
      return photos.length;
    });
  } catch (err) {
    console.error("Failed to load photos:", err);
    reportGalleryPerf("error", "Gallery failed to load saved photos", {
      error: String(err),
    });
  } finally {
    isLoading.value = false;
  }
}

function openSession(session: GallerySessionCard) {
  if (selectionMode.value) return;
  selectedSession.value = session;
  selectedPhoto.value = null;
  void ensureSessionPreviews(session.photos);
}

function closeSession() {
  selectedSession.value = null;
  selectedPhoto.value = null;
}

function openPhoto(photo: GalleryPhoto) {
  if (selectionMode.value) return;
  selectedPhoto.value = photo;
  if (!photo.src && photo.path) void loadPreviewForPath(photo.path).then((src) => {
    if (src && selectedPhoto.value?.id === photo.id) {
      selectedPhoto.value = { ...photo, src };
    }
  });
}

function closePhoto() {
  selectedPhoto.value = null;
  fixVideoNotice.value = "";
}

// ── Re-show a session's QR ─────────────────────────────────────────
// For when the guest missed it on the QR screen, or the upload finished
// after they walked away. qrcode is already a dependency (used by
// QRScanView), so nothing new is installed.
const qrPhoto = ref<GalleryPhoto | null>(null);
const qrDataUrl = ref("");
const qrBusy = ref(false);

function sessionFolderOf(filePath?: string): string {
  if (!filePath) return "";
  return filePath.replace(/\\/g, "/").replace(/\/[^/]+$/, "").toLowerCase();
}

interface SessionDiskMeta {
  sessionId?: string;
  templateId?: string;
  boothMode?: BoothMode;
}

/** Absolute/normalized folder path → metadata from session.json. */
const sessionMetaByFolder = ref<Record<string, SessionDiskMeta>>({});

async function readSessionMeta(
  folderAbsPath: string,
): Promise<SessionDiskMeta | null> {
  const parent = folderAbsPath.replace(/\\/g, "/").replace(/\/$/, "");
  const folderKey = parent.toLowerCase();
  if (!folderKey || !window.electronAPI?.readSessionFile) return null;
  if (sessionMetaByFolder.value[folderKey]) {
    return sessionMetaByFolder.value[folderKey];
  }
  try {
    const r = await window.electronAPI.readSessionFile(`${parent}/session.json`);
    if (!r?.success || !r.bytes) return null;
    const bytes =
      r.bytes instanceof Uint8Array
        ? r.bytes
        : new Uint8Array(r.bytes as ArrayBuffer);
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as {
      sessionId?: string;
      templateId?: string | null;
      boothMode?: string | null;
    };
    const meta: SessionDiskMeta = {
      sessionId: parsed.sessionId || undefined,
      templateId: parsed.templateId || undefined,
      boothMode: isBoothMode(parsed.boothMode) ? parsed.boothMode : undefined,
    };
    sessionMetaByFolder.value = {
      ...sessionMetaByFolder.value,
      [folderKey]: meta,
    };
    return meta;
  } catch {
    return null;
  }
}

async function fetchThumbDataUrl(
  filePath: string,
  maxDim = 480,
): Promise<string> {
  if (!window.electronAPI) return "";
  try {
    if (window.electronAPI.readPhotoThumb) {
      const thumb = await window.electronAPI.readPhotoThumb(filePath, maxDim);
      if (thumb) return thumb;
    }
    // Fallback for older packaged builds without readPhotoThumb.
    const raw = await window.electronAPI.readPhoto(filePath);
    if (!raw) return "";
    return await makePreviewDataUrl(raw, maxDim, 0.72);
  } catch {
    return "";
  }
}

function reportGalleryPerf(
  level: "warn" | "error",
  message: string,
  detail?: Record<string, unknown>,
) {
  const payload = { ...detail, at: new Date().toISOString() };
  if (level === "error") console.error(`[Gallery] ${message}`, payload);
  else console.warn(`[Gallery] ${message}`, payload);
  perfNotice.value = message;
  if (perfNoticeClearTimer) clearTimeout(perfNoticeClearTimer);
  perfNoticeClearTimer = setTimeout(() => {
    if (perfNotice.value === message) perfNotice.value = "";
  }, 12_000);
}

/** Soft = hang banner while still waiting; hard = lag after finish. */
async function timedGalleryOp<T>(
  name: string,
  softMs: number,
  hardMs: number,
  run: () => Promise<T>,
): Promise<T> {
  const started = performance.now();
  const hangTimer = setTimeout(() => {
    reportGalleryPerf(
      "warn",
      `Gallery hanging on ${name} — still waiting after ${Math.round(softMs / 1000)}s`,
      { name, elapsedMs: softMs },
    );
  }, softMs);
  try {
    return await run();
  } finally {
    clearTimeout(hangTimer);
    const ms = Math.round(performance.now() - started);
    if (ms >= hardMs) {
      reportGalleryPerf("error", `Gallery lagged on ${name} (${ms}ms)`, {
        name,
        elapsedMs: ms,
      });
    } else if (ms >= softMs) {
      reportGalleryPerf("warn", `Gallery slow on ${name} (${ms}ms)`, {
        name,
        elapsedMs: ms,
      });
    } else {
      console.debug(`[Gallery] ${name} ok in ${ms}ms`);
    }
  }
}

async function loadThumbForPath(filePath: string, maxDim = 480): Promise<string> {
  const key = normalizePath(filePath);
  if (!key) return "";
  if (localPreviewByPath.value[key]) return localPreviewByPath.value[key]!;
  const src = await fetchThumbDataUrl(filePath, maxDim);
  if (!src) return "";
  localPreviewByPath.value = { ...localPreviewByPath.value, [key]: src };
  return src;
}

async function loadPreviewForPath(filePath: string): Promise<string> {
  // Session dialog / grid only need a compact thumb — full strip.png
  // was freezing gallery open on every booth unit.
  return loadThumbForPath(filePath, 640);
}

let pendingFlush: Record<string, string> = {};
let flushTimer: ReturnType<typeof setTimeout> | null = null;
const thumbQueue: string[] = [];
const thumbQueued = new Set<string>();
let thumbPumping = false;

function flushPreviews() {
  flushTimer = null;
  const batch = pendingFlush;
  pendingFlush = {};
  if (!Object.keys(batch).length) return;
  localPreviewByPath.value = { ...localPreviewByPath.value, ...batch };
}

function queuePreview(key: string, src: string) {
  pendingFlush[key] = src;
  if (flushTimer) return;
  flushTimer = setTimeout(flushPreviews, 120);
}

function previewSrc(photo: GalleryPhoto | null | undefined): string {
  if (!photo) return "";
  const key = normalizePath(photo.path);
  const thumb = key ? localPreviewByPath.value[key] : "";
  return thumb || photo.src || "";
}

/** Decode thumbs for the cards on screen, not every file in every event. */
function enqueueThumbs(paths: string[]) {
  for (const path of paths) {
    const key = normalizePath(path);
    if (!path || !key || localPreviewByPath.value[key] || thumbQueued.has(key)) continue;
    thumbQueued.add(key);
    thumbQueue.push(path);
  }
  void pumpThumbs();
}

async function pumpThumbs() {
  if (thumbPumping) return;
  thumbPumping = true;
  const started = performance.now();
  const queuedAtStart = thumbQueue.length;
  const hangTimer = setTimeout(() => {
    reportGalleryPerf(
      "warn",
      `Gallery hanging on thumb decode — ${thumbQueue.length} still queued after 4s`,
      { queuedAtStart, remaining: thumbQueue.length },
    );
  }, 4_000);
  try {
    const workers = Array.from({ length: 2 }, async () => {
      while (thumbQueue.length) {
        const path = thumbQueue.shift()!;
        const key = normalizePath(path);
        thumbQueued.delete(key);
        if (!key || localPreviewByPath.value[key] || pendingFlush[key]) continue;
        const thumbStarted = performance.now();
        const src = await fetchThumbDataUrl(path, 320);
        const thumbMs = Math.round(performance.now() - thumbStarted);
        if (thumbMs >= 2_000) {
          reportGalleryPerf(
            "warn",
            `Gallery laggy thumb (${thumbMs}ms): ${fileNameOf(path)}`,
            { path, elapsedMs: thumbMs },
          );
        }
        if (src) queuePreview(key, src);
      }
    });
    await Promise.all(workers);
  } finally {
    clearTimeout(hangTimer);
    const ms = Math.round(performance.now() - started);
    if (ms >= 6_000) {
      reportGalleryPerf(
        "error",
        `Gallery lagged loading thumbs (${ms}ms for ${queuedAtStart} files)`,
        { elapsedMs: ms, queuedAtStart },
      );
    } else if (ms >= 4_000) {
      reportGalleryPerf(
        "warn",
        `Gallery slow loading thumbs (${ms}ms for ${queuedAtStart} files)`,
        { elapsedMs: ms, queuedAtStart },
      );
    }
    thumbPumping = false;
    if (thumbQueue.length) void pumpThumbs();
  }
}

let hydrateGeneration = 0;

async function hydrateSessionFromDisk() {
  if (!window.electronAPI) return;
  const gen = ++hydrateGeneration;
  try {
    const listed = await timedGalleryOp(
      "hydrate gallery from disk",
      3_000,
      8_000,
      () => window.electronAPI!.listSavedPhotos(),
    );
    if (gen !== hydrateGeneration) return;

    const known = new Set(
      store.recentStrips.map((s) => normalizePath(s.path)).filter(Boolean),
    );
    const extras: GalleryPhoto[] = [];
    const foldersNeedingMeta = new Set<string>();

    for (const photo of listed) {
      if (!isSessionDiskFile(photo.path)) continue;
      const key = normalizePath(photo.path);
      const name = fileNameOf(photo.name || photo.path);
      if (!key || isPrintCropName(name) || /^session\.json$/i.test(name)) continue;

      // recentStrips already has this file. Disk rows are only for paths
      // that never made it into that list (quota / older sessions).
      if (known.has(key)) continue;

      const folder = sessionFolderOf(photo.path);
      if (folder) foldersNeedingMeta.add(folder);
      const isComposite = /^strip\.png$/i.test(name);

      const sib = store.recentStrips.find(
        (s) => normalizePath(s.path) === key || sessionFolderOf(s.path) === folder,
      );
      const diskMeta = folder ? sessionMetaByFolder.value[folder] : undefined;
      extras.push({
        id: photo.path,
        src: "",
        name: looksLikeOriginalFile(name)
          ? name.replace(/-original/i, " (original)")
          : isComposite
            ? "Printed strip"
            : name,
        timestamp: new Date(photo.created || Date.now()),
        path: photo.path,
        isLocal: true,
        isComposite,
        isOriginal: looksLikeOriginalFile(name),
        sessionId: sib?.sessionId || diskMeta?.sessionId,
        templateId: sib?.templateId || diskMeta?.templateId,
        boothMode: isBoothMode(sib?.boothMode)
          ? sib.boothMode
          : diskMeta?.boothMode,
        sessionIndex: sessionIndexFromName(name),
        shareUrl: sib?.shareableUrl || "",
      });
      known.add(key);
    }

    // Paint the grid immediately. Thumbs load only for the visible page.
    diskSessionPhotos.value = extras;
    if (listed.length >= 200) {
      console.warn(
        `[Gallery] Large library listed (${listed.length} files, ${extras.length} disk extras)`,
      );
    }

    // session.json in the background — one write, not one per folder.
    void (async () => {
      const metaStarted = performance.now();
      const metaByFolder = new Map<string, SessionDiskMeta>();
      for (const folder of foldersNeedingMeta) {
        if (gen !== hydrateGeneration) return;
        const sample = extras.find((p) => sessionFolderOf(p.path) === folder);
        if (!sample?.path) continue;
        const parent = sample.path.replace(/[/\\][^/\\]+$/, "");
        const meta = await readSessionMeta(parent);
        if (meta) metaByFolder.set(folder, meta);
      }
      const metaMs = Math.round(performance.now() - metaStarted);
      if (metaMs >= 4_000) {
        reportGalleryPerf(
          "warn",
          `Gallery slow reading session metadata (${metaMs}ms, ${foldersNeedingMeta.size} folders)`,
          { elapsedMs: metaMs, folders: foldersNeedingMeta.size },
        );
      }
      if (!metaByFolder.size || gen !== hydrateGeneration) return;
      diskSessionPhotos.value = diskSessionPhotos.value.map((p) => {
        const meta = metaByFolder.get(sessionFolderOf(p.path));
        if (!meta) return p;
        if (
          (p.sessionId || !meta.sessionId) &&
          (p.templateId || !meta.templateId) &&
          (p.boothMode || !meta.boothMode)
        ) {
          return p;
        }
        return {
          ...p,
          sessionId: p.sessionId || meta.sessionId,
          templateId: p.templateId || meta.templateId,
          boothMode: p.boothMode || meta.boothMode,
        };
      });
    })();
  } catch (err) {
    console.error("Failed to hydrate session photos from disk:", err);
    reportGalleryPerf("error", "Gallery failed to hydrate from disk", {
      error: String(err),
    });
  }
}

async function ensureSessionPreviews(photos: GalleryPhoto[]) {
  await timedGalleryOp("session preview thumbs", 3_000, 6_000, async () => {
    let loaded = false;
    for (const photo of photos) {
      if (photo.src || !photo.path) continue;
      const src = await loadPreviewForPath(photo.path);
      if (!src) continue;
      loaded = true;
      const disk = diskSessionPhotos.value.find((p) => p.id === photo.id);
      if (disk) disk.src = src;
    }
    if (!loaded || !selectedSession.value) return;
    // Refresh the open dialog with newly loaded thumbs (computed cards
    // are plain objects — mutate + replace so Vue re-renders).
    selectedSession.value = {
      ...selectedSession.value,
      photos: selectedSession.value.photos.map((p) => ({
        ...p,
        src: localPreviewByPath.value[normalizePath(p.path)] || p.src,
      })),
    };
  });
}

function resolveShareUrl(photo: GalleryPhoto): string {
  if (photo.shareUrl) return photo.shareUrl;
  const strips = store.recentStrips;
  if (photo.sessionId) {
    const sib = strips.find((s) => s.sessionId === photo.sessionId && s.shareableUrl);
    if (sib?.shareableUrl) return sib.shareableUrl;
  }
  const folder = sessionFolderOf(photo.path);
  if (folder) {
    const sib = strips.find(
      (s) => s.shareableUrl && sessionFolderOf(s.path) === folder,
    );
    if (sib?.shareableUrl) return sib.shareableUrl;
  }
  return "";
}

async function encodeQr(url: string): Promise<string> {
  const colors = { dark: "#3d2b1f", light: "#f5f0e1" };
  try {
    return await QRCode.toDataURL(url, {
      width: 600,
      margin: 2,
      color: colors,
      errorCorrectionLevel: "M",
    });
  } catch {
    return await QRCode.toDataURL(url, {
      width: 600,
      margin: 2,
      color: colors,
      errorCorrectionLevel: "L",
    });
  }
}

function sessionFolderRelFromPhoto(photo: GalleryPhoto): string | null {
  if (!photo.path) return null;
  const norm = photo.path.replace(/\\/g, "/");
  const m = norm.match(
    /((?:Events\/[^/]+\/)?\d{2}-\d{2}-\d{2}\/Session \d+)/i,
  );
  return m ? m[1] : null;
}

async function applyQrUrl(photo: GalleryPhoto, url: string) {
  photo.shareUrl = url;
  if (qrPhoto.value && qrPhoto.value.id === photo.id) {
    qrPhoto.value = { ...qrPhoto.value, shareUrl: url, sessionId: photo.sessionId || qrPhoto.value.sessionId };
  }
  qrBusy.value = true;
  try {
    qrDataUrl.value = await encodeQr(url);
  } catch (err) {
    console.error("[Gallery] Failed to build QR:", err);
  } finally {
    qrBusy.value = false;
  }
}

const fixVideoBusy = ref(false);
const fixVideoNotice = ref("");

async function readSessionDiskDataUrl(relOrAbs: string): Promise<string | null> {
  if (!window.electronAPI?.readSessionFile) return null;
  try {
    const r = await window.electronAPI.readSessionFile(relOrAbs);
    if (!r?.success || !r.bytes) return null;
    const bytes =
      r.bytes instanceof Uint8Array
        ? r.bytes
        : new Uint8Array(r.bytes as ArrayBuffer);
    const mime = r.mime || "application/octet-stream";
    if (mime.startsWith("video/")) {
      const blob = new Blob([bytes], { type: mime });
      return objectUrlFromBlob(blob);
    }
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(
        null,
        Array.from(bytes.subarray(i, i + chunk)),
      );
    }
    return `data:${mime};base64,${btoa(binary)}`;
  } catch {
    return null;
  }
}

/**
 * Rebuild highlight-strip.mp4 for a session from disk stills/clips so the
 * guest GIF matches the printed strip, then re-upload to R2.
 */
async function fixSessionVideo(photo: GalleryPhoto) {
  if (fixVideoBusy.value) return;
  fixVideoNotice.value = "";
  fixVideoBusy.value = true;
  try {
    const folder = sessionFolderRelFromPhoto(photo);
    if (!folder || !window.electronAPI?.listSessionFiles) {
      fixVideoNotice.value = "Can't find this session folder on disk.";
      return;
    }
    const files = await window.electronAPI.listSessionFiles(folder);
    if (!files?.length) {
      fixVideoNotice.value = "Session folder is empty.";
      return;
    }

    const byName = new Map(files.map((f) => [f.name.toLowerCase(), f]));
    const stripFile = byName.get("strip.png");
    if (!stripFile) {
      fixVideoNotice.value = "No strip.png in this session — can't rebuild video.";
      return;
    }

    const stillUrls: string[] = [];
    const clipUrls: string[] = [];
    for (let i = 1; i <= 12; i++) {
      const printName = `photo-${i}-print.jpg`;
      const photoName = `photo-${i}.jpg`;
      const clipName = `highlight-${i}.mp4`;
      const stillFile = byName.get(printName) || byName.get(photoName);
      if (!stillFile && !byName.has(clipName)) {
        if (i > 1) break;
      }
      const still = stillFile
        ? await readSessionDiskDataUrl(stillFile.path || `${folder}/${stillFile.name}`)
        : "";
      if (!still && !byName.has(printName) && !byName.has(photoName) && !byName.has(clipName)) {
        break;
      }
      stillUrls.push(still || "");
      const clipFile = byName.get(clipName);
      const clip = clipFile
        ? await readSessionDiskDataUrl(clipFile.path || `${folder}/${clipName}`)
        : "";
      clipUrls.push(clip || "");
    }

    if (!stillUrls.some(Boolean) && !clipUrls.some(Boolean)) {
      fixVideoNotice.value = "No photos/clips found to rebuild the strip video.";
      return;
    }

    const frameDataUrl =
      (await readSessionDiskDataUrl(stripFile.path || `${folder}/strip.png`)) ||
      "";
    if (!frameDataUrl) {
      fixVideoNotice.value = "Couldn't read strip.png.";
      return;
    }

    let slots: StripSlot[] = [];
    const tplId = photo.templateId;
    const tpl = tplId
      ? store.templates.find((t) => t.id === tplId)
      : undefined;
    if (tpl?.cells?.length) {
      const shotCount = templateShotCount(tpl);
      slots = tpl.cells.map((c, i) => ({
        x: c.x,
        y: c.y,
        w: c.w,
        h: c.h,
        rotation: c.rotation || 0,
        shot: cellCaptureIndex(c, i, shotCount),
      }));
    }
    if (!slots.length) {
      // Fallback: one full-bleed window per still (vertical stack).
      const n = Math.max(1, stillUrls.filter(Boolean).length);
      slots = stillUrls.map((_, i) => ({
        x: 0.08,
        y: 0.04 + (i / n) * 0.92,
        w: 0.84,
        h: 0.92 / n,
        shot: i,
      })).filter((_, i) => stillUrls[i] || clipUrls[i]);
    }

    let overlayDataUrl: string | undefined;
    if (tpl?.frameImageUrl) overlayDataUrl = tpl.frameImageUrl;

    const composed = await composeStripVideo({
      frameDataUrl,
      overlayDataUrl,
      clipDataUrls: clipUrls,
      stillDataUrls: stillUrls,
      slots,
      cropBarPercent: 0,
    });
    // Revoke blob: clip URLs
    for (const u of clipUrls) {
      if (u.startsWith("blob:")) revokeMediaUrl(u);
    }
    if (!composed) {
      fixVideoNotice.value = "Couldn't compose strip video.";
      return;
    }

    const safeUrl = (await remuxToGuestMp4(composed)) || composed;
    const parsed = await mediaUrlToBytes(safeUrl);
    if (safeUrl !== composed) revokeMediaUrl(safeUrl);
    if (composed.startsWith("blob:")) revokeMediaUrl(composed);
    if (!parsed || !isPlayableMp4(parsed.bytes)) {
      fixVideoNotice.value = "Rebuilt video isn't a playable MP4.";
      return;
    }

    const saved = await window.electronAPI.saveSessionBytes({
      bytes: parsed.bytes,
      filename: `${folder}/highlight-strip.mp4`,
    });
    if (!saved?.success) {
      fixVideoNotice.value = saved?.error || "Failed to save highlight-strip.mp4.";
      return;
    }

    const result = await retryUploadFromFolder({
      sessionId: photo.sessionId,
      folder,
      templateId: photo.templateId,
    });
    if (result.noConnection) {
      fixVideoNotice.value = cloudFailureMessage(result.reason, result.detail);
      return;
    }
    if (!result.ok) {
      fixVideoNotice.value =
        "Video saved locally but re-upload failed — tap Reupload on Show QR.";
      return;
    }
    if (result.shareableUrl) {
      photo.shareUrl = result.shareableUrl;
      if (result.sessionId) photo.sessionId = result.sessionId;
    }
    fixVideoNotice.value = "Strip video fixed and uploaded.";
  } catch (err) {
    console.error("[Gallery] Fix video failed:", err);
    fixVideoNotice.value =
      err instanceof Error ? err.message : "Fix video failed.";
  } finally {
    fixVideoBusy.value = false;
  }
}

async function reuploadForQrPhoto(photo: GalleryPhoto): Promise<boolean> {
  retryNotice.value = "";
  retryBusy.value = true;
  try {
    const folder = sessionFolderRelFromPhoto(photo);
    const result = folder
      ? await retryUploadFromFolder({
          sessionId: photo.sessionId,
          folder,
          templateId: photo.templateId,
        })
      : photo.sessionId
        ? await retrySessionUpload(photo.sessionId)
        : null;

    if (!result) {
      retryNotice.value =
        "Can't find this session on disk — open a photo from the Session folder.";
      return false;
    }

    if (result.sessionId && !photo.sessionId) {
      photo.sessionId = result.sessionId;
      if (qrPhoto.value) qrPhoto.value.sessionId = result.sessionId;
    }

    if (result.noConnection) {
      retryNotice.value = cloudFailureMessage(result.reason, result.detail);
      return false;
    }
    if (!result.ok) {
      retryNotice.value = "Upload failed — try Reupload again or check R2.";
      return false;
    }

    const url =
      result.shareableUrl ||
      resolveShareUrl(photo) ||
      (result.sessionId
        ? store.recentStrips.find(
            (s) => s.sessionId === result.sessionId && s.shareableUrl,
          )?.shareableUrl
        : "") ||
      "";
    if (url) {
      await applyQrUrl(photo, url);
      retryNotice.value = "";
      return true;
    }
    retryNotice.value =
      "Upload finished but no gallery link yet — tap Reupload once more.";
    return false;
  } finally {
    retryBusy.value = false;
    queuePending.value = pendingUploadCount();
  }
}

async function showQr(photo: GalleryPhoto) {
  qrPhoto.value = { ...photo };
  qrDataUrl.value = "";
  retryNotice.value = "";
  const url = resolveShareUrl(photo);
  if (url) {
    await applyQrUrl(photo, url);
    return;
  }
  // No link yet — auto reupload, then show QR if it succeeds.
  qrBusy.value = true;
  try {
    await reuploadForQrPhoto(photo);
  } finally {
    qrBusy.value = false;
  }
}

function closeQr() {
  qrPhoto.value = null;
  qrDataUrl.value = "";
  retryNotice.value = "";
}

function startSelectionMode(mode: "reprint" | "delete") {
  selectionMode.value = mode;
  selectedIds.value = new Set();
  selectedSession.value = null;
  selectedPhoto.value = null;
}

function cancelSelectionMode() {
  selectionMode.value = null;
  selectedIds.value = new Set();
  selectedSession.value = null;
  selectedPhoto.value = null;
}

function toggleSelected(photo: GalleryPhoto, e?: Event) {
  if (!selectionMode.value) return;
  e?.preventDefault();
  e?.stopPropagation();
  const next = new Set(selectedIds.value);
  if (next.has(photo.id)) next.delete(photo.id);
  else next.add(photo.id);
  selectedIds.value = next;
}

function isSelected(photo: GalleryPhoto) {
  return selectedIds.value.has(photo.id);
}

function toggleSelectAll() {
  if (allSelected.value) {
    selectedIds.value = new Set();
  } else {
    selectedIds.value = new Set(gridPhotos.value.map((p) => p.id));
  }
}

function openConfirmModal(action: "reprint" | "delete") {
  if (!hasSelection.value) return;
  confirmAction.value = action;
  if (action === "reprint") reprintCount.value = 1;
}

function openReprintForPhoto(photo: GalleryPhoto, e?: Event) {
  e?.stopPropagation();
  selectedIds.value = new Set([photo.id]);
  reprintCount.value = 1;
  confirmAction.value = "reprint";
  closePhoto();
}

function openDeleteForPhoto(photo: GalleryPhoto, e?: Event) {
  e?.stopPropagation();
  selectedIds.value = new Set([photo.id]);
  confirmAction.value = "delete";
  closePhoto();
}

function closeConfirmModal() {
  confirmAction.value = null;
}

function incrementReprintCount() {
  reprintCount.value = Math.min(99, reprintCount.value + 1);
}

function decrementReprintCount() {
  reprintCount.value = Math.max(1, reprintCount.value - 1);
}

function getSelectedPhotos(): GalleryPhoto[] {
  const ids = selectedIds.value;
  if (ids.size === 0) return [];
  const pools = [
    selectedSession.value?.photos ?? [],
    displayPhotos.value,
    allPhotos.value,
  ];
  const found: GalleryPhoto[] = [];
  const seen = new Set<string>();
  for (const pool of pools) {
    for (const p of pool) {
      if (!ids.has(p.id) || seen.has(p.id)) continue;
      seen.add(p.id);
      found.push(p);
    }
  }
  return found;
}

async function resolveReprintSeed(
  photos: GalleryPhoto[],
): Promise<GalleryPhoto | null> {
  const direct = photos.find((p) => p.sessionId && p.templateId);
  if (direct) return direct;

  const anchor = photos[0] || selectedSession.value?.photos[0];
  if (!anchor) return null;

  const folder = sessionFolderOf(anchor.path);
  const pool = [
    ...(selectedSession.value?.photos ?? []),
    ...allPhotos.value,
    ...diskSessionPhotos.value,
  ];

  const sibling = pool.find(
    (p) =>
      p.sessionId &&
      p.templateId &&
      ((anchor.sessionId && p.sessionId === anchor.sessionId) ||
        (folder && sessionFolderOf(p.path) === folder)),
  );
  if (sibling) return sibling;

  // Disk session.json (written on save) for sessions older than this
  // code path still works once present; for current folders load now.
  if (anchor.path) {
    const parent = anchor.path.replace(/[/\\][^/\\]+$/, "");
    const meta = await readSessionMeta(parent);
    if (meta?.templateId) {
      return {
        ...anchor,
        sessionId: meta.sessionId || anchor.sessionId || `disk_${folder}`,
        templateId: meta.templateId,
      };
    }
  }

  // recentStrips match by folder even when the selected tile lacked ids.
  if (folder) {
    const strip = store.recentStrips.find(
      (s) => s.templateId && sessionFolderOf(s.path) === folder,
    );
    if (strip) {
      return {
        ...anchor,
        sessionId: strip.sessionId || anchor.sessionId || `disk_${folder}`,
        templateId: strip.templateId,
      };
    }
  }

  return null;
}

function findStripPathForFolder(folder: string): string | undefined {
  if (!folder) return undefined;
  const pool = [
    ...(selectedSession.value?.photos ?? []),
    ...allPhotos.value,
    ...diskSessionPhotos.value,
  ];
  const composite = pool.find(
    (p) => p.isComposite && sessionFolderOf(p.path) === folder && p.path,
  );
  if (composite?.path) return composite.path;
  const any = pool.find((p) => sessionFolderOf(p.path) === folder && p.path);
  if (!any?.path) return undefined;
  return any.path.replace(/[/\\][^/\\]+$/, "") + "/strip.png";
}

/**
 * The sitting's own type picks the printing screen, not the current booth,
 * and its QR screen is lined up for after the reprint.
 */
function reprintRoute(photos: GalleryPhoto[], seed?: GalleryPhoto) {
  const shown = selectedSession.value?.photos ?? [];
  const anchor = seed ?? photos[0] ?? shown[0];
  const folder = sessionFolderOf(anchor?.path);
  // A selection can span sittings; never take another guest's link.
  const sitting = [anchor, ...photos, ...shown].filter(
    (p): p is GalleryPhoto =>
      !!p &&
      (p === anchor ||
        (!!anchor?.sessionId && p.sessionId === anchor.sessionId) ||
        (!!folder && sessionFolderOf(p.path) === folder)),
  );
  const mode = boothModeForSession(sitting);
  const modes =
    store.templates.find((t) => t.id === seed?.templateId)?.boothModes ?? [];
  const polaroid = mode
    ? mode === "polaroid"
    : modes.length === 1
      ? modes[0] === "polaroid"
      : eventsStore.selectedBoothMode === "polaroid";
  const booth = polaroid ? "polaroid" : "booth";
  store.showQrAfterReprint(
    `/qr?booth=${booth}&from=admin`,
    sitting.find((p) => p.sessionId)?.sessionId ?? null,
    sitting.map(resolveShareUrl).find(Boolean) ?? "",
  );
  return { path: "/printing", query: { booth } };
}

async function confirmReprint() {
  const photos = getSelectedPhotos();
  const count = reprintCount.value;

  if (photos.length === 0 && !selectedSession.value) {
    alert("Select a photo to reprint first.");
    return;
  }

  // Rebuild from session captures when we can resolve templateId.
  // Falls back to printing the saved strip.png when metadata is gone
  // (localStorage quota / old sessions without session.json).
  const seed = await resolveReprintSeed(
    photos.length ? photos : selectedSession.value?.photos || [],
  );
  const folder =
    sessionFolderOf(seed?.path) ||
    sessionFolderOf(photos[0]?.path) ||
    sessionFolderOf(selectedSession.value?.photos[0]?.path);

  if (!seed?.templateId) {
    const stripPath = findStripPathForFolder(folder);
    if (stripPath && store.loadStripFileForReprint(stripPath, count)) {
      const to = reprintRoute(photos);
      closeConfirmModal();
      cancelSelectionMode();
      selectedSession.value = null;
      router.push(to);
      return;
    }
    alert(
      "These photos have no session info, so the original template can't be rebuilt. Open the Session tab and reprint the Printed strip, or reshoot after updating the app (new sessions save reprint metadata).",
    );
    return;
  }

  // Gather every capture from that session, ordered by the index
  // they were taken in, so the rebuilt sheet matches the original.
  // Skip the composite "printed strip" entry — reprint re-renders the
  // sheet from the raw captures, so feeding the composite back in would
  // wrongly treat it as an extra photo.
  type ReprintSrc = {
    id: string;
    sessionIndex: number;
    path?: string;
    printPath?: string;
    previewUrl?: string;
  };
  const byIndex = new Map<number, ReprintSrc>();
  const consider = (src: ReprintSrc) => {
    const prev = byIndex.get(src.sessionIndex);
    if (!prev) {
      byIndex.set(src.sessionIndex, src);
      return;
    }
    if (!prev.printPath && src.printPath) prev.printPath = src.printPath;
    if (!prev.path && src.path) prev.path = src.path;
    if (!prev.previewUrl && src.previewUrl) prev.previewUrl = src.previewUrl;
  };
  for (const s of store.recentStrips) {
    if (s.isComposite || s.isOriginal) continue;
    const same =
      (seed.sessionId && s.sessionId === seed.sessionId) ||
      (folder && sessionFolderOf(s.path) === folder);
    if (!same) continue;
    consider({
      id: s.id,
      sessionIndex: s.sessionIndex ?? 0,
      path: s.path,
      printPath: s.printPath,
      previewUrl: s.dataUrl,
    });
  }
  const diskPool = [
    ...diskSessionPhotos.value,
    ...(selectedSession.value?.photos ?? []),
    ...allPhotos.value,
  ];
  for (const p of diskPool) {
    if (p.isComposite || p.isOriginal) continue;
    if (isPrintCropName(fileNameOf(p.path || p.name))) continue;
    const sameSession =
      (seed.sessionId && p.sessionId === seed.sessionId) ||
      (folder && sessionFolderOf(p.path) === folder);
    if (!sameSession) continue;
    consider({
      id: p.id,
      sessionIndex: p.sessionIndex ?? 0,
      path: p.path,
      previewUrl: p.src,
    });
  }

  const tpl =
    store.templates.find((t) => t.id === seed.templateId) ??
    store.selectedTemplate;
  const cropBar = cropBarPercentForTemplate(tpl);

  async function readDisk(filePath?: string | null): Promise<string | null> {
    if (!filePath || !window.electronAPI?.readPhoto) return null;
    try {
      return (await window.electronAPI.readPhoto(filePath)) || null;
    } catch {
      return null;
    }
  }

  // Prefer photo-N-print.jpg (the exact still the first print used).
  // If that file is missing, recrop photo-N.jpg the same way CameraView
  // does — never feed the wide live-view frame or a tiny gallery preview
  // straight into the composite.
  const sessionStrips = [...byIndex.values()].sort(
    (a, b) => a.sessionIndex - b.sessionIndex,
  );
  const captures: { id: string; dataUrl: string }[] = [];
  for (const s of sessionStrips) {
    const printFile = s.printPath || printCropSiblingPath(s.path);
    let dataUrl = await readDisk(printFile);
    const usedPrintFile = !!dataUrl;
    if (!dataUrl) dataUrl = await readDisk(s.path);
    if (!dataUrl) dataUrl = s.previewUrl || "";
    if (!dataUrl) continue;
    if (!usedPrintFile) {
      dataUrl = await cropDataUrlToHighlightedView(dataUrl, cropBar);
    }
    captures.push({ id: s.id, dataUrl });
  }

  let ok = store.loadSessionForReprint(captures, seed.templateId, count);
  if (!ok) {
    // Template removed — still try printing the saved strip.png.
    const stripPath = findStripPathForFolder(folder);
    ok = !!(stripPath && store.loadStripFileForReprint(stripPath, count));
  }
  if (!ok) {
    alert(
      "Couldn't rebuild this reprint — the template may have been removed.",
    );
    return;
  }

  const to = reprintRoute(photos, seed);
  closeConfirmModal();
  cancelSelectionMode();
  selectedSession.value = null;

  // Hand off to the existing print pipeline. PrintingView sees
  // store.reprintMode in onMounted, rebuilds + prints `count` copies
  // with NO save/upload/recent-strip/QR side-effects, then returns
  // here to /admin.
  router.push(to);
}

async function deleteSelectedPhotos() {
  const photos = getSelectedPhotos();
  const removedIds: string[] = [];
  for (const photo of photos) {
    if (photo.isLocal) {
      store.removeRecentStrip(photo.id);
      removedIds.push(photo.id);
    } else if (window.electronAPI && photo.path) {
      const result = await window.electronAPI.deletePhoto(photo.path);
      if (result.success) {
        savedPhotos.value = savedPhotos.value.filter((p) => p.id !== photo.id);
        removedIds.push(photo.id);
      }
    }
    if (selectedPhoto.value?.id === photo.id) closePhoto();
  }
  for (const event of eventsStore.events) {
    if (removedIds.some((id) => event.photoIds.includes(id))) {
      eventsStore.removePhotos(event.id, removedIds);
    }
  }
  closeConfirmModal();
  cancelSelectionMode();
}

async function downloadPhoto(photo: GalleryPhoto) {
  // Session-tab entries hold only a downscaled JPEG preview (the
  // localStorage budget) — the original full-res PNG lives on disk at
  // `path`. Re-read it for the download when possible; fall back to
  // the preview if the file is gone.
  let href = photo.src;
  if (photo.path && window.electronAPI) {
    try {
      const full = await window.electronAPI.readPhoto(photo.path);
      if (full) href = full;
    } catch {
      /* preview fallback */
    }
  }
  const ext = href.startsWith("data:image/jpeg") ? "jpg" : "png";
  const base = photo.name || `photobooth_${Date.now()}`;
  const link = document.createElement("a");
  link.href = href;
  link.download = /\.(png|jpe?g)$/i.test(base) ? base : `${base}.${ext}`;
  link.click();
}

function formatDate(date: Date) {
  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

const retryBusy = ref(false);
const retryNotice = ref("");
const queuePending = ref(pendingUploadCount());
let stopQueueWatch: (() => void) | null = null;

function cloudFailureMessage(
  reason?: CloudReadyReason,
  detail?: string,
): string {
  const base = (() => {
    switch (reason) {
      case "not-configured":
        return "Cloud storage is not configured on this booth (.env / R2 keys).";
      case "timeout":
        return "Cloud storage timed out — check firewall to *.r2.cloudflarestorage.com.";
      case "unreachable":
        return "Cannot reach Cloudflare R2 — check R2 keys on this booth.";
      default:
        return "Cannot reach Cloudflare R2 — check R2 keys on this booth.";
    }
  })();
  const extra = (detail || "").trim();
  return extra ? `${base} (${extra})` : base;
}

function sessionUploadStatus(photo: GalleryPhoto): MediaUploadStatus | "" {
  if (photo.isOriginal) return "";
  if (resolveShareUrl(photo)) return "done";
  const job = jobForSession(photo.sessionId);
  return photo.uploadStatus || job?.status || "";
}

function sessionNeedsRetry(photo: GalleryPhoto): boolean {
  if (photo.isOriginal) return false;
  if (resolveShareUrl(photo)) return false;
  // Disk sessions may lack sessionId until session.json / reupload —
  // still offer retry when we can see a Session folder path.
  return !!(photo.sessionId || sessionFolderRelFromPhoto(photo));
}

const canRetryUploads = computed(
  () =>
    queuePending.value > 0 ||
    store.recentStrips.some(
      (s) => s.uploadStatus === "pending" || s.uploadStatus === "failed",
    ),
);

async function retryUploads(sessionId?: string) {
  if (retryBusy.value) return;
  retryNotice.value = "";
  retryBusy.value = true;
  try {
    if (sessionId) {
      const result = await retrySessionUpload(sessionId);
      if (result.noConnection) {
        retryNotice.value = cloudFailureMessage(result.reason, result.detail);
      } else if (!result.ok) {
        console.warn("[Gallery] Retry upload failed for", sessionId);
        retryNotice.value = "Upload failed — try again or check R2 credentials.";
      } else if (qrPhoto.value?.sessionId === sessionId) {
        const url = resolveShareUrl(qrPhoto.value);
        if (url) {
          qrPhoto.value.shareUrl = url;
          qrDataUrl.value = await encodeQr(url);
        }
      }
    } else {
      const result = await retryPendingUploads();
      if (result.noConnection) {
        retryNotice.value = cloudFailureMessage(result.reason, result.detail);
      } else if (!result.ok) {
        retryNotice.value = "Upload failed — try again or check R2 credentials.";
      }
    }
    queuePending.value = pendingUploadCount();
  } finally {
    retryBusy.value = false;
  }
}

function clearRetryNoticeOnOnline() {
  retryNotice.value = "";
}

watch(
  () =>
    [
      eventsStore.selectedBoothMode ?? "",
      eventsStore.eventsForSelectedMode.map((e) => e.id).join("|"),
    ].join(":"),
  () => {
    focusDefaultEvent();
  },
);

const galleryMainEl = ref<HTMLElement | null>(null);
const gridSentinel = ref<HTMLElement | null>(null);
let gridObserver: IntersectionObserver | null = null;

function sentinelInView(): boolean {
  const root = galleryMainEl.value;
  const el = gridSentinel.value;
  if (!root || !el) return false;
  const box = root.getBoundingClientRect();
  const mark = el.getBoundingClientRect();
  return mark.top < box.bottom + 400 && mark.bottom > box.top;
}

function bindGridObserver() {
  gridObserver?.disconnect();
  gridObserver = null;
  const root = galleryMainEl.value;
  const el = gridSentinel.value;
  if (!root || !el) return;
  gridObserver = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) loadMoreGrid();
    },
    { root, rootMargin: "400px" },
  );
  gridObserver.observe(el);
}

watch([galleryMainEl, gridSentinel], bindGridObserver);

watch(
  () => {
    const paths = selectionMode.value
      ? visibleGridPhotos.value.map((p) => p.path || "")
      : visibleSessions.value.map((s) => s.thumb.path || "");
    return paths.filter(Boolean).join("\n");
  },
  (joined) => {
    if (joined) enqueueThumbs(joined.split("\n"));
  },
  { immediate: true },
);

onMounted(() => {
  eventsStore.load();
  focusDefaultEvent();
  stopQueueWatch = onUploadQueueChange(() => {
    queuePending.value = pendingUploadCount();
  });
  window.addEventListener("online", clearRetryNoticeOnOnline);
  if (isElectron.value) {
    void hydrateSessionFromDisk();
  }
});

onUnmounted(() => {
  hydrateGeneration += 1;
  if (flushTimer) clearTimeout(flushTimer);
  if (perfNoticeClearTimer) clearTimeout(perfNoticeClearTimer);
  thumbQueue.length = 0;
  gridObserver?.disconnect();
  gridObserver = null;
  window.removeEventListener("online", clearRetryNoticeOnOnline);
  stopQueueWatch?.();
  stopQueueWatch = null;
});
</script>

<template>
  <div class="gallery-view">
    <div
      v-if="!eventsStore.selectedBoothMode"
      class="booth-mode-picker"
      role="dialog"
      aria-modal="true"
      aria-labelledby="booth-mode-title"
    >
      <div class="booth-mode-picker__bg" aria-hidden="true"></div>
      <div class="booth-mode-picker__inner">
        <h2 id="booth-mode-title" class="booth-mode-picker__title">
          Choose a photobooth mode
        </h2>
        <p class="booth-mode-picker__desc">
          Pick the product for this night. You’ll choose or create the event next.
        </p>
        <div class="booth-mode-picker__grid">
          <button
            v-for="mode in BOOTH_MODES"
            :key="mode.id"
            type="button"
            class="booth-mode-card"
            :class="`booth-mode-card--${mode.id}`"
            @click="chooseBoothMode(mode.id)"
          >
            <span class="booth-mode-card__icon" aria-hidden="true">
              <!-- Enclose: booth cabin -->
              <svg
                v-if="mode.id === 'enclose'"
                viewBox="0 0 64 64"
                fill="none"
              >
                <rect x="10" y="14" width="44" height="40" rx="3" stroke="currentColor" stroke-width="2.5" />
                <path d="M10 22h44" stroke="currentColor" stroke-width="2.5" />
                <path d="M22 22v32M42 22v32" stroke="currentColor" stroke-width="2" opacity="0.55" />
                <path d="M32 14V8" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" />
                <circle cx="32" cy="6" r="2.5" fill="currentColor" />
                <rect x="26" y="30" width="12" height="16" rx="1.5" stroke="currentColor" stroke-width="2" />
              </svg>
              <!-- Newspaper -->
              <svg
                v-else-if="mode.id === 'newspaper'"
                viewBox="0 0 64 64"
                fill="none"
              >
                <rect x="8" y="12" width="48" height="40" rx="3" stroke="currentColor" stroke-width="2.5" />
                <path d="M14 22h20M14 28h20M14 34h14" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />
                <rect x="38" y="20" width="12" height="12" rx="1.5" stroke="currentColor" stroke-width="2" />
                <path d="M14 42h36M14 48h28" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />
              </svg>
              <!-- Receipt -->
              <svg
                v-else-if="mode.id === 'receipt'"
                viewBox="0 0 64 64"
                fill="none"
              >
                <path
                  d="M20 8h24v44l-4-3-4 3-4-3-4 3-4-3-4 3V8z"
                  stroke="currentColor"
                  stroke-width="2.5"
                  stroke-linejoin="round"
                />
                <path d="M26 18h12M26 24h12M26 30h8M26 36h10" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />
              </svg>
              <!-- Polaroid -->
              <svg
                v-else
                viewBox="0 0 64 64"
                fill="none"
              >
                <rect x="14" y="8" width="36" height="48" rx="3" stroke="currentColor" stroke-width="2.5" />
                <rect x="20" y="14" width="24" height="24" rx="1.5" stroke="currentColor" stroke-width="2" />
                <circle cx="32" cy="26" r="5" stroke="currentColor" stroke-width="2" />
                <path d="M24 48h16" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />
              </svg>
            </span>
            <span class="booth-mode-card__label">{{ mode.label }}</span>
            <span class="booth-mode-card__blurb">{{ mode.blurb }}</span>
          </button>
        </div>
      </div>
    </div>

    <template v-else>
    <aside class="gallery-events" aria-label="Gallery events">
      <div class="gallery-events__head">
        <h2 class="gallery-events__title">
          Events
          <span class="gallery-events__total">{{ eventsStore.eventsForSelectedMode.length }}</span>
        </h2>
        <button
          type="button"
          class="gallery-icon-btn gallery-icon-btn--accent"
          title="New event"
          aria-label="New event"
          @click="openCreateEvent"
        >
          <svg class="gallery-icon-btn__svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />
          </svg>
        </button>
      </div>
      <input
        v-if="eventsStore.eventsForSelectedMode.length > 5"
        v-model="eventSearch"
        type="search"
        class="gallery-events__search"
        placeholder="Search events"
        aria-label="Search events"
      />
      <div ref="eventsListEl" class="gallery-events__list">
        <button
          v-for="event in visibleEvents"
          :key="event.id"
          type="button"
          class="gallery-event-item"
          :class="{
            'gallery-event-item--active': eventsStore.selectedEventId === event.id,
            'gallery-event-item--launched': eventsStore.activeEventId === event.id,
          }"
          :title="event.description || event.name"
          @click="
            eventsStore.selectEvent(event.id);
            closeSession();
            cancelSelectionMode();
          "
        >
          <span class="gallery-event-item__text">
            <span class="gallery-event-item__name">
              <span
                v-if="eventsStore.activeEventId === event.id"
                class="gallery-event-item__live"
              >Live</span>
              {{ event.name }}
            </span>
            <span class="gallery-event-item__date">{{ eventMetaLine(event) }}</span>
          </span>
        </button>
      </div>
      <p v-if="!eventsStore.eventsForSelectedMode.length" class="gallery-events__empty">
        No events for this mode yet — tap + to create one.
      </p>
      <p v-else-if="!visibleEvents.length" class="gallery-events__empty">
        No events match “{{ eventSearch }}”.
      </p>
    </aside>

    <div class="gallery-main" ref="galleryMainEl">
    <div class="gallery-header">
      <div class="gallery-header-left">
        <div class="gallery-current">
          <p class="gallery-mode-chip">
            <span>{{ boothModeLabel(eventsStore.selectedBoothMode) }}</span>
            <button
              type="button"
              class="gallery-mode-chip__change"
              @click="changeBoothMode"
            >
              Change mode
            </button>
          </p>
          <h2 class="gallery-current__title">
            <template v-if="isAddingExisting">
              Add to {{ eventsStore.selectedEvent?.name || "event" }}
            </template>
            <template v-else>
              {{ eventsStore.selectedEvent?.name || "Events" }}
            </template>
          </h2>
          <p v-if="isAddingExisting" class="gallery-current__desc">
            Choose existing Session or Saved photos to attach.
          </p>
          <template v-else-if="eventsStore.selectedEvent">
            <p class="gallery-current__meta">
              <span
                v-if="eventsStore.activeEventId === eventsStore.selectedEvent.id"
                class="gallery-event-item__live"
              >Live</span>
              {{ eventMetaLine(eventsStore.selectedEvent) }}
              · {{ eventCountLabel(eventsStore.selectedEvent.id) }} files
            </p>
            <p
              v-if="eventsStore.selectedEvent.description"
              class="gallery-current__desc"
            >
              {{ eventsStore.selectedEvent.description }}
            </p>
          </template>
        </div>
        <div class="view-toggle" v-if="isElectron && isAddingExisting">
          <button
            class="toggle-btn"
            :class="{ active: viewMode === 'session' }"
            @click="viewMode = 'session'"
          >
            Session ({{ sessionPhotoCount }})
          </button>
          <button
            class="toggle-btn"
            :class="{ active: viewMode === 'saved' }"
            @click="
              viewMode = 'saved';
              if (!savedPhotos.length) loadSavedPhotos();
            "
          >
            Saved ({{ savedPhotos.length }})
          </button>
        </div>
      </div>
      <div
        class="gallery-header-right"
        v-if="
          gridSessions.length > 0 ||
          gridPhotos.length > 0 ||
          canRetryUploads ||
          eventsStore.selectedEvent ||
          selectionMode
        "
      >
        <template v-if="!selectionMode">
          <template v-if="eventsStore.selectedEvent">
            <button
              v-if="eventsStore.activeEventId === eventsStore.selectedEvent.id"
              type="button"
              class="gallery-text-btn"
              title="End launch"
              @click="stopLaunchedEvent"
            >
              <svg class="gallery-icon-btn__svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor" />
              </svg>
              End
            </button>
            <button
              v-else
              type="button"
              class="gallery-text-btn gallery-text-btn--accent"
              title="Launch event"
              @click="launchSelectedEvent"
            >
              <svg class="gallery-icon-btn__svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path d="M8 5.5v13l11-6.5L8 5.5z" fill="currentColor" />
              </svg>
              Launch
            </button>
            <button
              type="button"
              class="gallery-icon-btn gallery-icon-btn--accent"
              title="Add existing photos"
              aria-label="Add existing photos"
              @click="startAddToEvent"
            >
              <svg class="gallery-icon-btn__svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path d="M4 8h3l1.5-2h7L17 8h3v11H4V8z" stroke="currentColor" stroke-width="2" stroke-linejoin="round" />
                <path d="M12 12v5M9.5 14.5H14.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
              </svg>
            </button>
            <button
              v-if="displayPhotos.length > 0"
              type="button"
              class="gallery-icon-btn"
              title="Remove from event"
              aria-label="Remove from event"
              @click="startRemoveFromEvent"
            >
              <svg class="gallery-icon-btn__svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path d="M4 8h3l1.5-2h7L17 8h3v11H4V8z" stroke="currentColor" stroke-width="2" stroke-linejoin="round" />
                <path d="M9.5 14.5H14.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
              </svg>
            </button>
            <button
              type="button"
              class="gallery-icon-btn"
              title="Edit event"
              aria-label="Edit event"
              @click="openEditEvent"
            >
              <svg class="gallery-icon-btn__svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path d="M4 20h4l10.5-10.5-4-4L4 16v4z" stroke="currentColor" stroke-width="2" stroke-linejoin="round" />
                <path d="M12.5 7.5l4 4" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
              </svg>
            </button>
            <button
              type="button"
              class="gallery-icon-btn gallery-icon-btn--danger"
              title="Delete event"
              aria-label="Delete event"
              @click="askDeleteEvent"
            >
              <svg class="gallery-icon-btn__svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path d="M4 7h16" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
                <path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" stroke="currentColor" stroke-width="2" />
                <path d="M8 7l.8 12h6.4L16 7" stroke="currentColor" stroke-width="2" stroke-linejoin="round" />
                <path d="M10 4h4" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
                <circle cx="18.5" cy="5.5" r="3.2" fill="#f8e8e8" stroke="currentColor" stroke-width="1.6" />
                <path d="M17.3 5.5h2.4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
              </svg>
            </button>
          </template>
          <button
            type="button"
            class="gallery-icon-btn gallery-icon-btn--accent"
            title="Retry upload"
            aria-label="Retry upload"
            :disabled="retryBusy || !canRetryUploads"
            @click="retryUploads()"
          >
            <svg class="gallery-icon-btn__svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M20 12a8 8 0 1 1-2.2-5.5M20 5v5h-5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </button>
          <button
            v-if="displayPhotos.length > 0"
            type="button"
            class="gallery-icon-btn gallery-icon-btn--accent"
            title="Reprint"
            aria-label="Reprint"
            @click="startSelectionMode('reprint')"
          >
            <svg class="gallery-icon-btn__svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M7 8V4h10v4M7 16H5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-2" stroke="currentColor" stroke-width="2" stroke-linejoin="round" />
              <rect x="7" y="14" width="10" height="6" rx="1" stroke="currentColor" stroke-width="2" />
            </svg>
          </button>
          <button
            v-if="displayPhotos.length > 0"
            type="button"
            class="gallery-icon-btn gallery-icon-btn--danger"
            title="Delete photos"
            aria-label="Delete photos"
            @click="startSelectionMode('delete')"
          >
            <svg class="gallery-icon-btn__svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M4 8h3l1.5-2h7L17 8h3v11H4V8z" stroke="currentColor" stroke-width="2" stroke-linejoin="round" />
              <circle cx="12" cy="13.5" r="2.6" stroke="currentColor" stroke-width="2" />
              <path d="M7 18l10-10" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />
            </svg>
          </button>
        </template>
        <template v-else>
          <button
            type="button"
            class="gallery-icon-btn"
            title="Cancel"
            aria-label="Cancel"
            @click="cancelSelectionMode"
          >
            <svg class="gallery-icon-btn__svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />
            </svg>
          </button>
          <button
            type="button"
            class="gallery-icon-btn"
            :title="allSelected ? 'Deselect all' : 'Select all'"
            :aria-label="allSelected ? 'Deselect all' : 'Select all'"
            @click="toggleSelectAll"
          >
            <svg class="gallery-icon-btn__svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <rect x="4" y="4" width="16" height="16" rx="2" stroke="currentColor" stroke-width="2" />
              <path
                v-if="allSelected"
                d="M8 12l3 3 5-5"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </button>
          <button
            v-if="selectionMode === 'reprint'"
            type="button"
            class="gallery-icon-btn gallery-icon-btn--accent"
            :disabled="!hasSelection"
            :title="`Reprint ${selectedCount} selected`"
            :aria-label="`Reprint ${selectedCount} selected`"
            @click="openConfirmModal('reprint')"
          >
            <svg class="gallery-icon-btn__svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M7 8V4h10v4M7 16H5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-2" stroke="currentColor" stroke-width="2" stroke-linejoin="round" />
              <rect x="7" y="14" width="10" height="6" rx="1" stroke="currentColor" stroke-width="2" />
            </svg>
            <span v-if="hasSelection" class="gallery-icon-btn__badge">{{ selectedCount }}</span>
          </button>
          <button
            v-else-if="selectionMode === 'delete'"
            type="button"
            class="gallery-icon-btn gallery-icon-btn--danger"
            :disabled="!hasSelection"
            :title="`Delete ${selectedCount} selected`"
            :aria-label="`Delete ${selectedCount} selected`"
            @click="openConfirmModal('delete')"
          >
            <svg class="gallery-icon-btn__svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M4 8h3l1.5-2h7L17 8h3v11H4V8z" stroke="currentColor" stroke-width="2" stroke-linejoin="round" />
              <circle cx="12" cy="13.5" r="2.6" stroke="currentColor" stroke-width="2" />
              <path d="M7 18l10-10" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />
            </svg>
            <span v-if="hasSelection" class="gallery-icon-btn__badge">{{ selectedCount }}</span>
          </button>
          <button
            v-else-if="selectionMode === 'add-to-event'"
            type="button"
            class="gallery-icon-btn gallery-icon-btn--accent"
            :disabled="!hasSelection"
            :title="`Add ${selectedCount} to event`"
            :aria-label="`Add ${selectedCount} to event`"
            @click="applyAddToEvent"
          >
            <svg class="gallery-icon-btn__svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />
            </svg>
            <span v-if="hasSelection" class="gallery-icon-btn__badge">{{ selectedCount }}</span>
          </button>
          <button
            v-else
            type="button"
            class="gallery-icon-btn"
            :disabled="!hasSelection"
            :title="`Remove ${selectedCount} from event`"
            :aria-label="`Remove ${selectedCount} from event`"
            @click="applyRemoveFromEvent"
          >
            <svg class="gallery-icon-btn__svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M5 12h14" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />
            </svg>
            <span v-if="hasSelection" class="gallery-icon-btn__badge">{{ selectedCount }}</span>
          </button>
        </template>
      </div>
    </div>
    <p
      v-if="selectionMode === 'add-to-event'"
      class="gallery-selection-hint"
      role="status"
    >
      Pick existing gallery photos to add to
      {{ eventsStore.selectedEvent?.name || "this event" }}.
    </p>
    <p
      v-else-if="selectionMode === 'remove-from-event'"
      class="gallery-selection-hint"
      role="status"
    >
      Select photos to unlink from this event. Files stay on disk.
    </p>
    <p
      v-if="retryNotice"
      class="gallery-retry-notice"
      role="status"
    >
      {{ retryNotice }}
    </p>
    <p
      v-if="perfNotice"
      class="gallery-retry-notice gallery-perf-notice"
      role="alert"
    >
      {{ perfNotice }}
    </p>

    <!-- Loading State (only while browsing the full catalog to add) -->
    <div
      v-if="isAddingExisting && viewMode === 'saved' && isLoading"
      class="loading-state"
    >
      <div class="spinner"></div>
      <p>Loading photos...</p>
    </div>

    <div v-else-if="!eventsStore.selectedEvent" class="empty-state">
      <h2>No event selected</h2>
      <p>Create an event to collect captures for a shoot night.</p>
      <button type="button" class="btn btn-reprint" @click="openCreateEvent">
        New event
      </button>
    </div>
    <div
      v-else-if="isAddingExisting && catalogPhotos.length === 0"
      class="empty-state"
    >
      <h2>No Photos Yet</h2>
      <p v-if="viewMode === 'session'">Take some photos first, then add them here.</p>
      <p v-else>Saved photos will appear here to attach.</p>
      <button type="button" class="btn btn-secondary" @click="cancelSelectionMode">
        Back to event
      </button>
    </div>
    <div
      v-else-if="isAddingExisting && addablePhotos.length === 0"
      class="empty-state"
    >
      <h2>No more photos to add</h2>
      <p>Every photo in this tab is already in the event.</p>
      <button type="button" class="btn btn-secondary" @click="cancelSelectionMode">
        Done
      </button>
    </div>
    <div
      v-else-if="
        (!selectionMode && gridSessions.length === 0) ||
        (selectionMode && gridPhotos.length === 0)
      "
      class="empty-state"
    >
      <h2>No photos in this event</h2>
      <p>
        Launch the booth to capture into this event, or add existing pictures
        from Session / Saved.
      </p>
      <button type="button" class="btn btn-reprint" @click="startAddToEvent">
        Add photos
      </button>
    </div>

    <!-- Browse: one thumbnail per session -->
    <div v-else-if="!selectionMode" class="photo-grid">
      <div
        v-for="session in visibleSessions"
        :key="session.key"
        class="photo-card session-card"
        @click="openSession(session)"
      >
        <img
          v-if="previewSrc(session.thumb)"
          :src="previewSrc(session.thumb)"
          :alt="session.label"
          class="photo-thumb"
          loading="lazy"
          decoding="async"
        />
        <div v-else class="photo-thumb photo-thumb--placeholder" aria-hidden="true" />
        <span
          v-if="session.boothMode"
          class="session-type-badge"
          :class="`session-type-badge--${session.boothMode}`"
        >{{ boothModeShort(session.boothMode) }}</span>
        <span class="photo-badge">{{ session.count }} photo{{ session.count === 1 ? "" : "s" }}</span>
        <div class="photo-overlay photo-overlay--always">
          <span class="photo-date">{{ session.label }}</span>
        </div>
      </div>
      <div v-if="gridHasMore" ref="gridSentinel" class="photo-grid-more" />
    </div>

    <!-- Selection modes: individual photos (add / remove / reprint / delete) -->
    <div v-else class="photo-grid">
      <div
        v-for="photo in visibleGridPhotos"
        :key="photo.id"
        class="photo-card"
        :class="{
          'photo-card--selected': isSelected(photo),
          'photo-card--selection-mode': selectionMode,
        }"
        @click="toggleSelected(photo, $event)"
      >
        <input
          type="checkbox"
          class="photo-card-checkbox"
          :checked="isSelected(photo)"
          @click.stop="toggleSelected(photo, $event)"
        />
        <img
          v-if="previewSrc(photo)"
          :src="previewSrc(photo)"
          :alt="photo.name"
          class="photo-thumb"
          loading="lazy"
          decoding="async"
        />
        <div v-else class="photo-thumb photo-thumb--placeholder" aria-hidden="true" />
        <span
          v-if="sessionUploadStatus(photo) === 'pending' || sessionUploadStatus(photo) === 'uploading'"
          class="photo-badge photo-badge--pending"
        >Pending upload</span>
        <span
          v-else-if="sessionUploadStatus(photo) === 'failed'"
          class="photo-badge photo-badge--failed"
        >Upload failed</span>
        <span v-else-if="photo.isOriginal" class="photo-badge photo-badge--original">Original</span>
        <span v-else-if="photo.isComposite" class="photo-badge">Printed</span>
        <div class="photo-overlay">
          <span class="photo-date">{{ formatDate(photo.timestamp) }}</span>
        </div>
      </div>
      <div v-if="gridHasMore" ref="gridSentinel" class="photo-grid-more" />
    </div>

    <!-- Session dialog: all photos in that session -->
    <div
      v-if="selectedSession"
      class="photo-modal session-modal"
      @click="closeSession"
    >
      <div class="modal-content session-modal-content" @click.stop>
        <button type="button" class="close-btn" @click="closeSession">✕</button>
        <h2 class="session-modal-title">{{ selectedSession.label }}</h2>
        <p class="session-modal-meta">
          <span
            v-if="selectedSession.boothMode"
            class="session-type-chip"
            :class="`session-type-badge--${selectedSession.boothMode}`"
          >{{ boothModeShort(selectedSession.boothMode) }}</span>
          {{ selectedSession.count }} photo{{
            selectedSession.count === 1 ? "" : "s"
          }}
          · {{ formatDate(selectedSession.timestamp) }}
        </p>
        <div class="session-photo-grid">
          <button
            v-for="photo in selectedSession.photos"
            :key="photo.id"
            type="button"
            class="session-photo-tile"
            @click="openPhoto(photo)"
          >
            <img v-if="previewSrc(photo)" :src="previewSrc(photo)" :alt="photo.name" />
            <span
              v-if="photo.isComposite"
              class="photo-badge"
            >Printed</span>
            <span
              v-else-if="photo.isOriginal"
              class="photo-badge photo-badge--original"
            >Original</span>
            <span class="session-photo-tile__name">{{ photo.name }}</span>
          </button>
        </div>
      </div>
    </div>

    <!-- Photo Viewer Modal (from session dialog) -->
    <div v-if="selectedPhoto" class="photo-modal photo-modal--nested" @click="closePhoto">
      <div class="modal-content" @click.stop>
        <button class="close-btn" @click="closePhoto">✕</button>

        <img
          :src="selectedPhoto.src"
          :alt="selectedPhoto.name"
          class="modal-image"
        />

        <div class="modal-info">
          <p class="modal-date">{{ formatDate(selectedPhoto.timestamp) }}</p>
          <p v-if="selectedPhoto.isOriginal" class="modal-original-note">
            Unfiltered original — saved locally, not uploaded.
          </p>
          <p v-if="selectedPhoto.path" class="modal-path">
            {{ selectedPhoto.path }}
          </p>
        </div>

        <p
          v-if="retryNotice || fixVideoNotice"
          class="gallery-retry-notice gallery-retry-notice--modal"
          role="status"
        >
          {{ fixVideoNotice || retryNotice }}
        </p>
        <div class="modal-actions">
          <button
            v-if="!selectedPhoto.isOriginal"
            type="button"
            class="btn btn-reprint"
            @click="openReprintForPhoto(selectedPhoto)"
          >
            Reprint
          </button>
          <button
            v-if="!selectedPhoto.isOriginal"
            type="button"
            class="btn btn-secondary"
            @click="showQr(selectedPhoto)"
          >
            Show QR
          </button>
          <button
            v-if="!selectedPhoto.isOriginal && sessionFolderRelFromPhoto(selectedPhoto)"
            type="button"
            class="btn btn-reprint"
            :disabled="fixVideoBusy"
            @click="fixSessionVideo(selectedPhoto)"
          >
            {{ fixVideoBusy ? "Fixing video…" : "Fix video" }}
          </button>
          <button
            v-if="sessionNeedsRetry(selectedPhoto)"
            type="button"
            class="btn btn-reprint"
            :disabled="retryBusy"
            @click="retryUploads(selectedPhoto.sessionId)"
          >
            {{ retryBusy ? "Uploading…" : "Retry Upload" }}
          </button>
          <button
            type="button"
            class="btn btn-secondary"
            @click="downloadPhoto(selectedPhoto)"
          >
            Download
          </button>
          <button
            type="button"
            class="btn btn-danger"
            @click="openDeleteForPhoto(selectedPhoto)"
          >
            Delete
          </button>
        </div>
      </div>
    </div>

    <!-- Digital-copies QR for a past session -->
    <div v-if="qrPhoto" class="photo-modal confirm-modal" @click="closeQr">
      <div class="modal-content confirm-content" @click.stop>
        <h2 class="confirm-title">Digital copies</h2>
        <template v-if="qrDataUrl">
          <img :src="qrDataUrl" alt="QR code for the digital copies" class="gallery-qr" />
          <p class="gallery-qr-hint">Scan to open this session's photos.</p>
          <p class="gallery-qr-url">{{ qrPhoto.shareUrl }}</p>
        </template>
        <p v-else-if="qrBusy || retryBusy" class="gallery-qr-hint">
          {{ retryBusy ? "Uploading digital copies…" : "Building QR…" }}
        </p>
        <p v-else class="gallery-qr-hint">
          No online link for this session — the upload is pending or didn't
          complete (the booth may have been offline). Photos are still here —
          tap Reupload, or use Download / Reprint.
        </p>
        <p
          v-if="retryNotice"
          class="gallery-retry-notice gallery-retry-notice--modal"
          role="status"
        >
          {{ retryNotice }}
        </p>
        <div class="modal-actions">
          <button
            v-if="qrPhoto && !qrDataUrl"
            type="button"
            class="btn btn-reprint"
            :disabled="retryBusy || qrBusy"
            @click="reuploadForQrPhoto(qrPhoto)"
          >
            {{ retryBusy ? "Uploading…" : "Reupload" }}
          </button>
          <button type="button" class="btn btn-secondary" @click="closeQr">Close</button>
        </div>
      </div>
    </div>

    <!-- Confirmation Modal (Reprint / Delete) -->
    <div
      v-if="confirmAction"
      class="photo-modal confirm-modal"
      @click="closeConfirmModal"
    >
      <div class="modal-content confirm-content" @click.stop>
        <h2 class="confirm-title">
          {{
            confirmAction === "reprint" ? "Reprint photos?" : "Delete photos?"
          }}
        </h2>
        <p class="confirm-message">
          <template v-if="confirmAction === 'reprint'">
            Reprint {{ selectedCount }} photo(s). How many copies of each?
          </template>
          <template v-else>
            Permanently delete {{ selectedCount }} photo(s)? This cannot be
            undone.
          </template>
        </p>
        <div v-if="confirmAction === 'reprint'" class="confirm-reprint-stepper">
          <span class="confirm-reprint-label">Number of reprints</span>
          <div class="confirm-reprint-controls">
            <button
              type="button"
              class="stepper-btn"
              aria-label="Decrease"
              @click="decrementReprintCount"
            >
              −
            </button>
            <span class="stepper-value">{{ reprintCount }}</span>
            <button
              type="button"
              class="stepper-btn"
              aria-label="Increase"
              @click="incrementReprintCount"
            >
              +
            </button>
          </div>
        </div>
        <div class="confirm-actions">
          <button
            type="button"
            class="btn btn-secondary"
            @click="closeConfirmModal"
          >
            Cancel
          </button>
          <button
            v-if="confirmAction === 'reprint'"
            type="button"
            class="btn btn-reprint"
            @click="confirmReprint"
          >
            Reprint
          </button>
          <button
            v-else
            type="button"
            class="btn btn-danger"
            @click="deleteSelectedPhotos"
          >
            Delete
          </button>
        </div>
      </div>
    </div>

    <AdminFormModal
      v-model:open="showEventForm"
      :title="editingEventId ? 'Edit event' : 'New event'"
      :description="
        (boothModeLabel(eventsStore.selectedBoothMode)
          ? boothModeLabel(eventsStore.selectedBoothMode) + ' — '
          : '') +
        'Captures from Launch go here. You can also attach existing Session or Saved photos.'
      "
    >
      <div class="event-form">
        <label class="event-form__label">
          Name
          <input
            v-model="eventFormName"
            type="text"
            class="event-form__input"
            maxlength="80"
            placeholder="e.g. Wedding — May"
            @keydown.enter.prevent="saveEventForm"
          />
        </label>
        <label class="event-form__label">
          Date
          <input v-model="eventFormDate" type="date" class="event-form__input" />
        </label>
        <label class="event-form__label">
          Description
          <textarea
            v-model="eventFormDescription"
            class="event-form__input event-form__textarea"
            rows="3"
            maxlength="240"
            placeholder="Optional notes"
          />
        </label>
        <p v-if="eventFormError" class="event-form__error">{{ eventFormError }}</p>
        <div class="event-form__actions">
          <button type="button" class="btn btn-secondary" @click="closeEventForm">
            Cancel
          </button>
          <button type="button" class="btn btn-reprint" @click="saveEventForm">
            {{ editingEventId ? "Save" : "Create" }}
          </button>
        </div>
      </div>
    </AdminFormModal>

    <div
      v-if="confirmDeleteEvent"
      class="photo-modal confirm-modal"
      @click="confirmDeleteEvent = false"
    >
      <div class="modal-content confirm-content" @click.stop>
        <h2 class="confirm-title">Delete event?</h2>
        <p class="confirm-message">
          Remove “{{ eventsStore.selectedEvent?.name }}”? Photos are not deleted
          from disk — only this event grouping is removed.
        </p>
        <div class="confirm-actions">
          <button
            type="button"
            class="btn btn-secondary"
            @click="confirmDeleteEvent = false"
          >
            Cancel
          </button>
          <button
            type="button"
            class="btn btn-danger"
            @click="confirmDeleteEventAction"
          >
            Delete event
          </button>
        </div>
      </div>
    </div>
    </div>
    </template>
  </div>
</template>

<style scoped>
/* Beat AdminPanel's `.admin-main > * { flex-direction: column }` so
   events stay on the left and the photo grid stays on the right. */
.gallery-view {
  height: 100%;
  width: 100%;
  display: flex !important;
  flex-direction: row !important;
  flex-wrap: nowrap;
  align-items: stretch;
  background: transparent;
  padding: 0;
  overflow: hidden;
  gap: 0;
}

.booth-mode-picker {
  position: fixed;
  inset: 0;
  z-index: 1200;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: clamp(1.25rem, 3vw, 2.5rem);
  overflow: auto;
}

.booth-mode-picker__bg {
  position: absolute;
  inset: 0;
  background:
    radial-gradient(ellipse at 12% 8%, rgba(224, 180, 90, 0.28), transparent 42%),
    radial-gradient(ellipse at 88% 92%, rgba(59, 42, 20, 0.14), transparent 48%),
    linear-gradient(160deg, #efe2c8 0%, #f7efe3 42%, #e8d7b8 100%);
}

.booth-mode-picker__inner {
  position: relative;
  z-index: 1;
  width: min(1100px, 100%);
  min-height: min(720px, 100%);
  display: flex;
  flex-direction: column;
  justify-content: center;
}

.booth-mode-picker__title {
  margin: 0 0 0.55rem;
  font-family: var(--font-display);
  font-size: clamp(2.1rem, 4.2vw, 3.25rem);
  font-weight: 700;
  color: var(--color-brown-dark, #3b2a14);
  text-align: center;
  line-height: 1.1;
}

.booth-mode-picker__desc {
  margin: 0 auto 2rem;
  max-width: 34rem;
  color: #8a6f4f;
  font-size: clamp(1rem, 1.5vw, 1.15rem);
  line-height: 1.45;
  text-align: center;
}

.booth-mode-picker__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: clamp(0.9rem, 2vw, 1.35rem);
}

.booth-mode-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.55rem;
  min-height: clamp(11rem, 22vh, 15rem);
  padding: 1.5rem 1.25rem;
  text-align: center;
  border: 2px solid #dcc9ad;
  border-radius: 18px;
  background: linear-gradient(180deg, #fffaf2 0%, #f3e6d0 100%);
  color: #3b2a14;
  cursor: pointer;
  transition: border-color 0.18s ease, transform 0.18s ease, box-shadow 0.18s ease, background 0.18s ease;
}

.booth-mode-card:hover,
.booth-mode-card:focus-visible {
  border-color: #c2822e;
  background: linear-gradient(180deg, #fffdf8 0%, #f7ebda 100%);
  box-shadow: 0 16px 36px rgba(59, 42, 20, 0.16);
  transform: translateY(-4px) scale(1.01);
  outline: none;
}

.booth-mode-card__icon {
  display: grid;
  place-items: center;
  width: clamp(4.25rem, 8vw, 5.5rem);
  height: clamp(4.25rem, 8vw, 5.5rem);
  margin-bottom: 0.25rem;
  border-radius: 1.15rem;
  background: rgba(224, 180, 90, 0.18);
  color: #8a5318;
}

.booth-mode-card__icon svg {
  width: 62%;
  height: 62%;
}

.booth-mode-card--enclose .booth-mode-card__icon {
  background: rgba(122, 74, 18, 0.12);
  color: #6b3f12;
}

.booth-mode-card--newspaper .booth-mode-card__icon {
  background: rgba(70, 90, 120, 0.12);
  color: #3d4f6b;
}

.booth-mode-card--receipt .booth-mode-card__icon {
  background: rgba(90, 120, 70, 0.14);
  color: #456335;
}

.booth-mode-card--polaroid .booth-mode-card__icon {
  background: rgba(160, 70, 70, 0.12);
  color: #8a3a3a;
}

.booth-mode-card__label {
  font-family: var(--font-display);
  font-size: clamp(1.25rem, 2.2vw, 1.65rem);
  font-weight: 700;
  line-height: 1.15;
}

.booth-mode-card__blurb {
  max-width: 16rem;
  font-size: clamp(0.9rem, 1.3vw, 1rem);
  color: #8a6f4f;
  line-height: 1.35;
}

@media (max-width: 720px) {
  .booth-mode-picker__grid {
    grid-template-columns: 1fr;
  }

  .booth-mode-card {
    min-height: 9.5rem;
  }
}

.gallery-mode-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.65rem;
  margin: 0 0 0.45rem;
  padding: 0.25rem 0.35rem 0.25rem 0.7rem;
  border-radius: 999px;
  background: rgba(224, 180, 90, 0.2);
  border: 1px solid rgba(194, 130, 46, 0.35);
  color: #7a4a12;
  font-size: 0.82rem;
  font-weight: 700;
}

.gallery-mode-chip__change {
  border: 0;
  border-radius: 999px;
  padding: 0.2rem 0.65rem;
  background: #fffaf2;
  color: #3b2a14;
  font: inherit;
  font-size: 0.75rem;
  font-weight: 700;
  cursor: pointer;
}

.gallery-mode-chip__change:hover {
  background: #fff;
}

.gallery-events {
  --evt-bg: #f7efe3;
  --evt-bg-soft: #fffaf2;
  --evt-line: #dcc9ad;
  --evt-text: #3b2a14;
  --evt-muted: #8a6f4f;
  --evt-gold: #e0b45a;
  --evt-gold-deep: #c2822e;
  flex: 0 0 260px;
  width: 260px;
  max-width: 260px;
  align-self: stretch;
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  padding: 1rem 0.75rem;
  border-right: 2px solid var(--evt-line);
  background: linear-gradient(180deg, #fffaf2 0%, var(--evt-bg) 100%);
  overflow-x: hidden;
  overflow-y: auto;
  color: var(--evt-text);
}

.gallery-events__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  margin-bottom: 0.5rem;
}

.gallery-events__title {
  margin: 0;
  font-family: var(--font-display);
  font-size: 1.1rem;
  font-weight: 700;
  color: var(--evt-text);
  letter-spacing: 0.04em;
}

.gallery-text-btn {
  height: 42px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.4rem;
  padding: 0 0.85rem 0 0.7rem;
  border: 2px solid var(--color-brown-light);
  border-radius: 10px;
  background: var(--color-cream);
  color: var(--color-brown-dark);
  cursor: pointer;
  flex: 0 0 auto;
  font-family: var(--font-display);
  font-size: 0.9rem;
  font-weight: 700;
  letter-spacing: 0.02em;
  transition:
    background 0.15s ease,
    border-color 0.15s ease,
    color 0.15s ease;
}

.gallery-text-btn:hover:not(:disabled) {
  border-color: var(--color-brown);
  background: #fff8ea;
}

.gallery-text-btn--accent {
  background: #e8c56b;
  border-color: #d4ae4f;
  color: #3b2a14;
}

.gallery-text-btn--accent:hover:not(:disabled) {
  background: #f0d27a;
  border-color: #c2822e;
}

.gallery-icon-btn {
  position: relative;
  width: 42px;
  height: 42px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 2px solid var(--color-brown-light);
  border-radius: 10px;
  background: var(--color-cream);
  color: var(--color-brown-dark);
  cursor: pointer;
  flex: 0 0 auto;
  transition:
    background 0.15s ease,
    border-color 0.15s ease,
    color 0.15s ease;
}

.gallery-icon-btn:hover:not(:disabled) {
  border-color: var(--color-brown);
  background: #fff8ea;
}

.gallery-icon-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.gallery-icon-btn--accent {
  background: #e8c56b;
  border-color: #d4ae4f;
  color: #3b2a14;
}

.gallery-icon-btn--accent:hover:not(:disabled) {
  background: #f0d27a;
  border-color: #c2822e;
}

.gallery-icon-btn--danger {
  color: #8a2b2b;
  border-color: #d4a0a0;
  background: #f8e8e8;
}

.gallery-icon-btn--danger:hover:not(:disabled) {
  background: #f3d4d4;
  border-color: #8a2b2b;
}

.gallery-icon-btn__svg {
  width: 1.25rem;
  height: 1.25rem;
  display: block;
}

.gallery-icon-btn__badge {
  position: absolute;
  top: -6px;
  right: -6px;
  min-width: 1.15rem;
  height: 1.15rem;
  padding: 0 0.28rem;
  border-radius: 999px;
  background: #683017;
  color: #fff;
  font-size: 0.7rem;
  font-weight: 700;
  line-height: 1.15rem;
  text-align: center;
}

.gallery-events__total {
  margin-left: 0.35rem;
  padding: 0.05rem 0.45rem;
  border-radius: 999px;
  background: rgba(194, 130, 46, 0.18);
  font-family: var(--font-body);
  font-size: 0.75rem;
  font-weight: 700;
  letter-spacing: 0;
  vertical-align: middle;
}

.gallery-events__search {
  width: 100%;
  box-sizing: border-box;
  margin-bottom: 0.25rem;
  padding: 0.45rem 0.65rem;
  border: 1px solid var(--evt-line);
  border-radius: 8px;
  background: #fff;
  font-family: var(--font-body);
  font-size: 0.85rem;
  color: var(--evt-text);
}

.gallery-events__search:focus {
  outline: none;
  border-color: var(--evt-gold-deep);
}

.gallery-events__list {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}

.gallery-event-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  width: 100%;
  padding: 0.5rem 0.7rem;
  border: 1px solid transparent;
  border-radius: 9px;
  background: transparent;
  color: #5c4033;
  text-align: left;
  cursor: pointer;
  font-family: var(--font-body);
  transition:
    background 0.15s ease,
    border-color 0.15s ease,
    color 0.15s ease;
}

.gallery-event-item:hover {
  background: rgba(194, 130, 46, 0.14);
  border-color: var(--evt-line);
}

.gallery-event-item--active,
.gallery-event-item--active:hover {
  background: #3b2a14;
  border-color: #2a1d12;
  color: #f7efe3;
  box-shadow: inset 3px 0 0 var(--evt-gold-deep);
}

.gallery-event-item--launched:not(.gallery-event-item--active) {
  border-color: var(--evt-gold-deep);
}

.gallery-event-item__live {
  display: inline-block;
  margin-right: 0.3rem;
  padding: 0.05rem 0.35rem;
  border-radius: 999px;
  background: var(--evt-gold-deep);
  color: #fff8ea;
  font-size: 0.65rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  vertical-align: middle;
}

.gallery-event-item__text {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 0.1rem;
}

.gallery-event-item__name {
  font-weight: 700;
  font-size: 0.92rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: inherit;
}

.gallery-event-item__date {
  font-size: 0.75rem;
  color: #8a6f4f;
}

.gallery-event-item--active .gallery-event-item__date {
  color: #e0d0b8;
}

.gallery-current__meta {
  margin: 0;
  font-family: var(--font-body);
  font-size: 0.85rem;
  color: var(--color-brown);
}

/* Portrait or narrow window: events become a scrollable strip above the photos. */
@media (max-width: 1100px) {
  .gallery-view {
    flex-direction: column !important;
  }
}

html[data-orientation="portrait"] .gallery-view {
  flex-direction: column !important;
}

@media (max-width: 1100px) {
  .gallery-events {
    flex: 0 0 auto;
    width: auto;
    max-width: none;
    flex-direction: row;
    align-items: center;
    gap: 0.5rem;
    padding: 0.6rem 0.9rem;
    border-right: 0;
    border-bottom: 2px solid var(--evt-line);
    overflow: hidden;
  }

  .gallery-events__head {
    flex: 0 0 auto;
    gap: 0.5rem;
    margin: 0;
  }

  .gallery-events__search {
    flex: 0 0 9rem;
    margin: 0;
  }

  .gallery-events__list {
    flex: 1 1 auto;
    flex-direction: row;
    overflow-x: auto;
    min-width: 0;
    padding-bottom: 2px;
  }

  .gallery-event-item {
    flex: 0 0 auto;
    width: auto;
    max-width: 15rem;
  }

  .gallery-event-item:not(.gallery-event-item--active) {
    border-color: var(--evt-line);
    background: #fffaf2;
  }

  .gallery-events__empty {
    margin: 0;
  }

  .gallery-main {
    padding: 1rem;
  }
}

html[data-orientation="portrait"] .gallery-events {
  flex: 0 0 auto;
  width: auto;
  max-width: none;
  flex-direction: row;
  align-items: center;
  gap: 0.5rem;
  padding: 0.6rem 0.9rem;
  border-right: 0;
  border-bottom: 2px solid var(--evt-line);
  overflow: hidden;
}

html[data-orientation="portrait"] .gallery-events__head {
  flex: 0 0 auto;
  gap: 0.5rem;
  margin: 0;
}

html[data-orientation="portrait"] .gallery-events__search {
  flex: 0 0 9rem;
  margin: 0;
}

html[data-orientation="portrait"] .gallery-events__list {
  flex: 1 1 auto;
  flex-direction: row;
  overflow-x: auto;
  min-width: 0;
  padding-bottom: 2px;
}

html[data-orientation="portrait"] .gallery-event-item {
  flex: 0 0 auto;
  width: auto;
  max-width: 15rem;
}

html[data-orientation="portrait"] .gallery-event-item:not(.gallery-event-item--active) {
  border-color: var(--evt-line);
  background: #fffaf2;
}

html[data-orientation="portrait"] .gallery-events__empty {
  margin: 0;
}

@media (max-width: 760px) {
  .gallery-events {
    flex-wrap: wrap;
    row-gap: 0.45rem;
  }

  html[data-orientation] .gallery-events__search {
    flex: 1 1 8rem;
  }

  html[data-orientation] .gallery-events__list {
    flex: 1 1 100%;
  }
}

html[data-orientation="portrait"] .gallery-main {
  padding: 1rem;
}

.gallery-events__empty {
  margin: 0.75rem 0.25rem 0;
  font-size: 0.82rem;
  line-height: 1.4;
  color: var(--evt-muted);
}

.gallery-events .gallery-icon-btn {
  background: #fffaf2;
  border-color: var(--evt-line);
  color: var(--evt-text);
}

.gallery-events .gallery-icon-btn:hover:not(:disabled) {
  background: #fff;
  border-color: var(--evt-gold-deep);
}

.gallery-events .gallery-icon-btn--accent {
  background: var(--evt-gold);
  border-color: var(--evt-gold-deep);
  color: #3b2a14;
}

.gallery-main {
  flex: 1 1 auto;
  min-width: 0;
  width: auto;
  align-self: stretch;
  display: flex;
  flex-direction: column;
  padding: 1.5rem;
  overflow-x: hidden;
  overflow-y: auto;
}

.gallery-current {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  min-width: 0;
}

.gallery-current__title {
  margin: 0;
  font-family: var(--font-display);
  font-size: 1.35rem;
  font-weight: 700;
  color: var(--color-brown-dark);
}

.gallery-current__desc {
  margin: 0;
  font-size: 0.85rem;
  color: var(--color-brown);
  max-width: 28rem;
}

.gallery-selection-hint {
  margin: 0 0 1rem;
  color: var(--color-brown-dark);
  font-size: 0.95rem;
  font-weight: 600;
}

.event-form {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}

.event-form__label {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  font-family: var(--font-body);
  font-size: 0.9rem;
  font-weight: 600;
  color: var(--color-brown-dark);
}

.event-form__input {
  padding: 0.55rem 0.7rem;
  border: 1px solid var(--color-brown-light);
  border-radius: 8px;
  background: var(--color-cream);
  font-family: var(--font-body);
  font-size: 0.95rem;
  color: var(--color-brown-dark);
}

.event-form__textarea {
  resize: vertical;
  min-height: 4.5rem;
}

.event-form__error {
  margin: 0;
  color: #8a2b2b;
  font-size: 0.9rem;
  font-weight: 600;
}

.event-form__actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.65rem;
  margin-top: 0.35rem;
}

.gallery-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 1.5rem;
  flex-wrap: wrap;
  gap: 1rem;
  width: 100%;
}

.gallery-header-left {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.75rem;
}

.gallery-filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.75rem;
}

.gallery-filter-label {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
}

.gallery-filter-text {
  font-family: var(--font-body);
  font-size: 0.9rem;
  color: var(--color-brown);
  font-weight: 600;
}

.gallery-select {
  padding: 0.4rem 0.6rem;
  border: 1px solid var(--color-brown-light);
  border-radius: 8px;
  background: var(--color-cream);
  font-family: var(--font-body);
  font-size: 0.9rem;
  color: var(--color-brown-dark);
  min-width: 9rem;
  cursor: pointer;
}

.gallery-select:focus {
  outline: none;
  border-color: var(--color-brown);
  box-shadow: 0 0 0 2px rgba(92, 64, 51, 0.15);
}

.gallery-filter-clear {
  padding: 0.4rem 0.85rem;
  font-size: 0.9rem;
}

.gallery-header-right {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.75rem;
}

.gallery-retry-notice {
  margin: 0 0 1rem;
  color: #8a2b2b;
  font-size: 0.95rem;
  font-weight: 600;
}

.gallery-perf-notice {
  color: #7a4a12;
  background: rgba(196, 140, 48, 0.12);
  border: 1px solid rgba(196, 140, 48, 0.35);
  border-radius: 8px;
  padding: 0.55rem 0.75rem;
}

.gallery-retry-notice--modal {
  text-align: center;
  margin: 0 0 0.75rem;
}

.gallery-header h1 {
  font-family: var(--font-display);
  font-size: 1.75rem;
  font-weight: 700;
  color: var(--color-brown-dark);
  margin: 0;
}

.view-toggle {
  display: flex;
  background: var(--color-cream-dark);
  border: 2px solid var(--color-brown-light);
  border-radius: 10px;
  padding: 4px;
}

.toggle-btn {
  padding: 0.5rem 1rem;
  border: none;
  background: transparent;
  color: var(--color-brown);
  cursor: pointer;
  border-radius: 8px;
  transition: all 0.2s ease;
  font-size: 0.95rem;
  font-family: var(--font-display);
  font-weight: 600;
}

.toggle-btn:hover {
  color: var(--color-brown-dark);
}

.toggle-btn.active {
  background: var(--color-brown-dark);
  color: var(--color-cream);
}

/* Loading State */
.loading-state {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  color: var(--color-brown-light);
  font-family: var(--font-body);
}

.spinner {
  width: 40px;
  height: 40px;
  border: 3px solid var(--color-cream-dark);
  border-top-color: var(--color-brown-dark);
  border-radius: 50%;
  animation: spin 1s linear infinite;
  margin-bottom: 1rem;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

/* Empty State */
.empty-state {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  color: var(--color-brown-light);
  font-family: var(--font-body);
}

.empty-state h2 {
  font-family: var(--font-display);
  font-size: 1.5rem;
  font-weight: 700;
  color: var(--color-brown-dark);
  margin-bottom: 0.5rem;
}

.empty-state p {
  margin-bottom: 1.5rem;
}

/* Photo Grid */
.photo-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 1rem;
}

.photo-grid-more {
  grid-column: 1 / -1;
  height: 1px;
}

.photo-card {
  position: relative;
  aspect-ratio: 4/3;
  border-radius: 10px;
  overflow: hidden;
  cursor: pointer;
  border: 3px solid transparent;
  transition: border-color 0.2s ease, box-shadow 0.2s ease;
  content-visibility: auto;
  contain-intrinsic-size: auto 180px;
}

.photo-card:hover {
  transform: scale(1.02);
  box-shadow: var(--shadow-medium);
}

.photo-card--selection-mode {
  cursor: default;
}

.photo-card--selection-mode:hover {
  transform: none;
}

.photo-card--selected {
  border-color: var(--color-brown-dark);
  box-shadow:
    0 0 0 2px var(--color-cream),
    var(--shadow-medium);
}

.photo-card-checkbox {
  position: absolute;
  top: 0.5rem;
  left: 0.5rem;
  z-index: 2;
  width: 1.25rem;
  height: 1.25rem;
  margin: 0;
  cursor: pointer;
  appearance: none;
  -webkit-appearance: none;
  border: 2px solid var(--color-brown-dark);
  border-radius: 4px;
  background: var(--color-cream);
  flex-shrink: 0;
  transition:
    background 0.15s ease,
    border-color 0.15s ease;
}

.photo-card-checkbox:hover {
  border-color: var(--color-brown);
  background: var(--color-cream-dark);
}

.photo-card-checkbox:checked {
  background: var(--color-brown-dark);
  border-color: var(--color-brown-dark);
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23fbf2de' stroke-width='3' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='20 6 9 17 4 12'%3E%3C/polyline%3E%3C/svg%3E");
  background-size: 14px 14px;
  background-position: center;
  background-repeat: no-repeat;
}

.photo-thumb {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: center;
  display: block;
}

.photo-thumb--placeholder {
  background: #efe4d4;
}

.photo-overlay {
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  padding: 0.75rem 1rem;
  background: linear-gradient(to top, rgba(61, 43, 31, 0.85), transparent);
  opacity: 0;
  transition: opacity 0.2s ease;
}

.photo-card:hover .photo-overlay {
  opacity: 1;
}

.photo-overlay--always {
  opacity: 1;
}

.photo-date {
  color: var(--color-cream);
  font-size: 0.8rem;
  font-family: var(--font-body);
}

.session-modal-content {
  align-items: stretch;
  width: min(960px, 94vw);
  max-height: 90vh;
  overflow: hidden;
}

.session-modal-title {
  margin: 0 2.5rem 0.25rem 0;
  font-family: var(--font-display);
  font-size: 1.35rem;
  color: var(--color-brown-dark);
}

.session-modal-meta {
  margin: 0 0 1rem;
  font-family: var(--font-body);
  font-size: 0.88rem;
  color: var(--color-brown);
}

.session-photo-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
  gap: 0.75rem;
  overflow-y: auto;
  padding: 0.15rem 0.15rem 0.5rem;
  max-height: min(68vh, 720px);
}

.session-photo-tile {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  margin: 0;
  padding: 0;
  border: 2px solid var(--color-brown-light);
  border-radius: 10px;
  overflow: hidden;
  background: var(--color-cream-dark);
  cursor: pointer;
  text-align: left;
  font: inherit;
  color: inherit;
  transition:
    border-color 0.15s ease,
    transform 0.15s ease;
}

.session-photo-tile:hover {
  border-color: var(--color-brown-dark);
  transform: translateY(-1px);
}

.session-photo-tile img {
  display: block;
  width: 100%;
  aspect-ratio: 4 / 3;
  object-fit: cover;
  object-position: center;
}

.session-photo-tile__name {
  display: block;
  padding: 0.4rem 0.5rem;
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--color-brown-dark);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.photo-modal--nested {
  z-index: 110;
}

/* "Printed" badge on the templated-composite card */
.photo-badge {
  position: absolute;
  top: 0.5rem;
  right: 0.5rem;
  z-index: 2;
  padding: 0.2rem 0.6rem;
  background: var(--color-brown-dark);
  color: var(--color-cream);
  font-family: var(--font-display);
  font-size: 0.72rem;
  font-weight: 700;
  letter-spacing: 0.03em;
  border-radius: 999px;
  box-shadow: var(--shadow-soft);
  pointer-events: none;
}

.photo-badge--pending {
  background: #c9a227;
  color: var(--color-brown-dark);
}

.photo-badge--failed {
  background: #8a3a2a;
  color: var(--color-cream);
}

.session-type-badge {
  position: absolute;
  top: 0.5rem;
  left: 0.5rem;
  z-index: 2;
  padding: 0.2rem 0.55rem;
  font-family: var(--font-display);
  font-size: 0.68rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  border-radius: 999px;
  pointer-events: none;
  background: rgba(107, 63, 18, 0.92);
  color: #f4e6c3;
}

.session-type-chip {
  display: inline-block;
  position: static;
  margin-right: 0.45rem;
  padding: 0.12rem 0.5rem;
  border-radius: 999px;
  font-family: var(--font-display);
  font-size: 0.72rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  vertical-align: middle;
  background: rgba(107, 63, 18, 0.92);
  color: #f4e6c3;
}

.session-type-badge--newspaper,
.session-type-chip.session-type-badge--newspaper {
  background: rgba(61, 79, 107, 0.92);
  color: #f4efe4;
}

.session-type-badge--receipt,
.session-type-chip.session-type-badge--receipt {
  background: rgba(69, 99, 53, 0.92);
  color: #f3f6ee;
}

.session-type-badge--polaroid,
.session-type-chip.session-type-badge--polaroid {
  background: rgba(138, 58, 58, 0.92);
  color: #f8efe8;
}

.photo-badge--original {
  background: var(--color-cream);
  color: var(--color-brown-dark);
  border: 1px solid var(--color-brown-light);
}

/* Modal */
.photo-modal {
  position: fixed;
  inset: 0;
  background: rgba(61, 43, 31, 0.75);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 100;
  padding: 2rem;
}

.modal-content {
  position: relative;
  background: var(--color-cream);
  border: 3px solid var(--color-brown-dark);
  border-radius: 16px;
  padding: 1.5rem;
  max-width: 90vw;
  max-height: 90vh;
  display: flex;
  flex-direction: column;
  align-items: center;
  box-shadow: var(--shadow-hard);
}

.close-btn {
  position: absolute;
  top: 0.75rem;
  right: 1rem;
  width: 36px;
  height: 36px;
  border: none;
  background: var(--color-cream-dark);
  color: var(--color-brown-dark);
  font-size: 1.5rem;
  line-height: 1;
  border-radius: 50%;
  cursor: pointer;
  transition: all 0.2s ease;
}

.close-btn:hover {
  background: var(--color-brown-light);
  color: var(--color-cream);
}

.modal-image {
  display: block;
  max-width: 100%;
  max-height: 70vh;
  width: auto;
  height: auto;
  object-fit: contain;
  object-position: center;
  border-radius: 10px;
  border: 2px solid var(--color-brown-light);
  box-shadow: var(--shadow-soft);
}

.modal-info {
  margin-top: 1rem;
  text-align: center;
  color: var(--color-brown-light);
  font-family: var(--font-body);
}

.modal-date {
  font-size: 1rem;
  font-weight: 600;
  color: var(--color-brown-dark);
  font-family: var(--font-display);
}

.modal-original-note {
  margin: 0.35rem 0 0;
  font-size: 0.88rem;
  font-weight: 600;
  color: var(--color-brown);
}

.modal-path {
  font-size: 0.8rem;
  opacity: 0.8;
  word-break: break-all;
}

.modal-actions {
  display: flex;
  gap: 1rem;
  margin-top: 1.5rem;
}

/* Buttons */
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  padding: 0.75rem 1.5rem;
  border: none;
  border-radius: 10px;
  font-size: 1rem;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.2s ease;
  text-decoration: none;
  font-family: var(--font-display);
}

.btn-primary {
  background: linear-gradient(180deg, #e8c872 0%, #c9a227 50%, #a68520 100%);
  color: var(--color-brown-dark);
  border: 3px solid var(--color-brown);
  box-shadow:
    0 4px 0 var(--color-brown),
    var(--shadow-soft);
}

.btn-primary:hover {
  transform: translateY(-1px);
  box-shadow:
    0 5px 0 var(--color-brown),
    var(--shadow-medium);
}

.btn-primary:active {
  transform: translateY(2px);
  box-shadow:
    0 2px 0 var(--color-brown),
    var(--shadow-soft);
}

.btn-reprint {
  background: linear-gradient(180deg, #e8c872 0%, #c9a227 50%, #a68520 100%);
  color: var(--color-brown-dark);
  border: 3px solid var(--color-brown);
  box-shadow:
    0 4px 0 var(--color-brown),
    var(--shadow-soft);
}

.btn-reprint:hover:not(:disabled) {
  transform: translateY(-1px);
  box-shadow:
    0 5px 0 var(--color-brown),
    var(--shadow-medium);
}

.btn-reprint:active:not(:disabled) {
  transform: translateY(2px);
  box-shadow:
    0 2px 0 var(--color-brown),
    var(--shadow-soft);
}

.btn-reprint:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.btn-secondary {
  background: linear-gradient(
    180deg,
    var(--color-cream) 0%,
    var(--color-cream-dark) 100%
  );
  color: var(--color-brown-dark);
  border: 2px solid var(--color-brown-light);
}

.btn-secondary:hover {
  border-color: var(--color-brown);
  color: var(--color-brown-dark);
}

.btn-danger {
  background: var(--color-cream);
  color: var(--color-brown-dark);
  border: 2px solid var(--color-brown-light);
}

.btn-danger:hover {
  background: var(--color-cream-dark);
  border-color: var(--color-brown);
  color: var(--color-brown-dark);
}

/* Confirmation modal */
.confirm-modal {
  align-items: center;
  justify-content: center;
}

.confirm-content {
  max-width: 420px;
}

.confirm-title {
  font-family: var(--font-display);
  font-size: 1.5rem;
  font-weight: 700;
  color: var(--color-brown-dark);
  margin: 0 0 1rem 0;
}

/* Digital-copies QR modal */
.gallery-qr {
  display: block;
  width: 260px;
  height: 260px;
  margin: 0 auto 0.75rem;
  border-radius: 8px;
}

.gallery-qr-hint {
  margin: 0 0 0.5rem;
  color: var(--color-brown);
  font-size: 0.95rem;
  text-align: center;
  max-width: 34ch;
}

.gallery-qr-url {
  margin: 0 0 1rem;
  font-size: 0.78rem;
  color: var(--color-brown-light);
  text-align: center;
  word-break: break-all;
  max-width: 40ch;
}

.confirm-message {
  font-family: var(--font-body);
  font-size: 1rem;
  color: var(--color-brown);
  margin: 0 0 1.5rem 0;
  line-height: 1.5;
}

.confirm-reprint-stepper {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.75rem;
  margin-bottom: 1.5rem;
}

.confirm-reprint-label {
  font-family: var(--font-display);
  font-size: 1rem;
  font-weight: 600;
  color: var(--color-brown-dark);
}

.confirm-reprint-controls {
  display: flex;
  align-items: center;
  gap: 1rem;
}

.confirm-reprint-stepper .stepper-btn {
  width: 44px;
  height: 44px;
  border: 2px solid var(--color-brown-dark);
  background: var(--color-cream);
  color: var(--color-brown-dark);
  font-size: 1.5rem;
  line-height: 1;
  border-radius: 10px;
  cursor: pointer;
  transition: all 0.2s ease;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.confirm-reprint-stepper .stepper-btn:hover {
  background: var(--color-brown-dark);
  color: var(--color-cream);
}

.confirm-reprint-stepper .stepper-value {
  font-family: var(--font-display);
  font-size: 1.5rem;
  font-weight: 700;
  min-width: 2.5rem;
  text-align: center;
  color: var(--color-brown-dark);
}

.confirm-actions {
  display: flex;
  gap: 0.75rem;
  justify-content: flex-end;
}
</style>
