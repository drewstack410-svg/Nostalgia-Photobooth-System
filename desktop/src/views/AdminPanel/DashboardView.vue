<script setup lang="ts">
/**
 * Dashboard view: sales summary, date filter, Sales by Item (with add/remove),
 * Sales by Template, and Excel export (single sheet with styling).
 */
import { computed, onMounted, ref } from "vue";
// xlsx-js-style is huge — only pull it in when the operator exports.
import DataTable from "@/components/DataTable.vue";
import type { DataTableColumn } from "@/components/DataTable.vue";
import { useDashboardStore } from "@/stores/dashboard";
import { confirmDelete } from "@/composables/useConfirmDialog";
import { pb } from "@/lib/pocketbase";

const dashboard = useDashboardStore();

const showResetModal = ref(false);
const resetPassword = ref("");
const resetError = ref("");
const resetSubmitting = ref(false);

async function removeCustomItem(row: { itemId: string; item: string }) {
  const ok = await confirmDelete({
    title: "Remove item?",
    message: `Remove “${row.item}” from the sales list? This cannot be undone.`,
    confirmLabel: "Remove",
  });
  if (!ok) return;
  dashboard.removeCustomItem(row.itemId);
}

function openResetModal() {
  showResetModal.value = true;
  resetPassword.value = "";
  resetError.value = "";
}

function closeResetModal() {
  showResetModal.value = false;
  resetPassword.value = "";
  resetError.value = "";
}

async function confirmReset() {
  const pwd = resetPassword.value.trim();
  if (!pwd) {
    resetError.value = "Please enter your password.";
    return;
  }
  const envEmail =
    typeof import.meta.env?.VITE_ADMIN_EMAIL === "string"
      ? import.meta.env.VITE_ADMIN_EMAIL.trim()
      : "";
  if (!envEmail) {
    resetError.value = "Admin email not configured.";
    return;
  }
  resetError.value = "";
  resetSubmitting.value = true;
    try {
      await pb.collection("_superusers").authWithPassword(envEmail, pwd);
  } catch {
    resetError.value = "Wrong password.";
    resetSubmitting.value = false;
    return;
  }
  try {
    await dashboard.resetDashboard();
    closeResetModal();
  } catch {
    resetError.value = "Failed to reset database.";
  } finally {
    resetSubmitting.value = false;
  }
}

const COLUMNS = {
  item: "Item",
  template: "Template",
  piecesSold: "Pieces sold",
  pricePerUnit: "Price per unit",
  totalSales: "Total sales",
} as const;

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function formatRangeDay(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}

const filterLabel = computed(() => {
  const from = dashboard.rangeFrom;
  const to = dashboard.rangeTo;
  let period = "All dates";
  if (from && to && from === to) period = formatRangeDay(from);
  else if (from && to) period = `${formatRangeDay(from)} – ${formatRangeDay(to)}`;
  else if (from) period = `From ${formatRangeDay(from)}`;
  else if (to) period = `Through ${formatRangeDay(to)}`;
  const pay =
    dashboard.tenderFilter === "cash"
      ? "Bypass"
      : dashboard.tenderFilter === "qr"
        ? "QR"
        : "Bypass and QR";
  return `${period} · ${pay}`;
});

function isoDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

type RangePreset = "today" | "week" | "month" | "all";

const RANGE_PRESETS: { id: RangePreset; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "week", label: "7 days" },
  { id: "month", label: "This month" },
  { id: "all", label: "All time" },
];

function presetRange(id: RangePreset): [string, string] {
  const now = new Date();
  const today = isoDay(now);
  if (id === "today") return [today, today];
  if (id === "week") {
    const start = new Date(now);
    start.setDate(start.getDate() - 6);
    return [isoDay(start), today];
  }
  if (id === "month") {
    return [isoDay(new Date(now.getFullYear(), now.getMonth(), 1)), today];
  }
  return ["", ""];
}

const activePreset = computed<RangePreset | null>(() => {
  for (const p of RANGE_PRESETS) {
    const [from, to] = presetRange(p.id);
    if (dashboard.rangeFrom === from && dashboard.rangeTo === to) return p.id;
  }
  return null;
});

function applyPreset(id: RangePreset) {
  const [from, to] = presetRange(id);
  dashboard.setDateRange(from, to);
}

const TENDERS: { id: "all" | "cash" | "qr"; label: string }[] = [
  { id: "all", label: "All" },
  { id: "cash", label: "Bypass" },
  { id: "qr", label: "QR" },
];

const cashShare = computed(() => {
  const cash = dashboard.cashSales.total;
  const qr = dashboard.qrSales.total;
  const sum = cash + qr;
  return sum > 0 ? Math.round((cash / sum) * 100) : null;
});

const topTemplate = computed(() => {
  let best: { name: string; pieces: number } | null = null;
  for (const s of dashboard.salesPerTemplate) {
    if (s.piecesSold > 0 && (!best || s.piecesSold > best.pieces)) {
      best = { name: s.templateName, pieces: s.piecesSold };
    }
  }
  return best;
});

function onRangeFromChange(e: Event) {
  const value = (e.target as HTMLInputElement).value;
  dashboard.setDateRange(value, dashboard.rangeTo);
}

function onRangeToChange(e: Event) {
  const value = (e.target as HTMLInputElement).value;
  dashboard.setDateRange(dashboard.rangeFrom, value);
}

type TemplateRow = {
  templateId: string;
  item: string;
  piecesSold: number;
  pricePerUnit: number;
  totalSales: number;
};

type ItemRow = {
  itemType: string;
  itemId?: string;
  item: string;
  piecesSold: number;
  pricePerUnit: number;
  totalSales: number;
};

function onEditTemplate(row: Record<string, unknown>) {
  openEditTemplateModal(row as unknown as TemplateRow);
}

