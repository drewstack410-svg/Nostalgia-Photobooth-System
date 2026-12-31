<script setup lang="ts">
import { computed, nextTick, ref } from "vue";
import { storeToRefs } from "pinia";
import { confirmDelete } from "@/composables/useConfirmDialog";
import { usePaymentStore } from "@/stores/payment";
import {
  MAX_VOUCHER_BATCH,
  makeVoucherCode,
  normalizeVoucherCode,
  useVoucherStore,
  voucherLabel,
  voucherStatus,
  type DiscountMode,
  type Voucher,
  type VoucherKind,
  type VoucherStatus,
} from "@/stores/vouchers";

const voucherStore = useVoucherStore();
const paymentStore = usePaymentStore();
const { vouchers } = storeToRefs(voucherStore);

const STATUS_LABELS: Record<VoucherStatus, string> = {
  active: "Active",
  off: "Off",
  expired: "Expired",
  used: "Used up",
};

type Filter = "all" | VoucherStatus;
const FILTERS: Filter[] = ["all", "active", "off", "expired", "used"];

const filter = ref<Filter>("all");
const search = ref("");

const counts = computed(() => {
  const out: Record<Filter, number> = { all: 0, active: 0, off: 0, expired: 0, used: 0 };
  for (const v of vouchers.value) {
    out.all += 1;
    out[voucherStatus(v)] += 1;
  }
  return out;
});

/** Hide empty status tabs so the bar stays short; keep the selected one. */
const shownFilters = computed(() =>
  FILTERS.filter((f) => f === "all" || f === filter.value || counts.value[f] > 0),
);

const visible = computed(() => {
  const q = normalizeVoucherCode(search.value);
  const noteQ = search.value.trim().toLowerCase();
  return vouchers.value.filter((v) => {
    if (filter.value !== "all" && voucherStatus(v) !== filter.value) return false;
    if (!noteQ) return true;
    return v.code.includes(q) || v.note.toLowerCase().includes(noteQ);
  });
});

const formOpen = ref(false);
const editingId = ref<string | null>(null);
const code = ref("");
const kind = ref<VoucherKind>("discount");
const discountMode = ref<DiscountMode>("percent");
const discountValue = ref(10);
const note = ref("");
const active = ref(true);
const maxUses = ref(0);
const expiresOn = ref("");
const formError = ref("");
const codeInput = ref<HTMLInputElement | null>(null);
/** How many codes to mint. 1 keeps the single typed-code form. */
const batchCount = ref(1);
/** Codes from the batch just created, shown so they can be copied. */
const createdCodes = ref<string[]>([]);
const copiedBatch = ref(false);

const heading = computed(() => {
  if (createdCodes.value.length) return "Codes ready";
  return editingId.value ? "Edit voucher" : "New voucher";
});

const submitLabel = computed(() => {
  if (editingId.value) return "Save changes";
  if (batchCount.value > 1) return `Create ${batchCount.value} vouchers`;
  return "Create voucher";
});

const draftLabel = computed(() =>
  kind.value === "complimentary"
    ? "a free session"
    : discountMode.value === "percent"
      ? `${Number(discountValue.value) || 0}% off`
      : `${paymentStore.currency}${Number(discountValue.value) || 0} off`,
);

function formatDay(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: y === new Date().getFullYear() ? undefined : "numeric",
  });
}

function usageText(v: Voucher): string {
  if (v.maxUses > 0) return `${v.usedCount} / ${v.maxUses} used`;
  return `${v.usedCount > 0 ? `${v.usedCount} used` : "Unused"} · no limit`;
}

function usagePct(v: Voucher): number {
  return v.maxUses > 0 ? Math.min(100, (v.usedCount / v.maxUses) * 100) : 0;
}

const selectedIds = ref<string[]>([]);
const copiedId = ref<string | null>(null);
let copiedTimer: ReturnType<typeof setTimeout> | undefined;

async function copyCode(v: Voucher) {
  try {
    await navigator.clipboard.writeText(v.code);
  } catch {
    return;
  }
  copiedId.value = v.id;
  clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => (copiedId.value = null), 1200);
}

function focusCode() {
  void nextTick(() => codeInput.value?.focus());
}

