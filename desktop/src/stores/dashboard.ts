/**
 * Pinia store for dashboard sales and sync with PocketBase.
 *
 * - Holds template sales, prices, reprint sales/totals, custom items and their sales.
 * - Persists to localStorage and syncs to PocketBase (debounced); loads from PB on init when logged in.
 * - Date keys are YYYY-MM-DD; legacy YYYY-MM keys are migrated to YYYY-MM-01.
 *
 * @module stores/dashboard
 */
import { defineStore } from "pinia";
import { ref, computed } from "vue";
import { useAuthStore } from "./auth";
import { usePhotoboothStore } from "./photobooth";
import {
  loadDashboardFromPb,
  saveDashboardToPb,
  deleteAllDashboardDataFromPb,
  type DashboardPbState,
} from "@/lib/dashboardPb";

// -----------------------------------------------------------------------------
// Public types
// -----------------------------------------------------------------------------

/** One template row in the sales table (filtered by selected day/month/year). */
export interface TemplateSale {
  templateId: string;
  templateName: string;
  piecesSold: number;
  pricePerTemplate: number;
  total: number;
}

/** Discriminator for item types in the combined sales summary. */
export type ItemType = "photo_strip" | "reprint" | "custom";

/** One row in the combined item sales summary (photo strip, reprint, or custom). */
export interface ItemSaleRow {
  itemType: ItemType;
  itemId?: string;
  itemName: string;
  piecesSold: number;
  pricePerUnit: number;
  total: number;
}

/** Cash is the operator U key. QR is a middleware payment. */
export type SaleTender = "cash" | "qr";

/** Pieces of one template on one day, split by how the guest paid. */
export interface TenderCount {
  cash: number;
  qr: number;
}

/** Custom sellable item (id, name, price). */
export interface CustomItem {
  id: string;
  name: string;
  price: number;
}

// -----------------------------------------------------------------------------
// localStorage keys
// -----------------------------------------------------------------------------

const DASHBOARD_SALES_KEY = "nostalgia-dashboard-sales";
const DASHBOARD_TENDER_KEY = "nostalgia-dashboard-sales-by-tender";
const DASHBOARD_PRICES_KEY = "nostalgia-dashboard-prices";
const DASHBOARD_REPRINT_KEY = "nostalgia-dashboard-reprint";
const DASHBOARD_REPRINT_TOTALS_KEY = "nostalgia-dashboard-reprint-totals";
const DASHBOARD_REPRINT_PRICE_KEY = "nostalgia-dashboard-reprint-price";
const DASHBOARD_CUSTOM_ITEMS_KEY = "nostalgia-dashboard-custom-items";
const DASHBOARD_CUSTOM_SALES_KEY = "nostalgia-dashboard-custom-sales";
/** Used once to rekey custom sales after migrating item IDs to item_1, item_2, … */
const CUSTOM_ITEM_ID_MIGRATION_KEY = "nostalgia-custom-item-id-migration";

// -----------------------------------------------------------------------------
// Helpers: date keys and period aggregation
// -----------------------------------------------------------------------------