function onEditItem(row: Record<string, unknown>) {
  openEditItemModal(row as unknown as ItemRow);
}

function onRemoveItem(row: Record<string, unknown>) {
  void removeCustomItem(row as unknown as { itemId: string; item: string });
}

onMounted(() => {
  if (!dashboard.rangeFrom && !dashboard.rangeTo) applyPreset("today");
});

/** PHP currency; zero shown as em dash. */
function formatCurrency(value: unknown): string {
  const n = Number(value ?? 0);
  return n === 0
    ? "—"
    : new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: "PHP",
      }).format(n);
}

/** Headline totals read better as ₱0.00 than as a dash. */
function formatMoney(value: unknown): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "PHP",
  }).format(Number(value ?? 0));
}

const columns: DataTableColumn[] = [
  { key: "item", label: COLUMNS.template, class: "col-name" },
  {
    key: "piecesSold",
    label: "Sold",
    formatter: (v) => Number(v ?? 0),
    class: "col-number col-narrow",
  },
  {
    key: "pricePerUnit",
    label: "Price",
    formatter: formatCurrency,
    class: "col-number",
  },
  {
    key: "totalSales",
    label: "Total",
    formatter: formatCurrency,
    class: "col-number",
  },
  {
    key: "action",
    label: "",
    slot: "template-action",
    class: "col-actions",
  },
];

/** Best sellers first; unsold templates keep their catalog order. */
const rows = computed(() =>
  dashboard.salesPerTemplate
    .map((s, i) => ({
      templateId: s.templateId,
      item: s.templateName,
      piecesSold: s.piecesSold,
      pricePerUnit: s.pricePerTemplate,
      totalSales: s.total,
      order: i,
    }))
    .sort(
      (a, b) =>
        b.totalSales - a.totalSales ||
        b.piecesSold - a.piecesSold ||
        a.order - b.order,
    ),
);

// Edit template modal
const showEditTemplateModal = ref(false);
const editTemplateRow = ref<{
  templateId: string;
  item: string;
  piecesSold: number;
  pricePerUnit: number;
  totalSales: number;
} | null>(null);
const editTemplatePieces = ref(0);
const editTemplatePrice = ref(0);

function openEditTemplateModal(row: {
  templateId: string;
  item: string;
  piecesSold: number;
  pricePerUnit: number;
  totalSales: number;
}) {
  editTemplateRow.value = row;
  editTemplatePieces.value = row.piecesSold;
  editTemplatePrice.value = row.pricePerUnit;
  showEditTemplateModal.value = true;
}

function closeEditTemplateModal() {
  editTemplateRow.value = null;
  showEditTemplateModal.value = false;
}

function saveEditTemplate() {
  if (!editTemplateRow.value) return;
  const now = new Date();
  const y = dashboard.selectedYear ?? now.getFullYear();
  const m = dashboard.selectedMonth ?? now.getMonth() + 1;
  const day = dashboard.selectedDay ?? now.getDate();
  dashboard.setPiecesSold(
    editTemplateRow.value.templateId,
    Math.max(0, Math.floor(editTemplatePieces.value)),
    y,
    m,
    day,
  );
  if (editTemplatePrice.value >= 0)
    dashboard.setPricePerTemplate(
      editTemplateRow.value.templateId,
      editTemplatePrice.value,
    );
  closeEditTemplateModal();
}

// Item table: display-only cells, Action column with Edit (and Remove for custom)
const itemColumns = computed<DataTableColumn[]>(() => [
  { key: "item", label: COLUMNS.item, class: "col-name" },
  {
    key: "piecesSold",
    label: "Sold",
    formatter: (v) => Number(v ?? 0),
    class: "col-number col-narrow",
  },
  {
    key: "pricePerUnit",
    label: "Price",
    formatter: (v, row) => {
      const t = (row as { itemType: string }).itemType;
      return t === "photo_strip" ? "—" : formatCurrency(v);
    },
    class: "col-number",
  },
  {
    key: "totalSales",
    label: "Total",
    formatter: formatCurrency,
    class: "col-number",
  },
  {
    key: "action",
    label: "",
    slot: "item-actions",
    class: "col-actions",
  },
]);

const itemRows = computed(() =>
  dashboard.itemSalesSummary.map((s) => ({
    itemType: s.itemType,
    itemId: s.itemId,
    item: s.itemName,
    piecesSold: s.piecesSold,
    pricePerUnit: s.pricePerUnit,
    totalSales: s.total,
  })),
);

// Edit item modal
const showEditItemModal = ref(false);
const editItemRow = ref<{
  itemType: string;
  itemId?: string;
  item: string;
  piecesSold: number;
  pricePerUnit: number;
  totalSales: number;
} | null>(null);
const editItemName = ref("");
const editItemPieces = ref(0);
const editItemPrice = ref(0);
const editItemTotal = ref(0);

function openEditItemModal(row: {
  itemType: string;
  itemId?: string;
  item: string;
  piecesSold: number;
  pricePerUnit: number;
  totalSales: number;
}) {
  editItemRow.value = row;
  editItemName.value = row.item;
  editItemPieces.value = row.piecesSold;
  editItemPrice.value = row.pricePerUnit;
  editItemTotal.value = row.totalSales;
  showEditItemModal.value = true;
}

function closeEditItemModal() {
  editItemRow.value = null;
  showEditItemModal.value = false;
}