function openNew() {
  resetForm();
  formOpen.value = true;
  focusCode();
}

function fillForm(voucher: Voucher) {
  editingId.value = voucher.id;
  code.value = voucher.code;
  kind.value = voucher.kind;
  discountMode.value = voucher.discountMode;
  discountValue.value = voucher.discountValue || 10;
  note.value = voucher.note;
  active.value = voucher.active;
  maxUses.value = voucher.maxUses;
  expiresOn.value = voucher.expiresOn;
  formError.value = "";
  formOpen.value = true;
  focusCode();
}

function resetForm() {
  editingId.value = null;
  code.value = "";
  kind.value = "discount";
  discountMode.value = "percent";
  discountValue.value = 10;
  note.value = "";
  active.value = true;
  maxUses.value = 0;
  expiresOn.value = "";
  formError.value = "";
  batchCount.value = 1;
  createdCodes.value = [];
  copiedBatch.value = false;
}

function setBatchCount(next: number) {
  batchCount.value = Math.min(MAX_VOUCHER_BATCH, Math.max(1, Math.floor(next)));
}

function closeForm() {
  resetForm();
  formOpen.value = false;
}

/** True when this gesture started on the dialog, not the dark backdrop. */
let pressedInsideForm = false;

function notePointerDown(event: PointerEvent) {
  const target = event.target;
  const form = (event.currentTarget as HTMLElement).querySelector(".vch-form");
  pressedInsideForm = target instanceof Node && !!form?.contains(target);
}

function onBackdropClick() {
  if (pressedInsideForm) return;
  closeForm();
}

/**
 * A tap on a button would otherwise blur the code field, close the
 * keyboard, and slide the dialog out from under the finger before the
 * click lands — so "Free session" never took.
 */
function keepButtonClick(event: MouseEvent) {
  const target = event.target;
  if (!(target instanceof Element) || !target.closest("button")) return;
  event.preventDefault();
}

function suggestCode() {
  const taken = new Set(vouchers.value.map((row) => row.code));
  let next = makeVoucherCode();
  for (let i = 0; i < 20 && taken.has(next); i += 1) next = makeVoucherCode();
  code.value = next;
}

function offerDraft() {
  return {
    kind: kind.value,
    discountMode: discountMode.value,
    discountValue: Number(discountValue.value) || 0,
    note: note.value,
    active: active.value,
    maxUses: Number(maxUses.value) || 0,
    expiresOn: expiresOn.value,
  };
}

function save() {
  formError.value = "";
  if (!editingId.value && batchCount.value > 1) {
    const result = voucherStore.saveVoucherBatch(offerDraft(), batchCount.value);
    if (!result.ok) {
      formError.value = result.message;
      return;
    }
    createdCodes.value = result.codes;
    copiedBatch.value = false;
    return;
  }
  const result = voucherStore.saveVoucher(
    { ...offerDraft(), code: code.value },
    editingId.value || undefined,
  );
  if (!result.ok) {
    formError.value = result.message;
    return;
  }
  closeForm();
}

async function printCodes(codes: string[]) {
  if (!codes.length) return;
  const win = window.open("", "_blank", "width=480,height=640");
  if (!win) return;
  const rows = codes
    .map(
      (c) =>
        `<div style="padding:12px 16px;border:1px dashed #3d2b1f;margin-bottom:10px;border-radius:8px;font-family:monospace;font-size:20px;font-weight:700;text-align:center;letter-spacing:2px;">${c}</div>`,
    )
    .join("");
  win.document.write(
    `<!doctype html><html><head><title>Vouchers</title></head><body style="font-family:Georgia,serif;padding:24px;color:#3d2b1f;"><h2 style="margin-top:0;text-align:center;">Voucher Codes</h2>${rows}</body></html>`,
  );
  win.document.close();
  win.focus();
  win.print();
}

function printSelected() {
  const codes = visible.value
    .filter((v) => selectedSet.value.has(v.id))
    .map((v) => v.code);
  printCodes(codes);
}

async function copyCreated() {
  try {
    await navigator.clipboard.writeText(createdCodes.value.join("\n"));
  } catch {
    formError.value = "Couldn't copy. Select the codes and copy them yourself.";
    return;
  }
  copiedBatch.value = true;
  formError.value = "";
}

