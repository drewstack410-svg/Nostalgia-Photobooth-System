/**
 * Admin gallery events — named collections of strip/photo IDs (and disk
 * paths). Photos live on disk under Pictures/NostalgiaPhotobooth; when an
 * event is Live, captures also go in Events/<name>/…. The gallery shows
 * anything tagged in photoIds OR saved under that event folder, so a
 * night of 50–200 sessions survives after recentStrips rotates.
 * Deleting an event never deletes photos. Persisted in localStorage.
 */
import { defineStore } from "pinia";
import { computed, ref } from "vue";

const STORAGE_KEY = "nostalgia-gallery-events";
const ACTIVE_KEY = "nostalgia-gallery-active-event";
const MODE_KEY = "nostalgia-gallery-booth-mode";

/** Product modes — pick one before the event list / editor. */
export type BoothMode = "enclose" | "newspaper" | "receipt" | "polaroid";

export const BOOTH_MODES: ReadonlyArray<{
  id: BoothMode;
  label: string;
  /** Short name for session badges. */
  short: string;
  blurb: string;
}> = [
  {
    id: "enclose",
    label: "Enclose Photobooth",
    short: "Enclose",
    blurb: "Classic enclosed booth strips",
  },
  {
    id: "newspaper",
    label: "News Paper Photobooth",
    short: "Newspaper",
    blurb: "Newspaper-style print layouts",
  },
  {
    id: "receipt",
    label: "Receipt Photobooth",
    short: "Receipt",
    blurb: "Long receipt-style prints",
  },
  {
    id: "polaroid",
    label: "Polaroid",
    short: "Polaroid",
    blurb: "Instant Polaroid-style frames",
  },
];

export function isBoothMode(value: unknown): value is BoothMode {
  return (
    value === "enclose" ||
    value === "newspaper" ||
    value === "receipt" ||
    value === "polaroid"
  );
}

export function boothModeLabel(mode: BoothMode | null | undefined): string {
  if (!mode) return "";
  return BOOTH_MODES.find((m) => m.id === mode)?.label ?? mode;
}

/** Compact name for a per-session type badge. */
export function boothModeShort(mode: BoothMode | null | undefined): string {
  if (!mode) return "";
  return BOOTH_MODES.find((m) => m.id === mode)?.short ?? mode;
}

export interface GalleryEvent {
  id: string;
  name: string;
  description: string;
  /** Optional calendar day for the event (YYYY-MM-DD). */
  date: string;
  /**
   * Which booth product this event belongs to. New events always get a
   * mode; older events may be empty and still show under every mode.
   */
  mode?: BoothMode;
  /** GalleryPhoto.id values (strip id or disk path). */
  photoIds: string[];
  createdAt: string;
  updatedAt: string;
}

export type GalleryEventInput = {
  name: string;
  description?: string;
  date?: string;
  mode?: BoothMode;
};