function saveEditItem() {
  if (!editItemRow.value) return;
  const r = editItemRow.value;
  if (r.itemType === "photo_strip") {
    closeEditItemModal();
    return;
  }
  if (r.itemType === "reprint") {
    dashboard.setReprintPiecesForMonth(
      Math.max(0, Math.floor(editItemPieces.value)),
    );
    dashboard.setReprintTotalForMonth(Math.max(0, editItemTotal.value));
    if (editItemPrice.value >= 0)
      dashboard.setReprintPricePerUnit(editItemPrice.value);
  } else if (r.itemType === "custom" && r.itemId) {
    dashboard.setCustomItemPieces(
      r.itemId,
      Math.max(0, Math.floor(editItemPieces.value)),
    );
    if (editItemName.value.trim())
      dashboard.setCustomItemName(r.itemId, editItemName.value.trim());
    if (editItemPrice.value >= 0)
      dashboard.setCustomItemPrice(r.itemId, editItemPrice.value);
  }
  closeEditItemModal();
}

const editItemShowPricePerUnit = computed(
  () =>
    editItemRow.value && editItemRow.value.itemType !== "photo_strip",
);
const editItemShowTotal = computed(
  () => editItemRow.value && editItemRow.value.itemType === "reprint",
);
const editItemShowName = computed(
  () => editItemRow.value && editItemRow.value.itemType === "custom",
);
const editItemIsPhotoStrip = computed(
  () => editItemRow.value && editItemRow.value.itemType === "photo_strip",
);

const showAddItemModal = ref(false);
const newItemName = ref("");
const newItemPrice = ref<number>(0);
const newItemPieces = ref<number>(0);

function openAddItemModal() {
  newItemName.value = "";
  newItemPrice.value = 0;
  newItemPieces.value = 0;
  showAddItemModal.value = true;
}

function closeAddItemModal() {
  showAddItemModal.value = false;
}

function addItem() {
  const name = newItemName.value.trim() || "New item";
  const id = dashboard.addCustomItem(name, newItemPrice.value);
  const pieces = Math.max(0, Math.floor(Number(newItemPieces.value) || 0));
  // Pieces are stored for the selected month/year (or current month when "All").
  if (pieces > 0) dashboard.setCustomItemPieces(id, pieces);
  newItemName.value = "";
  newItemPrice.value = 0;
  newItemPieces.value = 0;
  closeAddItemModal();
}

/**
 * One sheet: sales summary, then Sales by Item and Sales by Template.
 * The period stays in column A. A long date in column B makes previewers
 * widen "Pieces sold" and wrap "Total sales", so the totals look shifted.
 */
async function exportToExcel() {
  const mod = await import("xlsx-js-style");
  const XLSX = (mod as { default?: typeof mod }).default ?? mod;
  const periodLabel = filterLabel.value;
  const period =
    dashboard.rangeFrom || dashboard.rangeTo
      ? `${dashboard.rangeFrom || "start"}-to-${dashboard.rangeTo || "end"}`
      : "All-dates";

  type Cell = string | number;
  const aoa: Cell[][] = [];
  const blank = (): Cell[] => ["", "", "", ""];
  const summaryMoney = (n: number): Cell => (n === 0 ? "—" : n);

  aoa.push(["Sales Summary", "", "", ""]);
  aoa.push([`Period: ${periodLabel}`, "", "", ""]);
  aoa.push(["Total pieces sold", dashboard.totalPiecesSold, "", ""]);
  aoa.push(["Total sales", summaryMoney(dashboard.totalSales), "", ""]);
  aoa.push(["Bypass", summaryMoney(dashboard.cashSales.total), "", ""]);
  aoa.push(["QR", summaryMoney(dashboard.qrSales.total), "", ""]);
  aoa.push(blank());

  const itemTitle = aoa.length;
  aoa.push(["Sales by Item", "", "", ""]);
  const itemHeader = aoa.length;
  aoa.push([
    COLUMNS.item,
    COLUMNS.piecesSold,
    COLUMNS.pricePerUnit,
    COLUMNS.totalSales,
  ]);
  const itemStart = aoa.length;
  for (const r of itemRows.value) {
    aoa.push([
      r.item,
      r.piecesSold,
      r.pricePerUnit === 0 ? "—" : r.pricePerUnit,
      r.totalSales,
    ]);
  }
  const itemEnd = aoa.length;
  aoa.push(blank());

  const templateTitle = aoa.length;
  aoa.push(["Sales by Template", "", "", ""]);
  const templateHeader = aoa.length;
  aoa.push([
    COLUMNS.template,
    COLUMNS.piecesSold,
    COLUMNS.pricePerUnit,
    COLUMNS.totalSales,
  ]);
  const templateStart = aoa.length;
  for (const r of rows.value) {
    aoa.push([r.item, r.piecesSold, r.pricePerUnit, r.totalSales]);
  }
  const templateEnd = aoa.length;

  const sheet = XLSX.utils.aoa_to_sheet(aoa);
  // width + wch: some previews (iPad Files) only honor one of the two.
  sheet["!cols"] = [24, 16, 18, 16].map((wch) => ({
    wch,
    width: wch,
  }));
  sheet["!merges"] = [0, 1, itemTitle, templateTitle].map((r) => ({
    s: { r, c: 0 },
    e: { r, c: 3 },
  }));
  sheet["!rows"] = aoa.map((_, r) => ({ hpt: r === 0 ? 22 : 18 }));

  const line = { style: "thin", color: { rgb: "D9D0C7" } };
  const border = { top: line, bottom: line, left: line, right: line };
  const titleStyle = {
    font: { bold: true, sz: 14, color: { rgb: "3D2914" } },
    alignment: { vertical: "center", wrapText: false },
  };
  const sectionStyle = {
    font: { bold: true, sz: 12, color: { rgb: "3D2914" } },
    alignment: { vertical: "center", wrapText: false },
  };
  const labelStyle = {
    font: { bold: true, sz: 11 },
    alignment: { vertical: "center", wrapText: false },
    border,
  };
  const headerStyle = {
    font: { bold: true, sz: 11, color: { rgb: "3D2914" } },
    fill: { fgColor: { rgb: "E8DED4" } },
    alignment: { horizontal: "center", vertical: "center", wrapText: false },
    border,
  };
  const nameStyle = {
    font: { sz: 11 },
    alignment: { horizontal: "left", vertical: "center", wrapText: false },
    border,
  };
  const countStyle = {
    font: { sz: 11 },
    alignment: { horizontal: "center", vertical: "center", wrapText: false },
    border,
    numFmt: "#,##0",
  };
  const moneyStyle = {
    font: { sz: 11 },
    alignment: { horizontal: "right", vertical: "center", wrapText: false },
    border,
    numFmt: '"₱"#,##0.00',
  };
  const amountStyle = {
    font: { sz: 11 },
    alignment: { horizontal: "right", vertical: "center", wrapText: false },
    border,
    numFmt: "#,##0.##",
  };

  function paint(r: number, c: number, style: Record<string, unknown>) {
    const addr = XLSX.utils.encode_cell({ r, c });
    const cell = sheet[addr];
    if (!cell || typeof cell !== "object") return;
    cell.s = style;
    const fmt = style.numFmt;
    if (typeof fmt === "string" && cell.t === "n") cell.z = fmt;
  }

  paint(0, 0, titleStyle);
  paint(1, 0, {
    font: { sz: 11 },
    alignment: { vertical: "center", wrapText: false },
  });
  for (let r = 2; r <= 5; r++) {
    paint(r, 0, labelStyle);
    paint(r, 1, r === 2 ? countStyle : moneyStyle);
  }

  function paintTable(title: number, header: number, start: number, end: number) {
    paint(title, 0, sectionStyle);
    for (let c = 0; c < 4; c++) {
      paint(header, c, {
        ...headerStyle,
        alignment: {
          horizontal: c === 0 ? "left" : "center",
          vertical: "center",
          wrapText: false,
        },
      });
    }
    for (let r = start; r < end; r++) {
      paint(r, 0, nameStyle);
      paint(r, 1, countStyle);
      const price = sheet[XLSX.utils.encode_cell({ r, c: 2 })];
      paint(r, 2, price?.t === "n" ? amountStyle : countStyle);
      paint(r, 3, amountStyle);
    }
  }

  paintTable(itemTitle, itemHeader, itemStart, itemEnd);
  paintTable(templateTitle, templateHeader, templateStart, templateEnd);

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet, "Sales Summary");
  XLSX.writeFile(wb, `Dashboard-${period}.xlsx`);
}
</script>

