<script setup lang="ts">
import { computed, ref } from "vue";
import { storeToRefs } from "pinia";
import { confirmDelete } from "@/composables/useConfirmDialog";
import { usePaymentStore } from "@/stores/payment";
import {
  normalizeVoucherCode,
  useVoucherStore,
  voucherLabel,
  type DiscountMode,
  type Voucher,
  type VoucherKind,
} from "@/stores/vouchers";

const voucherStore = useVoucherStore();
const paymentStore = usePaymentStore();
const { vouchers } = storeToRefs(voucherStore);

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

const heading = computed(() => (editingId.value ? "Edit voucher" : "New voucher"));

function usageLabel(voucher: Voucher): string {
  if (voucher.maxUses > 0) return `${voucher.usedCount} / ${voucher.maxUses} used`;
  return voucher.usedCount > 0 ? `${voucher.usedCount} used` : "Unlimited";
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
}

function suggestCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let next = "";
  for (let i = 0; i < 6; i += 1) {
    next += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  code.value = next;
}

function save() {
  const result = voucherStore.saveVoucher(
    {
      code: code.value,
      kind: kind.value,
      discountMode: discountMode.value,
      discountValue: Number(discountValue.value) || 0,
      note: note.value,
      active: active.value,
      maxUses: Number(maxUses.value) || 0,
      expiresOn: expiresOn.value,
    },
    editingId.value || undefined,
  );
  if (!result.ok) {
    formError.value = result.message;
    return;
  }
  resetForm();
}

async function remove(voucher: Voucher) {
  const ok = await confirmDelete({
    title: "Delete voucher?",
    message: `${voucher.code} will stop working. Sessions that already used it stay as they are.`,
    confirmLabel: "Delete",
  });
  if (!ok) return;
  voucherStore.removeVoucher(voucher.id);
  if (editingId.value === voucher.id) resetForm();
}
</script>

<template>
  <div class="vouchers">
    <p class="vouchers-lead">
      Codes guests can enter on the payment screen. A discount lowers the
      price. A complimentary makes the session free.
    </p>

    <div class="vouchers-layout">
      <form class="voucher-form" @submit.prevent="save">
        <h2 class="voucher-form-title">{{ heading }}</h2>

        <label class="field">
          <span>Code</span>
          <div class="code-row">
            <input
              :value="code"
              class="field-input"
              type="text"
              autocomplete="off"
              spellcheck="false"
              placeholder="e.g. SAVE20"
              @input="code = normalizeVoucherCode(($event.target as HTMLInputElement).value)"
            />
            <button type="button" class="btn btn-quiet" @click="suggestCode">
              Generate
            </button>
          </div>
        </label>

        <fieldset class="choice">
          <legend>Type</legend>
          <label>
            <input v-model="kind" type="radio" value="discount" />
            Discount
          </label>
          <label>
            <input v-model="kind" type="radio" value="complimentary" />
            Complimentary
          </label>
        </fieldset>

        <div v-if="kind === 'discount'" class="discount-fields">
          <fieldset class="choice">
            <legend>Discount</legend>
            <label>
              <input v-model="discountMode" type="radio" value="percent" />
              Percent
            </label>
            <label>
              <input v-model="discountMode" type="radio" value="amount" />
              Amount
            </label>
          </fieldset>
          <label class="field">
            <span>{{ discountMode === "percent" ? "Percent off" : "Amount off" }}</span>
            <input
              v-model.number="discountValue"
              class="field-input"
              type="number"
              min="1"
              :max="discountMode === 'percent' ? 100 : undefined"
              step="1"
            />
          </label>
        </div>

        <label class="field">
          <span>Note</span>
          <input
            v-model="note"
            class="field-input"
            type="text"
            placeholder="Optional, for your own reference"
          />
        </label>

        <div class="field-pair">
          <label class="field">
            <span>Max uses</span>
            <input
              v-model.number="maxUses"
              class="field-input"
              type="number"
              min="0"
              step="1"
            />
            <span class="field-hint">0 means unlimited</span>
          </label>
          <label class="field">
            <span>Expires</span>
            <input v-model="expiresOn" class="field-input" type="date" />
            <span class="field-hint">Leave blank to keep it open</span>
          </label>
        </div>

        <label class="check">
          <input v-model="active" type="checkbox" />
          Active
        </label>

        <p v-if="formError" class="form-error">{{ formError }}</p>

        <div class="form-actions">
          <button type="submit" class="btn btn-primary">
            {{ editingId ? "Save changes" : "Add voucher" }}
          </button>
          <button
            v-if="editingId"
            type="button"
            class="btn btn-quiet"
            @click="resetForm"
          >
            Cancel
          </button>
        </div>
      </form>

      <section class="voucher-list">
        <h2 class="voucher-form-title">Vouchers</h2>
        <p v-if="vouchers.length === 0" class="empty">No vouchers yet.</p>
        <ul v-else>
          <li v-for="voucher in vouchers" :key="voucher.id" class="voucher-row">
            <div class="voucher-row-main">
              <strong>{{ voucher.code }}</strong>
              <span class="voucher-kind">
                {{ voucherLabel(voucher, paymentStore.currency) }}
              </span>
              <span v-if="voucher.note" class="voucher-note">{{ voucher.note }}</span>
              <span class="voucher-meta">
                {{ usageLabel(voucher) }}
                <template v-if="voucher.expiresOn"> · until {{ voucher.expiresOn }}</template>
                <template v-if="!voucher.active"> · off</template>
              </span>
            </div>
            <div class="voucher-row-actions">
              <button type="button" class="btn btn-quiet" @click="fillForm(voucher)">
                Edit
              </button>
              <button
                type="button"
                class="btn btn-quiet"
                @click="voucherStore.setActive(voucher.id, !voucher.active)"
              >
                {{ voucher.active ? "Turn off" : "Turn on" }}
              </button>
              <button
                type="button"
                class="icon-delete"
                aria-label="Delete voucher"
                @click="remove(voucher)"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                  <path d="M4 7h16M9 7V5h6v2M8 7l1 13h6l1-13" />
                </svg>
              </button>
            </div>
          </li>
        </ul>
      </section>
    </div>
  </div>