const selectedSet = computed(() => new Set(selectedIds.value));

const selectedCount = computed(
  () => vouchers.value.filter((v) => selectedSet.value.has(v.id)).length,
);

const allVisibleSelected = computed(
  () =>
    visible.value.length > 0 &&
    visible.value.every((v) => selectedSet.value.has(v.id)),
);

const someVisibleSelected = computed(() =>
  visible.value.some((v) => selectedSet.value.has(v.id)),
);

function toggleSelected(id: string) {
  const next = new Set(selectedIds.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  selectedIds.value = [...next];
}

/** Select or clear only the vouchers in the current filter. */
function toggleSelectVisible() {
  const shown = new Set(visible.value.map((v) => v.id));
  if (allVisibleSelected.value) {
    selectedIds.value = selectedIds.value.filter((id) => !shown.has(id));
    return;
  }
  const next = new Set(selectedIds.value);
  for (const id of shown) next.add(id);
  selectedIds.value = [...next];
}

function markSelectAll(el: unknown) {
  if (el instanceof HTMLInputElement) {
    el.indeterminate = someVisibleSelected.value && !allVisibleSelected.value;
  }
}

async function remove(voucher: Voucher) {
  const ok = await confirmDelete({
    title: "Delete voucher?",
    message: `${voucher.code} will stop working. Sessions that already used it stay as they are.`,
    confirmLabel: "Delete",
  });
  if (!ok) return;
  voucherStore.removeVoucher(voucher.id);
  selectedIds.value = selectedIds.value.filter((id) => id !== voucher.id);
  if (editingId.value === voucher.id) closeForm();
}

async function removeSelected() {
  const ids = vouchers.value
    .filter((v) => selectedSet.value.has(v.id))
    .map((v) => v.id);
  if (!ids.length) return;
  const ok = await confirmDelete({
    title: ids.length === 1 ? "Delete voucher?" : `Delete ${ids.length} vouchers?`,
    message:
      ids.length === 1
        ? "This code will stop working. Sessions that already used it stay as they are."
        : `${ids.length} codes will stop working. Sessions that already used them stay as they are.`,
    confirmLabel: "Delete",
  });
  if (!ok) return;
  voucherStore.removeVouchers(ids);
  selectedIds.value = [];
  if (editingId.value && ids.includes(editingId.value)) closeForm();
}
</script>

<template>
  <div class="vch">
    <div class="vch-toolbar">
      <div class="vch-seg" role="group" aria-label="Filter vouchers">
        <button
          v-for="f in shownFilters"
          :key="f"
          type="button"
          :class="{ 'is-on': filter === f }"
          @click="filter = f"
        >
          {{ f === "all" ? "All" : STATUS_LABELS[f] }}
          <span class="vch-seg__n">{{ counts[f] }}</span>
        </button>
      </div>
      <input
        v-if="vouchers.length > 3"
        v-model="search"
        type="search"
        class="vch-search"
        placeholder="Search code or note"
        aria-label="Search vouchers"
      />
      <button type="button" class="vch-btn vch-btn--primary vch-toolbar__new" @click="openNew">
        + New voucher
      </button>
    </div>

    <section class="vch-list-wrap" aria-label="Vouchers">
      <div v-if="!vouchers.length" class="vch-empty">
        <p class="vch-empty__title">No vouchers yet</p>
        <p class="vch-empty__text">
          Guests type a code on the payment screen. A discount lowers the
          price; a free session skips payment.
        </p>
        <button type="button" class="vch-btn vch-btn--primary" @click="openNew">
          Create the first voucher
        </button>
      </div>
      <p v-else-if="!visible.length" class="vch-empty__text vch-empty--inline">
        No vouchers match this filter.
      </p>
      <template v-else>
      <div class="vch-bulk">
        <label class="vch-check">
          <input
            type="checkbox"
            :checked="allVisibleSelected"
            :ref="markSelectAll"
            aria-label="Select shown vouchers"
            @change="toggleSelectVisible"
          />
          <span>{{ selectedCount ? `${selectedCount} selected` : "Select shown" }}</span>
        </label>
        <button
          v-if="selectedCount"
          type="button"
          class="vch-btn"
          @click="printSelected"
        >
          Print {{ selectedCount }}
        </button>
        <button
          v-if="selectedCount"
          type="button"
          class="vch-btn vch-btn--danger"
          @click="removeSelected"
        >
          Delete {{ selectedCount }}
        </button>
      </div>
      <ul class="vch-list">
        <li
          v-for="v in visible"
          :key="v.id"
          class="vch-row"
          :class="[
            `vch-row--${voucherStatus(v)}`,
            {
              'vch-row--editing': editingId === v.id,
              'vch-row--selected': selectedSet.has(v.id),
            },
          ]"
        >
          <label class="vch-check vch-check--row">
            <input
              type="checkbox"
              :checked="selectedSet.has(v.id)"
              :aria-label="`Select ${v.code}`"
              @change="toggleSelected(v.id)"
            />
          </label>
          <button
            type="button"
            class="vch-code"
            :title="copiedId === v.id ? 'Copied' : 'Copy code'"
            @click="copyCode(v)"
          >
            {{ copiedId === v.id ? "Copied" : v.code }}
          </button>
          <span class="vch-row__main">
            <span class="vch-row__label">
              {{ voucherLabel(v, paymentStore.currency) }}
            </span>
            <span v-if="v.note" class="vch-row__note">{{ v.note }}</span>
          </span>
          <span class="vch-row__usage">
            <span class="vch-row__sub">{{ usageText(v) }}</span>
            <span v-if="v.maxUses > 0" class="vch-bar">
              <span class="vch-bar__fill" :style="{ width: `${usagePct(v)}%` }" />
            </span>
          </span>
          <span class="vch-row__sub vch-row__expiry">
            {{ v.expiresOn ? `Until ${formatDay(v.expiresOn)}` : "No expiry" }}
          </span>
          <span class="vch-pill" :class="`vch-pill--${voucherStatus(v)}`">
            {{ STATUS_LABELS[voucherStatus(v)] }}
          </span>
          <span class="vch-row__actions">
            <button
              type="button"
              class="vch-switch"
              :class="{ 'is-on': v.active }"
              role="switch"
              :aria-checked="v.active"
              :title="v.active ? 'Turn off' : 'Turn on'"
              @click="voucherStore.setActive(v.id, !v.active)"
            >
              <span class="vch-switch__knob" />
            </button>
            <button
              type="button"
              class="vch-icon"
              title="Print"
              aria-label="Print voucher"
              @click="printCodes([v.code])"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                <path d="M6 9V4h12v5M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" stroke-linejoin="round" />
                <rect x="6" y="14" width="12" height="6" rx="1" />
              </svg>
            </button>
            <button
              type="button"
              class="vch-icon"
              title="Edit"
              aria-label="Edit voucher"
              @click="fillForm(v)"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                <path d="M4 20h4L19 9l-4-4L4 16v4z" stroke-linejoin="round" />
              </svg>
            </button>
            <button
              type="button"
              class="vch-icon vch-icon--danger"
              title="Delete"
              aria-label="Delete voucher"
              @click="remove(v)"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                <path d="M4 7h16M9 7V5h6v2M8 7l1 13h6l1-13" />
              </svg>
            </button>
          </span>
        </li>
      </ul>
      </template>
    </section>

    <Teleport to="body">
      <div
        v-if="formOpen"
        class="vch-modal"
        @pointerdown="notePointerDown"
        @click.self="onBackdropClick"
        @keydown.esc.prevent="closeForm"
      >
        <form
          class="vch-form"
          role="dialog"
          aria-modal="true"
          aria-labelledby="vch-form-title"
          @mousedown="keepButtonClick"
          @submit.prevent="save"
        >
          <div class="vch-form__head">
            <h2 id="vch-form-title" class="vch-form__title">{{ heading }}</h2>
            <button type="button" class="vch-icon" aria-label="Close" @click="closeForm">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true">
                <path d="M6 6l12 12M18 6L6 18" stroke-linecap="round" />
              </svg>
            </button>
          </div>

          <template v-if="createdCodes.length">
            <p class="vch-preview">
              {{ createdCodes.length }} codes. Each guest sees
              <strong>{{ draftLabel }}</strong>.
            </p>
            <ul class="vch-codes" aria-label="Generated codes">
              <li v-for="c in createdCodes" :key="c">{{ c }}</li>
            </ul>
            <p v-if="formError" class="vch-error">{{ formError }}</p>
            <div class="vch-form__foot">
              <button type="button" class="vch-btn" @click="copyCreated">
                {{ copiedBatch ? "Copied" : "Copy all" }}
              </button>
              <button type="button" class="vch-btn" @click="printCodes(createdCodes)">
                Print
              </button>
              <button type="button" class="vch-btn vch-btn--primary" @click="closeForm">
                Done
              </button>
            </div>
          </template>
          <template v-else>
          <label v-if="batchCount === 1" class="vch-field">
            <span>Code</span>
            <span class="vch-inline">
              <input
                ref="codeInput"
                :value="code"
                class="vch-input vch-input--code"
                type="text"
                autocomplete="off"
                spellcheck="false"
                placeholder="SAVE20"
                @input="code = normalizeVoucherCode(($event.target as HTMLInputElement).value)"
              />
              <button type="button" class="vch-btn" @click="suggestCode">Generate</button>
            </span>
          </label>

          <div v-if="!editingId" class="vch-field vch-field--row">
            <span>How many <em>each code is its own voucher</em></span>
            <span class="vch-stepper" role="group" aria-label="How many codes">
              <button
                type="button"
                aria-label="Fewer codes"
                :disabled="batchCount <= 1"
                @click="setBatchCount(batchCount - 1)"
              >−</button>
              <output>{{ batchCount }}</output>
              <button
                type="button"
                aria-label="More codes"
                :disabled="batchCount >= MAX_VOUCHER_BATCH"
                @click="setBatchCount(batchCount + 1)"
              >+</button>
            </span>
          </div>

          <div class="vch-field">
            <span>Gives</span>
            <span class="vch-inline">
              <span class="vch-seg vch-seg--form" role="group" aria-label="Voucher type">
                <button
                  type="button"
                  :class="{ 'is-on': kind === 'discount' }"
                  @click="kind = 'discount'"
                >Discount</button>
                <button
                  type="button"
                  :class="{ 'is-on': kind === 'complimentary' }"
                  @click="kind = 'complimentary'"
                >Free session</button>
              </span>
            </span>
          </div>

          <div v-if="kind === 'discount'" class="vch-field">
            <span>{{ discountMode === "percent" ? "Percent off" : "Amount off" }}</span>
            <span class="vch-inline">
              <input
                v-model.number="discountValue"
                class="vch-input vch-input--num"
                type="number"
                min="1"
                :max="discountMode === 'percent' ? 100 : undefined"
                step="1"
              />
              <span class="vch-seg vch-seg--form" role="group" aria-label="Discount unit">
                <button
                  type="button"
                  :class="{ 'is-on': discountMode === 'percent' }"
                  @click="discountMode = 'percent'"
                >%</button>
                <button
                  type="button"
                  :class="{ 'is-on': discountMode === 'amount' }"
                  @click="discountMode = 'amount'"
                >{{ paymentStore.currency || "Amount" }}</button>
              </span>
            </span>
          </div>

          <div class="vch-pair">
            <label class="vch-field">
              <span>Max uses <em>0 = no limit</em></span>
              <input
                v-model.number="maxUses"
                class="vch-input"
                type="number"
                min="0"
                step="1"
              />
            </label>
            <label class="vch-field">
              <span>Expires <em>blank = never</em></span>
              <input v-model="expiresOn" class="vch-input" type="date" />
            </label>
          </div>

          <label class="vch-field">
            <span>Note</span>
            <input
              v-model="note"
              class="vch-input"
              type="text"
              placeholder="Optional, for your own reference"
            />
          </label>

          <div class="vch-field vch-field--row">
            <span>Active</span>
            <button
              type="button"
              class="vch-switch"
              :class="{ 'is-on': active }"
              role="switch"
              :aria-checked="active"
              @click="active = !active"
            >
              <span class="vch-switch__knob" />
            </button>
          </div>

          <p class="vch-preview">
            <template v-if="batchCount > 1">
              {{ batchCount }} codes. Each guest sees <strong>{{ draftLabel }}</strong>.
            </template>
            <template v-else>
              Guest sees <strong>{{ draftLabel }}</strong> when they redeem
              <strong>{{ code || "the code" }}</strong>.
            </template>
          </p>

          <p v-if="formError" class="vch-error">{{ formError }}</p>

          <div class="vch-form__foot">
            <button type="button" class="vch-btn" @click="closeForm">Cancel</button>
            <button type="submit" class="vch-btn vch-btn--primary">
              {{ submitLabel }}
            </button>
          </div>
          </template>
        </form>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.vch {
  container-type: inline-size;
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 1rem 1.25rem 1.25rem;
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}