<template>
  <div class="tab-content dashboard-content">
    <div
      v-if="showResetModal"
      class="dashboard-reset-overlay"
      @click.self="closeResetModal"
    >
      <div class="dashboard-reset-modal">
        <h3 class="dashboard-reset-modal__title">Reset Dashboard</h3>
        <p class="dashboard-reset-modal__message">
          Are you sure you want to reset all dashboard data? All sales, prices,
          reprint totals, and custom items will be cleared. This cannot be
          undone.
        </p>
        <p class="dashboard-reset-modal__hint">
          Enter your admin password to confirm.
        </p>
        <input
          v-model="resetPassword"
          type="password"
          class="dashboard-reset-modal__input"
          placeholder="Admin password"
          autocomplete="current-password"
          :disabled="resetSubmitting"
          @keydown.enter="confirmReset"
        />
        <p v-if="resetError" class="dashboard-reset-modal__error">
          {{ resetError }}
        </p>
        <div class="dashboard-reset-modal__actions">
          <button
            type="button"
            class="dashboard-reset-modal__btn dashboard-reset-modal__btn--cancel"
            :disabled="resetSubmitting"
            @click="closeResetModal"
          >
            Cancel
          </button>
          <button
            type="button"
            class="dashboard-reset-modal__btn dashboard-reset-modal__btn--confirm"
            :disabled="resetSubmitting"
            @click="confirmReset"
          >
            {{ resetSubmitting ? "Resetting…" : "Confirm reset" }}
          </button>
        </div>
      </div>
    </div>
    <section class="dash">
      <div v-if="dashboard.lastSyncError" class="dashboard-sync-error">
        Could not sync to PocketBase — check that you're logged in and the
        server is running.
      </div>

      <div class="dash-toolbar">
        <div class="dash-seg" role="group" aria-label="Date range">
          <button
            v-for="p in RANGE_PRESETS"
            :key="p.id"
            type="button"
            class="dash-seg__btn"
            :class="{ 'is-on': activePreset === p.id }"
            :aria-pressed="activePreset === p.id"
            @click="applyPreset(p.id)"
          >
            {{ p.label }}
          </button>
        </div>
        <div class="dash-range">
          <input
            type="date"
            class="dash-date"
            aria-label="From date"
            :value="dashboard.rangeFrom"
            @change="onRangeFromChange"
          />
          <span aria-hidden="true">–</span>
          <input
            type="date"
            class="dash-date"
            aria-label="To date"
            :value="dashboard.rangeTo"
            @change="onRangeToChange"
          />
        </div>
        <div class="dash-seg" role="group" aria-label="Payment type">
          <button
            v-for="t in TENDERS"
            :key="t.id"
            type="button"
            class="dash-seg__btn"
            :class="{ 'is-on': dashboard.tenderFilter === t.id }"
            :aria-pressed="dashboard.tenderFilter === t.id"
            @click="dashboard.setTenderFilter(t.id)"
          >
            {{ t.label }}
          </button>
        </div>
        <div class="dash-toolbar__end">
          <button type="button" class="dash-btn" @click="exportToExcel">
            Export Excel
          </button>
          <button
            type="button"
            class="dash-btn dash-btn--quiet"
            @click="openResetModal"
          >
            Reset
          </button>
        </div>
      </div>

      <div class="dash-kpis">
        <div class="dash-kpi dash-kpi--main">
          <span class="dash-kpi__label">Total sales</span>
          <span class="dash-kpi__value">{{ formatMoney(dashboard.totalSales) }}</span>
          <span class="dash-kpi__sub">{{ filterLabel }}</span>
        </div>
        <div class="dash-kpi">
          <span class="dash-kpi__label">Pieces sold</span>
          <span class="dash-kpi__value">{{ dashboard.totalPiecesSold }}</span>
        </div>
        <div class="dash-kpi">
          <span class="dash-kpi__label">Bypass</span>
          <span class="dash-kpi__value dash-kpi__value--sm">
            {{ formatMoney(dashboard.cashSales.total) }}
          </span>
          <span class="dash-kpi__sub">
            {{ cashShare == null ? "No tagged payments" : `${cashShare}% of total` }}
          </span>
        </div>
        <div class="dash-kpi">
          <span class="dash-kpi__label">QR</span>
          <span class="dash-kpi__value dash-kpi__value--sm">
            {{ formatMoney(dashboard.qrSales.total) }}
          </span>
          <span class="dash-kpi__sub">
            {{ cashShare == null ? "No tagged payments" : `${100 - cashShare}% of total` }}
          </span>
        </div>
        <div class="dash-kpi">
          <span class="dash-kpi__label">Voucher</span>
          <span class="dash-kpi__value dash-kpi__value--sm">
            {{ formatMoney((dashboard as any).voucherSales?.total ?? 0) }}
          </span>
          <span class="dash-kpi__sub">
            Voucher sessions
          </span>
        </div>
        <div class="dash-kpi">
          <span class="dash-kpi__label">Top template</span>
          <span class="dash-kpi__value dash-kpi__value--sm dash-kpi__value--clip">
            {{ topTemplate ? topTemplate.name : "—" }}
          </span>
          <span v-if="topTemplate" class="dash-kpi__sub">
            {{ topTemplate.pieces }} sold
          </span>
        </div>
      </div>

      <div class="dash-tables">
        <div class="dash-panel">
          <div class="dash-panel__head">
            <h2 class="dash-panel__title">By template</h2>
          </div>
          <DataTable
            :columns="columns"
            :rows="rows"
            empty-message="No templates yet — add them in Settings."
          >
            <template #cell-template-action="{ row }">
              <button
                type="button"
                class="dashboard-edit-btn"
                aria-label="Edit template sales"
                @click="onEditTemplate(row)"
              >
                Edit
              </button>
            </template>
          </DataTable>
        </div>

        <div class="dash-panel">
          <div class="dash-panel__head">
            <h2 class="dash-panel__title">By item</h2>
            <button
              type="button"
              class="dash-btn dash-btn--small"
              @click="openAddItemModal"
            >
              + Add item
            </button>
          </div>
          <DataTable
            :columns="itemColumns"
            :rows="itemRows"
            empty-message="No item data."
          >
            <template #cell-item-actions="{ row }">
              <div class="dashboard-row-actions">
                <button
                  type="button"
                  class="dashboard-edit-btn"
                  aria-label="Edit item"
                  @click="onEditItem(row)"
                >
                  Edit
                </button>
                <button
                  v-if="row.itemType === 'custom'"
                  type="button"
                  class="dashboard-remove-item-btn"
                  aria-label="Remove item"
                  title="Remove item"
                  @click="onRemoveItem(row)"
                >
                  ✕
                </button>
              </div>
            </template>
          </DataTable>
        </div>
      </div>
    </section>

    <!-- Edit template modal -->
    <Teleport to="body">
      <div
        v-if="showEditTemplateModal && editTemplateRow"
        class="add-item-modal-overlay"
        role="dialog"
        aria-modal="true"
        aria-labelledby="edit-template-modal-title"
        @click.self="closeEditTemplateModal"
      >
        <div class="add-item-modal">
          <h3 id="edit-template-modal-title" class="add-item-modal__title">
            Edit template
          </h3>
          <p class="add-item-modal__subtitle">{{ editTemplateRow.item }}</p>
          <div class="add-item-modal__form">
            <label class="add-item-modal__label">
              <span class="add-item-modal__label-text">Pieces sold</span>
              <input
                v-model.number="editTemplatePieces"
                type="number"
                min="0"
                step="1"
                class="add-item-modal__input"
              />
            </label>
            <label class="add-item-modal__label">
              <span class="add-item-modal__label-text">Price per unit (₱)</span>
              <input
                v-model.number="editTemplatePrice"
                type="number"
                min="0"
                step="0.01"
                class="add-item-modal__input"
              />
            </label>
          </div>
          <div class="add-item-modal__actions">
            <button
              type="button"
              class="add-item-modal__btn add-item-modal__btn--secondary"
              @click="closeEditTemplateModal"
            >
              Cancel
            </button>
            <button
              type="button"
              class="add-item-modal__btn add-item-modal__btn--primary"
              @click="saveEditTemplate"
            >
              Save
            </button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- Edit item modal -->
    <Teleport to="body">
      <div
        v-if="showEditItemModal && editItemRow"
        class="add-item-modal-overlay"
        role="dialog"
        aria-modal="true"
        aria-labelledby="edit-item-modal-title"
        @click.self="closeEditItemModal"
      >
        <div class="add-item-modal">
          <h3 id="edit-item-modal-title" class="add-item-modal__title">
            Edit item
          </h3>
          <p v-if="editItemIsPhotoStrip" class="add-item-modal__help">
            Photo strip total is the sum of Sales by Template. Edit templates
            there.
          </p>
          <template v-else>
            <div class="add-item-modal__form">
              <label v-if="editItemShowName" class="add-item-modal__label">
                <span class="add-item-modal__label-text">Item name</span>
                <input
                  v-model="editItemName"
                  type="text"
                  class="add-item-modal__input"
                />
              </label>
              <label class="add-item-modal__label">
                <span class="add-item-modal__label-text">Pieces sold</span>
                <input
                  v-model.number="editItemPieces"
                  type="number"
                  min="0"
                  step="1"
                  class="add-item-modal__input"
                />
              </label>
              <label
                v-if="editItemShowPricePerUnit"
                class="add-item-modal__label"
              >
                <span class="add-item-modal__label-text"
                  >Price per unit (₱)</span
                >
                <input
                  v-model.number="editItemPrice"
                  type="number"
                  min="0"
                  step="0.01"
                  class="add-item-modal__input"
                />
              </label>
              <label v-if="editItemShowTotal" class="add-item-modal__label">
                <span class="add-item-modal__label-text">Total sales (₱)</span>
                <input
                  v-model.number="editItemTotal"
                  type="number"
                  min="0"
                  step="0.01"
                  class="add-item-modal__input"
                />
              </label>
            </div>
            <div class="add-item-modal__actions">
              <button
                type="button"
                class="add-item-modal__btn add-item-modal__btn--secondary"
                @click="closeEditItemModal"
              >
                Cancel
              </button>
              <button
                type="button"
                class="add-item-modal__btn add-item-modal__btn--primary"
                @click="saveEditItem"
              >
                Save
              </button>
            </div>
          </template>
          <div v-if="editItemIsPhotoStrip" class="add-item-modal__actions">
            <button
              type="button"
              class="add-item-modal__btn add-item-modal__btn--primary"
              @click="closeEditItemModal"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- Add item modal: name, pieces sold, price; teleported to body for correct stacking. -->
    <Teleport to="body">
      <div
        v-if="showAddItemModal"
        class="add-item-modal-overlay"
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-item-modal-title"
        @click.self="closeAddItemModal"
      >
        <div class="add-item-modal">
          <h3 id="add-item-modal-title" class="add-item-modal__title">
            Add item
          </h3>
          <div class="add-item-modal__form">
            <label class="add-item-modal__label">
              <span class="add-item-modal__label-text">Item name</span>
              <input
                v-model="newItemName"
                type="text"
                class="add-item-modal__input"
                placeholder="e.g. Keychain, Mug"
                @keydown.enter.prevent="addItem"
              />
            </label>
            <label class="add-item-modal__label">
              <span class="add-item-modal__label-text">Pieces sold</span>
              <input
                v-model.number="newItemPieces"
                type="number"
                min="0"
                step="1"
                class="add-item-modal__input"
                placeholder="0"
                @keydown.enter.prevent="addItem"
              />
            </label>
            <label class="add-item-modal__label">
              <span class="add-item-modal__label-text">Price (₱)</span>
              <input
                v-model.number="newItemPrice"
                type="number"
                min="0"
                step="0.01"
                class="add-item-modal__input"
                placeholder="0.00"
                @keydown.enter.prevent="addItem"
              />
            </label>
          </div>
          <div class="add-item-modal__actions">
            <button
              type="button"
              class="add-item-modal__btn add-item-modal__btn--secondary"
              @click="closeAddItemModal"
            >
              Cancel
            </button>
            <button
              type="button"
              class="add-item-modal__btn add-item-modal__btn--primary"
              @click="addItem"
            >
              Add item
            </button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.tab-content {
  flex: 1;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 1.5rem;
}