/** Builds YYYY-MM-DD string for use as date key in by-date maps. */
function dateKey(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Sums a by-date map for keys inside an inclusive YYYY-MM-DD range. */
function sumInRange(
  byDate: Record<string, number>,
  from: string,
  to: string,
): number {
  let sum = 0;
  for (const [k, v] of Object.entries(byDate)) {
    if (from && k < from) continue;
    if (to && k > to) continue;
    sum += v;
  }
  return sum;
}

/**
 * Migrates legacy month-only keys (YYYY-MM) to date keys (YYYY-MM-01).
 * Other keys are left unchanged.
 */
function migrateMonthKeysToDateKeys(
  byDate: Record<string, number>,
): Record<string, number> {
  const next: Record<string, number> = {};
  for (const [k, v] of Object.entries(byDate)) {
    if (k.length === 7 && /^\d{4}-\d{2}$/.test(k)) {
      next[k + "-01"] = v;
    } else {
      next[k] = v;
    }
  }
  return next;
}

export const useDashboardStore = defineStore("dashboard", () => {
  // -------------------------------------------------------------------------
  // State: sales and filters
  // -------------------------------------------------------------------------

  /** template_id → { dateKey → pieces_sold } */
  const salesByTemplateIdByMonth = ref<Record<string, Record<string, number>>>(
    {},
  );
  /** template_id → { dateKey → cash and QR pieces }. Untagged older sales stay in the combined map only. */
  const salesByTender = ref<
    Record<string, Record<string, TenderCount>>
  >({});
  /** template_id → price */
  const priceByTemplateId = ref<Record<string, number>>({});
  /** dateKey → reprint pieces_sold */
  const reprintSalesByMonth = ref<Record<string, number>>({});
  /** dateKey → reprint total_sales */
  const reprintTotalByMonth = ref<Record<string, number>>({});
  /** Price per reprint (used when recording reprint sales to add to total). */
  const reprintPricePerUnit = ref<number>(0);
  /** Custom items (id format item_1, item_2, …). */
  const customItems = ref<CustomItem[]>([]);
  /** item_id → { dateKey → pieces_sold } */
  const customItemSalesByMonth = ref<Record<string, Record<string, number>>>(
    {},
  );

  /** Selected date filter (null = all). Kept in step with the range end so row edits still land on one day. */
  const selectedDay = ref<number | null>(null);
  const selectedMonth = ref<number | null>(null);
  const selectedYear = ref<number | null>(null);
  /** Inclusive YYYY-MM-DD bounds. Empty string means that side is open. */
  const rangeFrom = ref("");
  const rangeTo = ref("");
  /** all shows every sitting. cash and qr show only sittings tagged with that tender. */
  const tenderFilter = ref<"all" | SaleTender>("all");

  function todayKey(): string {
    const now = new Date();
    return dateKey(now.getFullYear(), now.getMonth() + 1, now.getDate());
  }

  const photobooth = usePhotoboothStore();

  // -------------------------------------------------------------------------
  // PocketBase sync (debounced save + flush)
  // -------------------------------------------------------------------------

  let saveToPbTimeout: ReturnType<typeof setTimeout> | null = null;
  const PB_SAVE_DELAY_MS = 1200;

  /** True after a sync to PocketBase failed (e.g. not logged in). */
  const lastSyncError = ref<boolean>(false);

  /** Schedules a single save to PocketBase after a short delay to batch rapid edits. */
  function scheduleSaveToPb() {
    if (saveToPbTimeout) clearTimeout(saveToPbTimeout);
    saveToPbTimeout = setTimeout(async () => {
      saveToPbTimeout = null;
      const authStore = useAuthStore();
      if (!authStore.checkAuth()) {
        // No admin session — keep local totals; do not treat this as a failed sync.
        return;
      }
      const ok = await saveDashboardToPb(getCurrentState());
      lastSyncError.value = !ok;
    }, PB_SAVE_DELAY_MS);
  }

  /**
   * Saves current state to PocketBase immediately (no debounce).
   * Use when closing or when custom items change so PB is up to date.
   * @returns true if save succeeded.
   */
  async function flushSaveToPb(): Promise<boolean> {
    const authStore = useAuthStore();
    if (!authStore.checkAuth()) {
      return false;
    }
    const ok = await saveDashboardToPb(getCurrentState());
    lastSyncError.value = !ok;
    if (!ok) {
      console.error(
        "[Dashboard] Sync to PocketBase failed. Check console above for details. Ensure you are logged in and PocketBase is running.",
      );
    }
    return ok;
  }

  /** Applies loaded PocketBase state to store refs and migrates month keys; persists to localStorage and triggers PB save. */
  function applyPbState(state: DashboardPbState) {
    const s = state as DashboardPbState & {
      reprintTotalByMonth?: Record<string, number>;
    };
    const migrate = (r: Record<string, Record<string, number>>) => {
      const out: Record<string, Record<string, number>> = {};
      for (const [id, byKey] of Object.entries(r)) {
        if (typeof byKey === "object" && byKey !== null)
          out[id] = migrateMonthKeysToDateKeys(byKey);
      }
      return out;
    };
    salesByTemplateIdByMonth.value = migrate(s.salesByTemplateIdByMonth ?? {});
    priceByTemplateId.value = s.priceByTemplateId ?? {};
    reprintSalesByMonth.value = migrateMonthKeysToDateKeys(
      s.reprintSalesByMonth ?? {},
    );
    reprintTotalByMonth.value = migrateMonthKeysToDateKeys(
      s.reprintTotalByMonth ?? {},
    );
    customItems.value = s.customItems ?? [];
    const customSales = s.customItemSalesByMonth ?? {};
    const migratedCustom: Record<string, Record<string, number>> = {};
    for (const [id, byKey] of Object.entries(customSales)) {
      if (typeof byKey === "object" && byKey !== null)
        migratedCustom[id] = migrateMonthKeysToDateKeys(byKey);
    }
    customItemSalesByMonth.value = migratedCustom;
    persistSales();
    persistPrices();
    persistReprint();
    persistReprintTotals();
    persistCustomItems();
    persistCustomSales();
  }

  /** Builds DashboardPbState from current store refs (includes templateNames from photobooth). */
  function getCurrentState(): DashboardPbState {
    const templateNames: Record<string, string> = {};
    for (const t of photobooth.templates) templateNames[t.id] = t.name;
    return {
      salesByTemplateIdByMonth: salesByTemplateIdByMonth.value,
      priceByTemplateId: priceByTemplateId.value,
      reprintSalesByMonth: reprintSalesByMonth.value,
      reprintTotalByMonth: reprintTotalByMonth.value,
      customItems: customItems.value,
      customItemSalesByMonth: customItemSalesByMonth.value,
      templateNames,
    } as DashboardPbState;
  }

  function dashboardStateHasRows(state: DashboardPbState): boolean {
    return (
      Object.keys(state.salesByTemplateIdByMonth ?? {}).length > 0 ||
      Object.keys(state.priceByTemplateId ?? {}).length > 0 ||
      Object.keys(state.reprintSalesByMonth ?? {}).length > 0 ||
      Object.keys(state.reprintTotalByMonth ?? {}).length > 0 ||
      (state.customItems?.length ?? 0) > 0 ||
      Object.keys(state.customItemSalesByMonth ?? {}).length > 0
    );
  }

  /**
   * Loads dashboard from PocketBase and applies to store. Call when user is logged in.
   * An empty PocketBase result must not erase local totals (wrong kiosk id,
   * or a server that has never received a sync).
   */
  async function initFromPocketBase(): Promise<boolean> {
    const state = await loadDashboardFromPb();
    if (!state) return false;
    if (!dashboardStateHasRows(state) && dashboardStateHasRows(getCurrentState())) {
      scheduleSaveToPb();
      return true;
    }
    applyPbState(state);
    return true;
  }

  // -------------------------------------------------------------------------
  // Computed: sales per template and item summary
  // -------------------------------------------------------------------------

  function inSelectedRange(key: string): boolean {
    if (rangeFrom.value && key < rangeFrom.value) return false;
    if (rangeTo.value && key > rangeTo.value) return false;
    return true;
  }

  /** Pieces sold for one template in the selected date range and tender. */
  function getPiecesForTemplate(templateId: string): number {
    const tender = tenderFilter.value;
    if (tender === "cash" || tender === "qr") {
      const byDate = salesByTender.value[templateId];
      if (!byDate) return 0;
      let sum = 0;
      for (const [key, bucket] of Object.entries(byDate)) {
        if (!inSelectedRange(key)) continue;
        sum += bucket?.[tender] ?? 0;
      }
      return sum;
    }
    const byDate = salesByTemplateIdByMonth.value[templateId];
    if (!byDate) return 0;
    return sumInRange(byDate, rangeFrom.value, rangeTo.value);
  }

  function tenderRevenue(tender: SaleTender): { pieces: number; total: number } {
    const prices = priceByTemplateId.value;
    let pieces = 0;
    let total = 0;
    for (const [templateId, byDate] of Object.entries(salesByTender.value)) {
      let n = 0;
      for (const [key, bucket] of Object.entries(byDate)) {
        if (!inSelectedRange(key)) continue;
        n += bucket?.[tender] ?? 0;
      }
      pieces += n;
      total += n * (prices[templateId] ?? 0);
    }
    return { pieces, total };
  }

  /** Template rows for the selected period (loaded templates plus any ids that already have sales). */
  const salesPerTemplate = computed<TemplateSale[]>(() => {
    const templates = photobooth.templates;
    const prices = priceByTemplateId.value;
    const byId = new Map(templates.map((t) => [t.id, t] as const));
    const ids = [
      ...templates.map((t) => t.id),
      ...Object.keys(salesByTemplateIdByMonth.value).filter((id) => !byId.has(id)),
      ...Object.keys(salesByTender.value).filter(
        (id) => !byId.has(id) && !(id in salesByTemplateIdByMonth.value),
      ),
    ];
    return ids.map((id) => {
      const t = byId.get(id);
      const pieces = getPiecesForTemplate(id);
      const price = prices[id] ?? 0;
      return {
        templateId: id,
        templateName: t?.name ?? id,
        piecesSold: pieces,
        pricePerTemplate: price,
        total: pieces * price,
      };
    });
  });

  /** Combined rows: Photo strip, Reprint, then one row per custom item (for selected period). */
  const itemSalesSummary = computed<ItemSaleRow[]>(() => {
    const photoOnly = tenderFilter.value !== "all";
    const photoPieces = salesPerTemplate.value.reduce(
      (sum, row) => sum + row.piecesSold,
      0,
    );
    const photoTotal = salesPerTemplate.value.reduce(
      (sum, row) => sum + row.total,
      0,
    );
    const reprintPieces = photoOnly
      ? 0
      : sumInRange(reprintSalesByMonth.value, rangeFrom.value, rangeTo.value);
    const reprintTotal = photoOnly
      ? 0
      : sumInRange(reprintTotalByMonth.value, rangeFrom.value, rangeTo.value);
    const rows: ItemSaleRow[] = [
      {
        itemType: "photo_strip",
        itemName: "Photo strip",
        piecesSold: photoPieces,
        pricePerUnit: 0,
        total: photoTotal,
      },
      {
        itemType: "reprint",
        itemName: "Reprint",
        piecesSold: reprintPieces,
        pricePerUnit: reprintPricePerUnit.value,
        total: reprintTotal,
      },
    ];
    customItems.value.forEach((item) => {
      const pieces = photoOnly
        ? 0
        : sumInRange(
            customItemSalesByMonth.value[item.id] ?? {},
            rangeFrom.value,
            rangeTo.value,
          );
      rows.push({
        itemType: "custom",
        itemId: item.id,
        itemName: item.name,
        piecesSold: pieces,
        pricePerUnit: item.price,
        total: pieces * item.price,
      });
    });
    return rows;
  });

  /** Sum of pieces sold across all item types for the selected period. */
  const totalPiecesSold = computed(() =>
    itemSalesSummary.value.reduce((sum, row) => sum + row.piecesSold, 0),
  );

  /** Sum of total sales (revenue) across all item types for the selected period. */
  const totalSales = computed(() =>
    itemSalesSummary.value.reduce((sum, row) => sum + row.total, 0),
  );

  /** Cash photo sales inside the selected dates. Stays visible when the table is showing every tender. */
  const cashSales = computed(() => tenderRevenue("cash"));
  /** QR photo sales inside the selected dates. */
  const qrSales = computed(() => tenderRevenue("qr"));

  // -------------------------------------------------------------------------
  // Mutations: template sales and prices
  // -------------------------------------------------------------------------

  /**
   * Sets pieces sold for a template on a given date (or selected date if omitted).
   * Removes the key if count <= 0. Persists and schedules PB save.
   */
  function setPiecesSold(
    templateId: string,
    count: number,
    forYear?: number,
    forMonth?: number,
    forDay?: number,
  ) {
    const now = new Date();
    const y = forYear ?? selectedYear.value ?? now.getFullYear();
    const m = forMonth ?? selectedMonth.value ?? now.getMonth() + 1;
    const d = forDay ?? selectedDay.value ?? now.getDate();
    const key = dateKey(y, m, d);
    const next = { ...salesByTemplateIdByMonth.value };
    if (!next[templateId]) next[templateId] = {};
    const nextTemplate = { ...next[templateId] };
    if (count <= 0) {
      delete nextTemplate[key];
    } else {
      nextTemplate[key] = count;
    }
    if (Object.keys(nextTemplate).length === 0) {
      delete next[templateId];
    } else {
      next[templateId] = nextTemplate;
    }
    salesByTemplateIdByMonth.value = next;
    persistSales();
  }

  /** Sets or clears price for a template (0 removes the entry). Persists and schedules PB save. */
  function setPricePerTemplate(templateId: string, price: number) {
    if (price < 0) return;
    if (price === 0) {
      const next = { ...priceByTemplateId.value };
      delete next[templateId];
      priceByTemplateId.value = next;
    } else {
      priceByTemplateId.value = {
        ...priceByTemplateId.value,
        [templateId]: price,
      };
    }
    persistPrices();
  }

  const recordedSessionSales = new Set<string>();

  /** Increments pieces sold for the template for today. Persists and schedules PB save. */
  function recordSale(
    templateId: string,
    quantity = 1,
    tender?: SaleTender | null,
  ) {
    const qty = Math.max(1, Math.floor(quantity) || 1);
    const now = new Date();
    const key = dateKey(now.getFullYear(), now.getMonth() + 1, now.getDate());
    const next = { ...salesByTemplateIdByMonth.value };
    if (!next[templateId]) next[templateId] = {};
    next[templateId] = {
      ...next[templateId],
      [key]: (next[templateId][key] ?? 0) + qty,
    };
    salesByTemplateIdByMonth.value = next;
    if (tender === "cash" || tender === "qr") {
      const byTemplate = { ...salesByTender.value };
      const byDate = { ...(byTemplate[templateId] ?? {}) };
      const prev = byDate[key] ?? { cash: 0, qr: 0 };
      byDate[key] = {
        cash: prev.cash + (tender === "cash" ? qty : 0),
        qr: prev.qr + (tender === "qr" ? qty : 0),
      };
      byTemplate[templateId] = byDate;
      salesByTender.value = byTemplate;
      persistTenderSales();
    }
    persistSales();
  }

  /** One sale per completed guest sitting (idempotent on session id). */
  function recordSessionSale(
    sessionId: string,
    templateId: string,
    quantity = 1,
    tender?: SaleTender | null,
  ) {
    if (!sessionId || !templateId || recordedSessionSales.has(sessionId)) return;
    recordedSessionSales.add(sessionId);
    recordSale(templateId, quantity, tender);
  }

  /**
   * Increments reprint pieces sold by quantity for today and adds quantity * price to total sales.
   * @param quantity - Number of reprints (pieces sold).
   * @param pricePerUnit - Optional. Price per reprint for this sale (e.g. from template). If not provided, uses reprintPricePerUnit.
   */
  function recordReprintSale(quantity = 1, pricePerUnit?: number) {
    const now = new Date();
    const key = dateKey(now.getFullYear(), now.getMonth() + 1, now.getDate());
    reprintSalesByMonth.value = {
      ...reprintSalesByMonth.value,
      [key]: (reprintSalesByMonth.value[key] ?? 0) + quantity,
    };
    const price =
      pricePerUnit !== undefined && pricePerUnit >= 0
        ? pricePerUnit
        : reprintPricePerUnit.value;
    reprintTotalByMonth.value = {
      ...reprintTotalByMonth.value,
      [key]: (reprintTotalByMonth.value[key] ?? 0) + quantity * price,
    };
    persistReprintTotals();
    persistReprint();
  }

  /** Increments pieces sold for a custom item for today. Persists and schedules PB save. */
  function recordCustomItemSale(itemId: string, quantity = 1) {
    const now = new Date();
    const key = dateKey(now.getFullYear(), now.getMonth() + 1, now.getDate());
    const next = { ...customItemSalesByMonth.value };
    if (!next[itemId]) next[itemId] = {};
    next[itemId] = {
      ...next[itemId],
      [key]: (next[itemId][key] ?? 0) + quantity,
    };
    customItemSalesByMonth.value = next;
    persistCustomSales();
  }

  /** Sets reprint pieces for the selected date (or today). <= 0 removes the key. */
  function setReprintPiecesForMonth(pieces: number) {
    const now = new Date();
    const y = selectedYear.value ?? now.getFullYear();
    const m = selectedMonth.value ?? now.getMonth() + 1;
    const d = selectedDay.value ?? now.getDate();
    const key = dateKey(y, m, d);
    if (pieces <= 0) {
      const next = { ...reprintSalesByMonth.value };
      delete next[key];
      reprintSalesByMonth.value = next;
    } else {
      reprintSalesByMonth.value = {
        ...reprintSalesByMonth.value,
        [key]: pieces,
      };
    }
    persistReprint();
  }

  /** Sets reprint price per unit. Used when recording reprint sales to add to total. Persists to localStorage. */
  function setReprintPricePerUnit(price: number) {
    if (price < 0) return;
    reprintPricePerUnit.value = price;
    persistReprintPrice();
  }

  /** Sets reprint total sales for the selected date (or today). <= 0 removes the key. */
  function setReprintTotalForMonth(total: number) {
    const now = new Date();
    const y = selectedYear.value ?? now.getFullYear();
    const m = selectedMonth.value ?? now.getMonth() + 1;
    const d = selectedDay.value ?? now.getDate();
    const key = dateKey(y, m, d);
    if (total <= 0) {
      const next = { ...reprintTotalByMonth.value };
      delete next[key];
      reprintTotalByMonth.value = next;
    } else {
      reprintTotalByMonth.value = {
        ...reprintTotalByMonth.value,
        [key]: total,
      };
    }
    persistReprintTotals();
  }

  /**
   * Adds a new custom item with id item_N (N = next free number). Returns the new id.
   * Persists and flushes to PocketBase.
   */
  function addCustomItem(name: string, price = 0): string {
    const existing = customItems.value;
    let nextNum = 1;
    for (const item of existing) {
      const m = item.id.match(/^item_(\d+)$/);
      if (m) nextNum = Math.max(nextNum, parseInt(m[1], 10) + 1);
    }
    const id = `item_${nextNum}`;
    customItems.value = [
      ...existing,
      { id, name: name.trim() || "New item", price },
    ];
    persistCustomItems();
    return id;
  }

  /** Removes a custom item and its sales data. Persists and syncs to PB. */
  function removeCustomItem(id: string) {
    customItems.value = customItems.value.filter((item) => item.id !== id);
    const next = { ...customItemSalesByMonth.value };
    delete next[id];
    customItemSalesByMonth.value = next;
    persistCustomItems();
    persistCustomSales();
  }

  /** Updates custom item name (ignored if trimmed empty). Persists and schedules PB save. */
  function setCustomItemName(id: string, name: string) {
    const next = name.trim();
    if (!next) return;
    customItems.value = customItems.value.map((item) =>
      item.id === id ? { ...item, name: next } : item,
    );
    persistCustomItems();
  }

  /** Updates custom item price (negative ignored). Persists and schedules PB save. */
  function setCustomItemPrice(id: string, price: number) {
    if (price < 0) return;
    const item = customItems.value.find((i) => i.id === id);
    if (!item) return;
    item.price = price;
    persistCustomItems();
  }

  /** Sets pieces sold for a custom item for the selected date (or today). <= 0 removes the key. */
  function setCustomItemPieces(id: string, pieces: number) {
    const now = new Date();
    const y = selectedYear.value ?? now.getFullYear();
    const m = selectedMonth.value ?? now.getMonth() + 1;
    const d = selectedDay.value ?? now.getDate();
    const key = dateKey(y, m, d);
    const next = { ...customItemSalesByMonth.value };
    if (!next[id]) next[id] = {};
    const nextItem = { ...next[id] };
    if (pieces <= 0) {
      delete nextItem[key];
    } else {
      nextItem[key] = pieces;
    }
    if (Object.keys(nextItem).length === 0) {
      delete next[id];
    } else {
      next[id] = nextItem;
    }
    customItemSalesByMonth.value = next;
    persistCustomSales();
  }

  // -------------------------------------------------------------------------
  // Persistence: localStorage load/persist (and legacy migrations)
  // -------------------------------------------------------------------------

  /** Loads template sales from localStorage; migrates old number-per-template and YYYY-MM keys. */
  function loadSales() {
    try {
      const raw = localStorage.getItem(DASHBOARD_SALES_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        let data: Record<string, Record<string, number>> = {};
        if (parsed && typeof parsed === "object") {
          const isOldNumberFormat = Object.values(parsed).some(
            (v) => typeof v === "number",
          );
          if (isOldNumberFormat) {
            const now = new Date();
            const key = dateKey(
              now.getFullYear(),
              now.getMonth() + 1,
              now.getDate(),
            );
            for (const [id, val] of Object.entries(parsed)) {
              if (typeof val === "number") data[id] = { [key]: val };
              else if (typeof val === "object" && val !== null)
                data[id] = migrateMonthKeysToDateKeys(
                  val as Record<string, number>,
                );
            }
          } else {
            for (const [id, byKey] of Object.entries(parsed)) {
              if (typeof byKey === "object" && byKey !== null)
                data[id] = migrateMonthKeysToDateKeys(
                  byKey as Record<string, number>,
                );
            }
          }
        }
        salesByTemplateIdByMonth.value = data;
      }
    } catch (e) {
      console.error("Failed to load dashboard sales:", e);
    }
  }

  function loadTenderSales() {
    try {
      const raw = localStorage.getItem(DASHBOARD_TENDER_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Record<
        string,
        Record<string, TenderCount>
      >;
      if (!parsed || typeof parsed !== "object") return;
      const next: Record<string, Record<string, TenderCount>> = {};
      for (const [id, byDate] of Object.entries(parsed)) {
        if (!byDate || typeof byDate !== "object") continue;
        const dates: Record<string, TenderCount> = {};
        for (const [key, bucket] of Object.entries(byDate)) {
          if (!bucket || typeof bucket !== "object") continue;
          dates[key] = {
            cash: Math.max(0, Number(bucket.cash) || 0),
            qr: Math.max(0, Number(bucket.qr) || 0),
          };
        }
        next[id] = dates;
      }
      salesByTender.value = next;
    } catch (e) {
      console.error("Failed to load dashboard tender sales:", e);
    }
  }

  function persistTenderSales() {
    localStorage.setItem(
      DASHBOARD_TENDER_KEY,
      JSON.stringify(salesByTender.value),
    );
  }

  /** Saves template sales to localStorage and schedules PB sync. */
  function persistSales() {
    localStorage.setItem(
      DASHBOARD_SALES_KEY,
      JSON.stringify(salesByTemplateIdByMonth.value),
    );
    scheduleSaveToPb();
  }

  /** Loads reprint pieces from localStorage; migrates YYYY-MM keys. */
  function loadReprint() {
    try {
      const raw = localStorage.getItem(DASHBOARD_REPRINT_KEY);
      if (raw)
        reprintSalesByMonth.value = migrateMonthKeysToDateKeys(JSON.parse(raw));
    } catch (e) {
      console.error("Failed to load reprint sales:", e);
    }
  }

  /** Saves reprint pieces to localStorage and schedules PB sync. */
  function persistReprint() {
    localStorage.setItem(
      DASHBOARD_REPRINT_KEY,
      JSON.stringify(reprintSalesByMonth.value),
    );
    scheduleSaveToPb();
  }

  /** Loads reprint totals from localStorage; migrates YYYY-MM keys. */
  function loadReprintTotals() {
    try {
      const raw = localStorage.getItem(DASHBOARD_REPRINT_TOTALS_KEY);
      if (raw)
        reprintTotalByMonth.value = migrateMonthKeysToDateKeys(JSON.parse(raw));
    } catch (e) {
      console.error("Failed to load reprint totals:", e);
    }
  }

  /** Saves reprint totals to localStorage and schedules PB sync. */
  function persistReprintTotals() {
    localStorage.setItem(
      DASHBOARD_REPRINT_TOTALS_KEY,
      JSON.stringify(reprintTotalByMonth.value),
    );
    scheduleSaveToPb();
  }

  function loadReprintPrice() {
    try {
      const raw = localStorage.getItem(DASHBOARD_REPRINT_PRICE_KEY);
      if (raw != null) {
        const n = Number(raw);
        if (!Number.isNaN(n) && n >= 0) reprintPricePerUnit.value = n;
      }
    } catch (e) {
      console.error("Failed to load reprint price:", e);
    }
  }

  function persistReprintPrice() {
    localStorage.setItem(
      DASHBOARD_REPRINT_PRICE_KEY,
      String(reprintPricePerUnit.value),
    );
    scheduleSaveToPb();
  }

  /** Loads custom items from localStorage; migrates non-item_N IDs to item_1, item_2, … and stores mapping for sales rekey. */
  function loadCustomItems() {
    try {
      const raw = localStorage.getItem(DASHBOARD_CUSTOM_ITEMS_KEY);
      if (raw) customItems.value = JSON.parse(raw);
      const needsMigration = customItems.value.some(
        (t) => !/^item_\d+$/.test(t.id),
      );
      if (needsMigration && customItems.value.length > 0) {
        const mapping: Record<string, string> = {};
        customItems.value = customItems.value.map((item, i) => {
          const newId = `item_${i + 1}`;
          mapping[item.id] = newId;
          return { ...item, id: newId };
        });
        persistCustomItems();
        try {
          localStorage.setItem(
            CUSTOM_ITEM_ID_MIGRATION_KEY,
            JSON.stringify(mapping),
          );
        } catch (_) {}
      }
    } catch (e) {
      console.error("Failed to load custom items:", e);
    }
  }

  /** Saves custom items to localStorage, schedules PB sync, and flushes to PB (custom items replace in PB). */
  function persistCustomItems() {
    localStorage.setItem(
      DASHBOARD_CUSTOM_ITEMS_KEY,
      JSON.stringify(customItems.value),
    );
    scheduleSaveToPb();
    flushSaveToPb().catch(() => {});
  }

  /** Loads custom item sales from localStorage; migrates keys and applies item ID migration if present. */
  function loadCustomSales() {
    try {
      const raw = localStorage.getItem(DASHBOARD_CUSTOM_SALES_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Record<
          string,
          Record<string, number>
        >;
        const migrated: Record<string, Record<string, number>> = {};
        for (const [id, byKey] of Object.entries(parsed)) {
          if (typeof byKey === "object" && byKey !== null)
            migrated[id] = migrateMonthKeysToDateKeys(byKey);
        }
        const mappingRaw = localStorage.getItem(CUSTOM_ITEM_ID_MIGRATION_KEY);
        if (mappingRaw) {
          try {
            const mapping = JSON.parse(mappingRaw) as Record<string, string>;
            if (mapping && typeof mapping === "object") {
              const rekeyed: Record<string, Record<string, number>> = {};
              for (const [oldId, byDate] of Object.entries(migrated)) {
                const newId = mapping[oldId] ?? oldId;
                rekeyed[newId] = byDate;
              }
              customItemSalesByMonth.value = rekeyed;
              localStorage.removeItem(CUSTOM_ITEM_ID_MIGRATION_KEY);
              persistCustomSales();
              return;
            }
          } catch (_) {}
        }
        customItemSalesByMonth.value = migrated;
      }
    } catch (e) {
      console.error("Failed to load custom item sales:", e);
    }
  }

  /** Saves custom item sales to localStorage, schedules PB sync, and flushes to PB. */
  function persistCustomSales() {
    localStorage.setItem(
      DASHBOARD_CUSTOM_SALES_KEY,
      JSON.stringify(customItemSalesByMonth.value),
    );
    scheduleSaveToPb();
    flushSaveToPb().catch(() => {});
  }

  /** Inclusive date range for the sales summary. Empty string leaves that side open. */
  function setDateRange(from: string, to: string) {
    let start = from || "";
    let end = to || "";
    if (start && end && start > end) {
      const swap = start;
      start = end;
      end = swap;
    }
    rangeFrom.value = start;
    rangeTo.value = end;
    const anchor = end || start;
    if (anchor && /^\d{4}-\d{2}-\d{2}$/.test(anchor)) {
      const [y, m, d] = anchor.split("-").map(Number);
      selectedYear.value = y ?? null;
      selectedMonth.value = m ?? null;
      selectedDay.value = d ?? null;
    }
  }

  function setTenderFilter(tender: "all" | SaleTender) {
    tenderFilter.value = tender;
  }

  /** Sets the selected period filter (month/year and optionally day). Used by dashboard UI. */
  function setMonthYear(
    month: number | null,
    year: number | null,
    day?: number | null,
  ) {
    selectedMonth.value = month;
    selectedYear.value = year;
    if (day !== undefined) selectedDay.value = day;
  }

  /** Clears all dashboard data in memory and localStorage, then deletes all records for this kiosk in PocketBase. */
  async function resetDashboard(): Promise<void> {
    salesByTemplateIdByMonth.value = {};
    salesByTender.value = {};
    priceByTemplateId.value = {};
    reprintSalesByMonth.value = {};
    reprintTotalByMonth.value = {};
    reprintPricePerUnit.value = 0;
    customItems.value = [];
    customItemSalesByMonth.value = {};
    persistSales();
    persistTenderSales();
    persistPrices();
    persistReprint();
    persistReprintTotals();
    persistReprintPrice();
    persistCustomItems();
    persistCustomSales();
    await deleteAllDashboardDataFromPb();
  }

  /** Loads template prices from localStorage. */
  function loadPrices() {
    try {
      const raw = localStorage.getItem(DASHBOARD_PRICES_KEY);
      if (raw) priceByTemplateId.value = JSON.parse(raw);
    } catch (e) {
      console.error("Failed to load dashboard prices:", e);
    }
  }

  /** Saves template prices to localStorage and schedules PB sync. */
  function persistPrices() {
    localStorage.setItem(
      DASHBOARD_PRICES_KEY,
      JSON.stringify(priceByTemplateId.value),
    );
    scheduleSaveToPb();
  }

  // Load from localStorage on store creation (PB load is done by app when logged in).
  loadSales();
  loadTenderSales();
  loadPrices();
  setDateRange(todayKey(), todayKey());
  loadReprint();
  loadReprintTotals();
  loadReprintPrice();
  loadCustomItems();
  loadCustomSales();

  return {
    selectedDay,
    selectedMonth,
    selectedYear,
    rangeFrom,
    rangeTo,
    tenderFilter,
    cashSales,
    qrSales,
    salesByTemplateIdByMonth,
    priceByTemplateId,
    reprintSalesByMonth,
    reprintTotalByMonth,
    reprintPricePerUnit,
    customItems,
    customItemSalesByMonth,
    salesPerTemplate,
    itemSalesSummary,
    totalPiecesSold,
    totalSales,
    setPiecesSold,
    setPricePerTemplate,
    recordSale,
    recordSessionSale,
    recordReprintSale,
    recordCustomItemSale,
    setReprintPiecesForMonth,
    setReprintTotalForMonth,
    setReprintPricePerUnit,
    addCustomItem,
    removeCustomItem,
    setCustomItemName,
    setCustomItemPrice,
    setCustomItemPieces,
    setMonthYear,
    setDateRange,
    setTenderFilter,
    loadSales,
    loadPrices,
    initFromPocketBase,
    resetDashboard,
    lastSyncError,
  };
});