function newId(): string {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `evt-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function normalizeEvent(raw: Partial<GalleryEvent>): GalleryEvent | null {
  const name = String(raw.name || "").trim();
  if (!name) return null;
  const now = new Date().toISOString();
  const photoIds = Array.isArray(raw.photoIds)
    ? [...new Set(raw.photoIds.map(String).filter(Boolean))]
    : [];
  const mode = isBoothMode(raw.mode) ? raw.mode : undefined;
  return {
    id: String(raw.id || newId()),
    name,
    description: String(raw.description || "").trim(),
    date: String(raw.date || "").trim(),
    ...(mode ? { mode } : {}),
    photoIds,
    createdAt: String(raw.createdAt || now),
    updatedAt: String(raw.updatedAt || now),
  };
}

export const useGalleryEventsStore = defineStore("galleryEvents", () => {
  const events = ref<GalleryEvent[]>([]);
  /** Focused event in the admin gallery (events-first — no All Photos view). */
  const selectedEventId = ref<string | null>(null);
  /**
   * Booth mode: every new capture is attached to this event until
   * stopped. Survives reloads so an event night stays on target.
   */
  const activeEventId = ref<string | null>(null);
  /**
   * Product mode chosen before the event list. Null → show the mode
   * picker; set → show events for that mode.
   */
  const selectedBoothMode = ref<BoothMode | null>(null);
  let loaded = false;

  const selectedEvent = computed(() => {
    const id = selectedEventId.value;
    if (!id) return null;
    return events.value.find((e) => e.id === id) ?? null;
  });

  const activeEvent = computed(() => {
    const id = activeEventId.value;
    if (!id) return null;
    return events.value.find((e) => e.id === id) ?? null;
  });

  const sortedEvents = computed(() =>
    [...events.value].sort((a, b) => {
      const ad = a.date || a.createdAt;
      const bd = b.date || b.createdAt;
      if (ad !== bd) return ad < bd ? 1 : -1;
      return a.name.localeCompare(b.name);
    }),
  );

  /**
   * Type stamped on each new sitting: the launched event's mode, or the
   * mode picked in Gallery when the event itself has none.
   */
  const captureBoothMode = computed((): BoothMode | null => {
    const fromEvent = activeEvent.value?.mode;
    if (isBoothMode(fromEvent)) return fromEvent;
    return selectedBoothMode.value;
  });

  /** Events for the active booth mode (legacy untagged events stay visible). */
  const eventsForSelectedMode = computed(() => {
    const mode = selectedBoothMode.value;
    if (!mode) return [];
    return sortedEvents.value.filter((e) => !e.mode || e.mode === mode);
  });

  function persist() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(events.value));
    } catch (e) {
      console.warn("[GalleryEvents] Persist failed:", e);
    }
  }

  function persistActive() {
    try {
      if (activeEventId.value) {
        localStorage.setItem(ACTIVE_KEY, activeEventId.value);
      } else {
        localStorage.removeItem(ACTIVE_KEY);
      }
    } catch (e) {
      console.warn("[GalleryEvents] Active event persist failed:", e);
    }
  }

  function persistBoothMode() {
    // sessionStorage: pick a mode once per app session, not forever.
    try {
      if (selectedBoothMode.value) {
        sessionStorage.setItem(MODE_KEY, selectedBoothMode.value);
      } else {
        sessionStorage.removeItem(MODE_KEY);
      }
    } catch (e) {
      console.warn("[GalleryEvents] Booth mode persist failed:", e);
    }
  }

  function load() {
    if (loaded) return;
    loaded = true;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          events.value = parsed
            .map((item) => normalizeEvent(item))
            .filter((e): e is GalleryEvent => !!e);
        }
      }
    } catch (e) {
      console.warn("[GalleryEvents] Load failed:", e);
    }
    try {
      const active = localStorage.getItem(ACTIVE_KEY);
      if (active && events.value.some((e) => e.id === active)) {
        activeEventId.value = active;
      } else if (active) {
        localStorage.removeItem(ACTIVE_KEY);
      }
    } catch (e) {
      console.warn("[GalleryEvents] Active event load failed:", e);
    }
    try {
      const mode = sessionStorage.getItem(MODE_KEY);
      selectedBoothMode.value = isBoothMode(mode) ? mode : null;
    } catch (e) {
      console.warn("[GalleryEvents] Booth mode load failed:", e);
    }
  }

  function selectBoothMode(mode: BoothMode | null) {
    selectedBoothMode.value = mode && isBoothMode(mode) ? mode : null;
    persistBoothMode();
    if (!selectedBoothMode.value) {
      selectedEventId.value = null;
      return;
    }
    const stillVisible = eventsForSelectedMode.value.some(
      (e) => e.id === selectedEventId.value,
    );
    if (!stillVisible) {
      selectedEventId.value = eventsForSelectedMode.value[0]?.id ?? null;
    }
  }

  function clearBoothMode() {
    selectBoothMode(null);
  }

  function selectEvent(id: string | null) {
    if (id && !events.value.some((e) => e.id === id)) {
      selectedEventId.value = null;
      return;
    }
    selectedEventId.value = id;
  }

  /** Start booth mode for this event — new captures go here only. */
  function launchEvent(id: string): GalleryEvent | null {
    const event = events.value.find((e) => e.id === id) ?? null;
    if (!event) return null;
    activeEventId.value = event.id;
    selectedEventId.value = event.id;
    persistActive();
    return event;
  }

  function stopActiveEvent() {
    activeEventId.value = null;
    persistActive();
  }

  /** Attach strip/photo ids to the launched event (no-op if none). */
  function attachToActiveEvent(photoIds: string[]) {
    const id = activeEventId.value;
    if (!id || !photoIds.length) return;
    if (!events.value.some((e) => e.id === id)) {
      activeEventId.value = null;
      persistActive();
      return;
    }
    addPhotos(id, photoIds);
  }

  function createEvent(input: GalleryEventInput): GalleryEvent {
    const now = new Date().toISOString();
    const mode =
      (isBoothMode(input.mode) ? input.mode : null) ||
      selectedBoothMode.value ||
      undefined;
    const event = normalizeEvent({
      id: newId(),
      name: input.name,
      description: input.description,
      date: input.date,
      mode,
      photoIds: [],
      createdAt: now,
      updatedAt: now,
    });
    if (!event) throw new Error("Event name is required");
    events.value = [event, ...events.value];
    persist();
    selectedEventId.value = event.id;
    return event;
  }

  function updateEvent(id: string, input: GalleryEventInput): GalleryEvent | null {
    const idx = events.value.findIndex((e) => e.id === id);
    if (idx < 0) return null;
    const prev = events.value[idx]!;
    const next = normalizeEvent({
      ...prev,
      name: input.name,
      description: input.description ?? prev.description,
      date: input.date ?? prev.date,
      mode: isBoothMode(input.mode) ? input.mode : prev.mode,
      updatedAt: new Date().toISOString(),
    });
    if (!next) return null;
    const copy = [...events.value];
    copy[idx] = next;
    events.value = copy;
    persist();
    return next;
  }

  function deleteEvent(id: string) {
    events.value = events.value.filter((e) => e.id !== id);
    if (selectedEventId.value === id) selectedEventId.value = null;
    if (activeEventId.value === id) {
      activeEventId.value = null;
      persistActive();
    }
    persist();
  }

  function addPhotos(eventId: string, photoIds: string[]) {
    const idx = events.value.findIndex((e) => e.id === eventId);
    if (idx < 0) return;
    const prev = events.value[idx]!;
    const merged = [...new Set([...prev.photoIds, ...photoIds.map(String).filter(Boolean)])];
    const copy = [...events.value];
    copy[idx] = {
      ...prev,
      photoIds: merged,
      updatedAt: new Date().toISOString(),
    };
    events.value = copy;
    persist();
  }

  function removePhotos(eventId: string, photoIds: string[]) {
    const idx = events.value.findIndex((e) => e.id === eventId);
    if (idx < 0) return;
    const drop = new Set(photoIds.map(String));
    const prev = events.value[idx]!;
    const copy = [...events.value];
    copy[idx] = {
      ...prev,
      photoIds: prev.photoIds.filter((id) => !drop.has(id)),
      updatedAt: new Date().toISOString(),
    };
    events.value = copy;
    persist();
  }

  function eventIdsForPhoto(photoId: string): string[] {
    return events.value
      .filter((e) => e.photoIds.includes(photoId))
      .map((e) => e.id);
  }

  load();

  return {
    events,
    sortedEvents,
    eventsForSelectedMode,
    selectedEventId,
    selectedEvent,
    activeEventId,
    activeEvent,
    captureBoothMode,
    selectedBoothMode,
    load,
    selectEvent,
    selectBoothMode,
    clearBoothMode,
    launchEvent,
    stopActiveEvent,
    attachToActiveEvent,
    createEvent,
    updateEvent,
    deleteEvent,
    addPhotos,
    removePhotos,
    eventIdsForPhoto,
  };
});