.dashboard-content {
  padding: 1rem 1.25rem 1.5rem;
}

.section {
  background: transparent;
  border-radius: 12px;
  padding: 0;
}

.section-title {
  font-family: var(--font-display);
  font-size: 1.25rem;
  font-weight: 700;
  color: var(--color-brown-dark);
  margin: 0 0 0.5rem 0;
}

.section-title--secondary {
  margin-top: 1.5rem;
  margin-bottom: 0.5rem;
}

.dashboard-sync-error {
  padding: 0.75rem 1rem;
  margin-bottom: 1rem;
  background: rgba(180, 60, 50, 0.12);
  border: 1px solid rgba(180, 60, 50, 0.4);
  border-radius: 8px;
  font-size: 0.9rem;
  color: var(--color-brown-dark);
}

.dash {
  display: flex;
  flex-direction: column;
  gap: 0.9rem;
  container-type: inline-size;
}

.dash-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem 0.75rem;
}

.dash-toolbar__end {
  display: flex;
  gap: 0.4rem;
  margin-left: auto;
}

.dash-seg {
  display: inline-flex;
  padding: 0.18rem;
  border: 1px solid var(--color-brown-light);
  border-radius: 10px;
  background: var(--color-cream);
}

.dash-seg__btn {
  padding: 0.35rem 0.75rem;
  border: 0;
  border-radius: 7px;
  background: transparent;
  font-family: var(--font-display);
  font-size: 0.85rem;
  font-weight: 600;
  color: var(--color-brown);
  cursor: pointer;
  white-space: nowrap;
}