/* Toolbar */
.vch-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.6rem;
}

.vch-toolbar__new {
  margin-left: auto;
}

.vch-seg {
  display: inline-flex;
  flex-wrap: wrap;
  padding: 3px;
  gap: 2px;
  border: 1px solid var(--color-brown-light);
  border-radius: 10px;
  background: var(--color-cream);
}

.vch-seg button {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  padding: 0.38rem 0.7rem;
  border: 0;
  border-radius: 7px;
  background: transparent;
  font-family: var(--font-display);
  font-size: 0.85rem;
  font-weight: 600;
  color: var(--color-brown-dark);
  cursor: pointer;
}

.vch-seg button:hover {
  background: rgba(139, 109, 80, 0.12);
}

.vch-seg button.is-on {
  background: var(--color-brown-dark);
  color: var(--color-cream);
}

.vch-seg__n {
  font-family: var(--font-body);
  font-size: 0.75rem;
  opacity: 0.75;
}

.vch-search {
  flex: 1 1 9rem;
  max-width: 16rem;
  min-width: 8rem;
  padding: 0.45rem 0.7rem;
  border: 1px solid var(--color-brown-light);
  border-radius: 8px;
  background: #fff;
  font-family: var(--font-body);
  font-size: 0.88rem;
  color: var(--color-brown-dark);
}