</template>

<style scoped>
.vouchers {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 1.25rem;
}

.vouchers-lead {
  margin: 0 0 1rem;
  font-family: var(--font-body);
  color: var(--color-brown);
}

.vouchers-layout {
  display: grid;
  grid-template-columns: minmax(280px, 380px) minmax(0, 1fr);
  gap: 1.25rem;
  align-items: start;
}

.voucher-form,
.voucher-list {
  background: rgba(255, 255, 255, 0.45);
  border: 2px solid var(--color-brown-light);
  border-radius: 12px;
  padding: 1rem;
}

.voucher-form-title {
  margin: 0 0 0.85rem;
  font-family: var(--font-display);
  font-size: 1.2rem;
  color: var(--color-brown-dark);
}

.field,
.choice,
.check {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  margin: 0 0 0.85rem;
  font-family: var(--font-body);
  color: var(--color-brown-dark);
}

.choice {
  border: 0;
  padding: 0;
}

.choice label,
.check {
  flex-direction: row;
  align-items: center;
  gap: 0.4rem;
}

.field-pair {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.75rem;
}

.code-row {
  display: flex;
  gap: 0.5rem;
}

.field-input {
  width: 100%;
  box-sizing: border-box;
  padding: 0.55rem 0.7rem;
  border: 2px solid var(--color-brown-light);
  border-radius: 8px;
  background: white;
  font-family: var(--font-body);
  font-size: 1rem;
  color: var(--color-brown-dark);
}

.field-hint,
.voucher-meta,
.voucher-note,
.empty {
  font-family: var(--font-body);
  font-size: 0.82rem;
  color: var(--color-brown-light);
}

.form-error {
  margin: 0 0 0.75rem;
  color: #8b2e2e;
  font-family: var(--font-body);
}

.form-actions,
.voucher-row-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem;
  align-items: center;
}

.btn {
  border-radius: 8px;
  padding: 0.5rem 0.85rem;
  font-family: var(--font-display);
  font-weight: 600;
  cursor: pointer;
}

.btn-primary {
  border: 2px solid var(--color-brown-dark);
  background: var(--color-brown-dark);
  color: var(--color-cream);
}

.btn-quiet {
  border: 2px solid var(--color-brown-light);
  background: white;
  color: var(--color-brown-dark);
}

.voucher-list ul {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}

.voucher-row {
  display: flex;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.75rem;
  border: 1px solid var(--color-brown-light);
  border-radius: 10px;
  background: white;
}

.voucher-row-main {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  min-width: 0;
}

.voucher-row-main strong {
  font-family: var(--font-display);
  letter-spacing: 0.04em;
}

.voucher-kind {
  font-family: var(--font-body);
  color: var(--color-brown-dark);
}

.icon-delete {
  width: 32px;
  height: 32px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 2px solid var(--color-brown-light);
  border-radius: 8px;
  background: white;
  color: var(--color-brown-dark);
  cursor: pointer;
}

.icon-delete svg {
  width: 16px;
  height: 16px;
}

.icon-delete:hover {
  color: #8b2e2e;
  border-color: #8b2e2e;
}

@media (max-width: 900px) {
  .vouchers-layout,
  .field-pair {
    grid-template-columns: 1fr;
  }
}
</style>