.dash-seg__btn:hover {
  color: var(--color-brown-dark);
}

.dash-seg__btn.is-on {
  background: var(--color-brown-dark);
  color: var(--color-cream);
}

.dash-range {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  color: var(--color-brown);
}

.dash-date {
  padding: 0.32rem 0.45rem;
  border: 1px solid var(--color-brown-light);
  border-radius: 8px;
  background: var(--color-cream);
  font-family: var(--font-body);
  font-size: 0.85rem;
  color: var(--color-brown-dark);
}

.dash-date:focus {
  outline: none;
  border-color: var(--color-brown);
  box-shadow: 0 0 0 2px rgba(92, 64, 51, 0.15);
}

.dash-btn {
  padding: 0.42rem 0.9rem;
  border: 1px solid var(--color-brown);
  border-radius: 8px;
  background: var(--color-cream);
  font-family: var(--font-display);
  font-size: 0.85rem;
  font-weight: 600;
  color: var(--color-brown-dark);
  cursor: pointer;
}

.dash-btn:hover {
  background: var(--color-cream-dark);
}

.dash-btn--quiet {
  border-color: transparent;
  background: transparent;
  color: #9a3b32;
}

.dash-btn--quiet:hover {
  background: rgba(154, 59, 50, 0.08);
}

.dash-btn--small {
  padding: 0.25rem 0.6rem;
  font-size: 0.8rem;
}