/* Buttons */
.vch-btn {
  padding: 0.45rem 0.85rem;
  border: 1px solid var(--color-brown-light);
  border-radius: 8px;
  background: #fff;
  font-family: var(--font-display);
  font-size: 0.88rem;
  font-weight: 600;
  color: var(--color-brown-dark);
  cursor: pointer;
  white-space: nowrap;
}

.vch-btn:hover {
  border-color: var(--color-brown-dark);
}

.vch-btn--primary {
  border-color: var(--color-brown-dark);
  background: var(--color-brown-dark);
  color: var(--color-cream);
}

.vch-btn--danger {
  border-color: #8b2e2e;
  color: #8b2e2e;
}

.vch-btn--danger:hover {
  border-color: #8b2e2e;
  background: #8b2e2e;
  color: #fff;
}

.vch-bulk {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  margin-bottom: 0.45rem;
}

.vch-check {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  font-family: var(--font-display);
  font-size: 0.85rem;
  font-weight: 600;
  color: var(--color-brown-dark);
  cursor: pointer;
}

.vch-check input {
  width: 1.05rem;
  height: 1.05rem;
  margin: 0;
  accent-color: var(--color-brown-dark);
  cursor: pointer;
}

.vch-check--row {
  grid-area: check;
  align-self: center;
}