.dash-kpis {
  display: grid;
  grid-template-columns: 1.3fr 0.8fr 1.1fr 1fr;
  gap: 0.6rem;
}

.dash-kpi {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  min-width: 0;
  padding: 0.75rem 0.9rem;
  border: 1px solid var(--color-brown-light);
  border-radius: 12px;
  background: var(--color-cream);
}

.dash-kpi--main {
  background: var(--color-brown-dark);
  border-color: var(--color-brown-dark);
}

.dash-kpi__label {
  font-family: var(--font-display);
  font-size: 0.72rem;
  font-weight: 700;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  color: var(--color-brown);
}

.dash-kpi__value {
  font-family: var(--font-display);
  font-size: 1.6rem;
  font-weight: 700;
  line-height: 1.15;
  color: var(--color-brown-dark);
}

.dash-kpi__value--sm {
  font-size: 1.1rem;
  padding-top: 0.25rem;
}

.dash-kpi__value--clip {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.dash-kpi__sep {
  color: var(--color-brown-light);
}

.dash-kpi__sub {
  font-family: var(--font-body);
  font-size: 0.78rem;
  color: var(--color-brown);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.dash-kpi--main .dash-kpi__label,
.dash-kpi--main .dash-kpi__sub {
  color: rgba(244, 234, 213, 0.75);
}

.dash-kpi--main .dash-kpi__value {
  font-size: 1.9rem;
  color: var(--color-cream);
}

.dash-split {
  display: block;
  height: 0.3rem;
  margin-top: 0.15rem;
  border-radius: 999px;
  background: #b9c7d8;
  overflow: hidden;
}

.dash-split__cash {
  display: block;
  height: 100%;
  background: #c9a227;
}

.dash-tables {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 0.9rem;
  align-items: start;
}

@container (max-width: 1100px) {
  .dash-tables {
    grid-template-columns: minmax(0, 1fr);
  }
}

@container (max-width: 640px) {
  .dash-kpis {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.dash-panel__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  min-height: 1.9rem;
  margin: 0 0 0.35rem 0.2rem;
}

.dash-panel__title {
  margin: 0;
  font-family: var(--font-display);
  font-size: 0.78rem;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--color-brown);
}

.dash-panel :deep(.data-table-wrap) {
  border-width: 1px;
}

.dash-panel :deep(.data-table) {
  font-size: 0.88rem;
}

.dash-panel :deep(.data-table th),
.dash-panel :deep(.data-table td) {
  padding: 0.5rem 0.7rem;
  border-right: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dash-panel :deep(.data-table th) {
  font-size: 0.75rem;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--color-brown);
}

.dash-panel :deep(.data-table th.col-name) {
  width: auto;
}

.dash-panel :deep(.data-table .col-narrow) {
  width: 4rem;
}

.dash-panel :deep(.data-table th.col-number:not(.col-narrow)) {
  width: 6rem;
}

.dash-panel :deep(.data-table th.col-actions),
.dash-panel :deep(.data-table td.col-actions) {
  width: 5.25rem;
  min-width: 0;
  text-align: right;
}

.dashboard-reset-overlay {
  position: fixed;
  inset: 0;
  background: rgba(61, 43, 31, 0.4);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
  padding: 1rem;
}

.dashboard-reset-modal {
  background: var(--color-cream);
  border: 2px solid var(--color-brown-light);
  border-radius: 12px;
  padding: 1.5rem 2rem;
  max-width: 420px;
  width: 100%;
  box-shadow: 0 8px 32px rgba(61, 43, 31, 0.2);
}

.dashboard-reset-modal__title {
  font-family: var(--font-display);
  font-size: 1.25rem;
  font-weight: 700;
  color: var(--color-brown-dark);
  margin: 0 0 1rem 0;
}

.dashboard-reset-modal__message {
  font-family: var(--font-body);
  font-size: 0.95rem;
  color: var(--color-brown-dark);
  margin: 0 0 0.75rem 0;
  line-height: 1.45;
}

.dashboard-reset-modal__hint {
  font-family: var(--font-body);
  font-size: 0.9rem;
  color: var(--color-brown);
  font-weight: 600;
  margin: 0 0 0.5rem 0;
}

.dashboard-reset-modal__input {
  width: 100%;
  padding: 0.6rem 0.75rem;
  border: 2px solid var(--color-brown-light);
  border-radius: 8px;
  background: white;
  font-family: var(--font-body);
  font-size: 1rem;
  color: var(--color-brown-dark);
  margin-bottom: 0.75rem;
  box-sizing: border-box;
}

.dashboard-reset-modal__input:focus {
  outline: none;
  border-color: var(--color-brown);
}

.dashboard-reset-modal__input::placeholder {
  color: var(--color-brown-light);
}

.dashboard-reset-modal__error {
  font-family: var(--font-body);
  font-size: 0.9rem;
  color: #b91c1c;
  margin: -0.25rem 0 0.75rem 0;
}

.dashboard-reset-modal__actions {
  display: flex;
  gap: 0.75rem;
  justify-content: flex-end;
  margin-top: 0.5rem;
}

.dashboard-reset-modal__btn {
  padding: 0.5rem 1.25rem;
  border-radius: 8px;
  font-family: var(--font-display);
  font-size: 0.9rem;
  font-weight: 600;
  cursor: pointer;
  transition:
    background 0.2s ease,
    border-color 0.2s ease;
}

.dashboard-reset-modal__btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.dashboard-reset-modal__btn--cancel {
  background: white;
  border: 2px solid var(--color-brown-light);
  color: var(--color-brown-dark);
}

.dashboard-reset-modal__btn--cancel:hover:not(:disabled) {
  background: var(--color-cream);
  border-color: var(--color-brown);
}

.dashboard-reset-modal__btn--confirm {
  background: var(--color-brown-dark);
  border: 2px solid var(--color-brown-dark);
  color: var(--color-cream);
}

.dashboard-reset-modal__btn--confirm:hover:not(:disabled) {
  background: var(--color-brown);
  border-color: var(--color-brown);
}

.dashboard-price-input {
  width: 5.5rem;
  padding: 0.35rem 0.5rem;
  border: 1px solid var(--color-brown-light);
  border-radius: 6px;
  background: var(--color-cream);
  font-family: var(--font-body);
  font-size: 0.9rem;
  color: var(--color-brown-dark);
  text-align: right;
}

.dashboard-price-input:focus {
  outline: none;
  border-color: var(--color-brown);
  box-shadow: 0 0 0 2px rgba(92, 64, 51, 0.15);
}

.dashboard-row-actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.3rem;
  align-items: center;
}

.dashboard-edit-btn {
  padding: 0.2rem 0.6rem;
  border: 1px solid var(--color-brown-light);
  border-radius: 6px;
  background: var(--color-cream);
  font-family: var(--font-body);
  font-size: 0.85rem;
  font-weight: 600;
  color: var(--color-brown-dark);
  cursor: pointer;
  transition:
    background 0.2s ease,
    border-color 0.2s ease;
}

.dashboard-edit-btn:hover {
  background: var(--color-cream-dark);
  border-color: var(--color-brown);
}

.add-item-modal__subtitle {
  font-size: 0.95rem;
  color: var(--color-brown);
  margin: -0.5rem 0 1rem 0;
}

.add-item-modal__help {
  font-size: 0.9rem;
  color: var(--color-brown);
  margin: 0 0 1rem 0;
  line-height: 1.4;
}

.add-item-modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(61, 43, 31, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 100;
  padding: 2rem;
}

.add-item-modal {
  background: var(--color-cream);
  border: 2px solid var(--color-brown-dark);
  border-radius: 12px;
  padding: 1.5rem;
  max-width: 400px;
  width: 100%;
  box-shadow: 0 8px 32px rgba(61, 43, 31, 0.2);
}

.add-item-modal__title {
  font-family: var(--font-display);
  font-size: 1.25rem;
  font-weight: 700;
  color: var(--color-brown-dark);
  margin: 0 0 1.25rem 0;
}

.add-item-modal__form {
  display: flex;
  flex-direction: column;
  gap: 1rem;
  margin-bottom: 1.25rem;
}

.add-item-modal__label {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}

.add-item-modal__label-text {
  font-family: var(--font-body);
  font-size: 0.9rem;
  font-weight: 600;
  color: var(--color-brown);
}

.add-item-modal__input {
  padding: 0.5rem 0.75rem;
  border: 1px solid var(--color-brown-light);
  border-radius: 8px;
  background: var(--color-cream);
  font-family: var(--font-body);
  font-size: 1rem;
  color: var(--color-brown-dark);
}

.add-item-modal__input:focus {
  outline: none;
  border-color: var(--color-brown);
  box-shadow: 0 0 0 2px rgba(92, 64, 51, 0.15);
}

.add-item-modal__input::placeholder {
  color: var(--color-brown-light);
}

.add-item-modal__actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.75rem;
}

.add-item-modal__btn {
  padding: 0.5rem 1rem;
  border-radius: 8px;
  font-family: var(--font-display);
  font-size: 0.9rem;
  font-weight: 600;
  cursor: pointer;
  transition:
    background 0.2s ease,
    border-color 0.2s ease;
}

.add-item-modal__btn--secondary {
  border: 2px solid var(--color-brown-light);
  background: var(--color-cream);
  color: var(--color-brown-dark);
}

.add-item-modal__btn--secondary:hover {
  background: var(--color-cream-dark);
  border-color: var(--color-brown);
}

.add-item-modal__btn--primary {
  border: 2px solid var(--color-brown-dark);
  background: var(--color-brown-dark);
  color: var(--color-cream);
}

.add-item-modal__btn--primary:hover {
  background: var(--color-brown);
  border-color: var(--color-brown);
}

.dashboard-pieces-input {
  width: 4rem;
  padding: 0.35rem 0.5rem;
  border: 1px solid var(--color-brown-light);
  border-radius: 6px;
  background: var(--color-cream);
  font-family: var(--font-body);
  font-size: 0.9rem;
  color: var(--color-brown-dark);
  text-align: right;
}

.dashboard-pieces-input:focus {
  outline: none;
  border-color: var(--color-brown);
  box-shadow: 0 0 0 2px rgba(92, 64, 51, 0.15);
}

.dashboard-remove-item-btn {
  padding: 0.2rem 0.45rem;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  font-family: var(--font-body);
  font-size: 0.8rem;
  color: #9a3b32;
  cursor: pointer;
}

.dashboard-remove-item-btn:hover {
  background: rgba(154, 59, 50, 0.08);
  border-color: rgba(154, 59, 50, 0.3);
}

.col-actions {
  width: 1%;
  white-space: nowrap;
}
</style>