.vch-icon {
  width: 30px;
  height: 30px;
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--color-brown-dark);
  cursor: pointer;
}

.vch-icon svg {
  width: 16px;
  height: 16px;
}

.vch-icon:hover {
  border-color: var(--color-brown-light);
  background: #fff;
}

.vch-icon--danger:hover {
  color: #8b2e2e;
  border-color: #8b2e2e;
}

.vch-switch {
  position: relative;
  width: 38px;
  height: 22px;
  flex: 0 0 auto;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: rgba(139, 109, 80, 0.35);
  cursor: pointer;
  transition: background 0.15s;
}

.vch-switch__knob {
  position: absolute;
  top: 3px;
  left: 3px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
  transition: transform 0.15s;
}

.vch-switch.is-on {
  background: #4f7a3a;
}

.vch-switch.is-on .vch-switch__knob {
  transform: translateX(16px);
}

.vch-list-wrap {
  container: vchlist / inline-size;
  min-width: 0;
}

.vch-list {
  list-style: none;
  margin: 0;
  padding: 0;
  border: 1px solid var(--color-brown-light);
  border-radius: 12px;
  background: var(--color-cream);
  overflow: hidden;
}

.vch-row {
  display: grid;
  grid-template-columns: 1.4rem 7.5rem minmax(0, 1.4fr) minmax(0, 1fr) minmax(0, 1fr) 5.25rem auto;
  grid-template-areas: "check code main usage expiry status actions";
  align-items: center;
  gap: 0.75rem;
  padding: 0.55rem 0.75rem;
}

.vch-row + .vch-row {
  border-top: 1px solid rgba(139, 109, 80, 0.22);
}

.vch-row--editing,
.vch-row--selected {
  background: rgba(194, 130, 46, 0.14);
}

.vch-row--off,
.vch-row--expired,
.vch-row--used {
  color: rgba(59, 42, 20, 0.6);
}

.vch-code {
  grid-area: code;
  justify-self: start;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  padding: 0.25rem 0.5rem;
  border: 1px dashed var(--color-brown-light);
  border-radius: 6px;
  background: #fff;
  font-family: ui-monospace, "Cascadia Mono", Consolas, monospace;
  font-size: 0.88rem;
  font-weight: 700;
  letter-spacing: 0.06em;
  color: var(--color-brown-dark);
  cursor: copy;
  white-space: nowrap;
}

.vch-code:hover {
  border-style: solid;
  border-color: var(--color-brown-dark);
}

.vch-row__main {
  grid-area: main;
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.vch-row__label {
  font-family: var(--font-display);
  font-size: 0.95rem;
  font-weight: 600;
  color: var(--color-brown-dark);
}

.vch-row--off .vch-row__label,
.vch-row--expired .vch-row__label,
.vch-row--used .vch-row__label {
  color: inherit;
}

.vch-row__note,
.vch-row__sub {
  font-family: var(--font-body);
  font-size: 0.8rem;
  color: var(--color-brown);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.vch-row__usage {
  grid-area: usage;
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  min-width: 0;
}

.vch-row__expiry {
  grid-area: expiry;
}

.vch-bar {
  display: block;
  height: 5px;
  max-width: 8rem;
  border-radius: 999px;
  background: rgba(139, 109, 80, 0.2);
  overflow: hidden;
}

.vch-bar__fill {
  display: block;
  height: 100%;
  background: var(--color-brown-dark);
}

.vch-pill {
  grid-area: status;
  justify-self: start;
  padding: 0.12rem 0.5rem;
  border-radius: 999px;
  font-family: var(--font-body);
  font-size: 0.72rem;
  font-weight: 700;
  letter-spacing: 0.03em;
  text-transform: uppercase;
  white-space: nowrap;
}

.vch-pill--active {
  background: rgba(79, 122, 58, 0.16);
  color: #3d6129;
}

.vch-pill--off {
  background: rgba(139, 109, 80, 0.16);
  color: var(--color-brown);
}

.vch-pill--expired,
.vch-pill--used {
  background: rgba(139, 46, 46, 0.12);
  color: #8b2e2e;
}

.vch-row__actions {
  grid-area: actions;
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
}

.vch-row__actions .vch-switch {
  margin-right: 0.25rem;
}

/* Empty states */
.vch-empty {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.5rem;
  padding: 1.25rem;
  border: 1px dashed var(--color-brown-light);
  border-radius: 12px;
  background: var(--color-cream);
}

.vch-empty__title {
  margin: 0;
  font-family: var(--font-display);
  font-size: 1.05rem;
  font-weight: 600;
  color: var(--color-brown-dark);
}

.vch-empty__text {
  margin: 0;
  max-width: 36rem;
  font-family: var(--font-body);
  font-size: 0.88rem;
  color: var(--color-brown);
}

.vch-empty--inline {
  padding: 0.75rem 0;
}

/* Create / edit dialog */
.vch-modal {
  position: fixed;
  inset: 0;
  z-index: 3000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1.25rem;
  background: rgba(61, 43, 31, 0.6);
}

.vch-form {
  width: min(460px, 100%);
  max-height: calc(100vh - 2.5rem - var(--osk-inset, 0px));
  overflow: auto;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  padding: 1.1rem 1.25rem 1.25rem;
  border: 2px solid var(--color-brown-dark);
  border-radius: 14px;
  background: var(--color-cream);
  box-shadow: 0 14px 40px rgba(61, 43, 31, 0.35);
}

.vch-preview {
  margin: 0;
  padding: 0.55rem 0.7rem;
  border-radius: 8px;
  background: rgba(194, 130, 46, 0.14);
  font-family: var(--font-body);
  font-size: 0.85rem;
  color: var(--color-brown-dark);
}

.vch-form__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.vch-form__title {
  margin: 0;
  font-family: var(--font-display);
  font-size: 0.78rem;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--color-brown);
}

.vch-field {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  min-width: 0;
  font-family: var(--font-display);
  font-size: 0.85rem;
  font-weight: 600;
  color: var(--color-brown-dark);
}

.vch-field em {
  margin-left: 0.3rem;
  font-family: var(--font-body);
  font-style: normal;
  font-weight: 400;
  font-size: 0.75rem;
  color: var(--color-brown);
}

.vch-field--row {
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
}

.vch-field--row > span:first-child {
  min-width: 0;
}

.vch-inline {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-width: 0;
}

.vch-input {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  padding: 0.45rem 0.6rem;
  border: 1px solid var(--color-brown-light);
  border-radius: 8px;
  background: #fff;
  font-family: var(--font-body);
  font-size: 0.92rem;
  font-weight: 400;
  color: var(--color-brown-dark);
}

.vch-input:focus,
.vch-search:focus {
  outline: none;
  border-color: var(--color-brown-dark);
}

.vch-input--code {
  font-family: ui-monospace, "Cascadia Mono", Consolas, monospace;
  letter-spacing: 0.06em;
}

.vch-input--num {
  width: 6rem;
}

.vch-seg--form {
  flex-wrap: nowrap;
}

.vch-pair {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.6rem;
}

.vch-error {
  margin: 0;
  font-family: var(--font-body);
  font-size: 0.85rem;
  color: #8b2e2e;
}

.vch-form__foot {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
}

.vch-stepper {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  border: 1px solid var(--color-brown-light);
  border-radius: 8px;
  background: #fff;
  overflow: hidden;
}

.vch-stepper button {
  width: 2rem;
  height: 2rem;
  border: 0;
  background: transparent;
  font-size: 1.1rem;
  font-weight: 700;
  color: var(--color-brown-dark);
  cursor: pointer;
}

.vch-stepper button:hover:not(:disabled) {
  background: rgba(139, 109, 80, 0.12);
}

.vch-stepper button:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

.vch-stepper output {
  min-width: 1.6rem;
  text-align: center;
  font-family: var(--font-display);
  font-size: 0.95rem;
  font-weight: 700;
}

.vch-codes {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  margin: 0;
  padding: 0;
  list-style: none;
  max-height: 12rem;
  overflow: auto;
}

.vch-codes li {
  padding: 0.28rem 0.5rem;
  border: 1px solid var(--color-brown-light);
  border-radius: 7px;
  background: #fff;
  font-family: ui-monospace, "Cascadia Mono", Consolas, monospace;
  font-size: 0.85rem;
  letter-spacing: 0.06em;
  color: var(--color-brown-dark);
}

/* Not enough room beside the list: form goes on top. */
@container (max-width: 520px) {
  .vch-toolbar__new {
    margin-left: 0;
  }

  .vch-search {
    flex: 1 1 100%;
  }
}

@media (max-width: 420px) {
  .vch-pair {
    grid-template-columns: 1fr;
  }
}

/* Narrow list: two lines per voucher. */
@container vchlist (max-width: 640px) {
  .vch-row {
    grid-template-columns: 1.4rem 7.5rem minmax(0, 1fr) auto;
    grid-template-areas:
      "check code main status"
      "check usage expiry actions";
    row-gap: 0.4rem;
  }

  .vch-pill {
    justify-self: end;
  }
}
</style>
