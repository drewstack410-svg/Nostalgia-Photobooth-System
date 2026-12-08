/**
 * Booth vouchers. A code is either a discount (percent or a fixed
 * amount off the session price) or a complimentary, which makes the
 * sitting free. Stored on this machine only.
 */
import { defineStore } from "pinia";
import { ref } from "vue";

export type VoucherKind = "discount" | "complimentary";
export type DiscountMode = "percent" | "amount";

export interface Voucher {
  id: string;
  code: string;
  kind: VoucherKind;
  discountMode: DiscountMode;
  /** Percent (1–100) or currency amount. Unused for a complimentary. */
  discountValue: number;
  note: string;
  active: boolean;
  /** 0 means the code can be used any number of times. */
  maxUses: number;
  usedCount: number;
  /** Inclusive YYYY-MM-DD, or blank when the code does not expire. */
  expiresOn: string;
  createdAt: string;
}

const STORAGE_KEY = "nostalgia-vouchers";
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
/** One tap can mint this many codes. Each code is its own voucher. */
export const MAX_VOUCHER_BATCH = 50;

export function makeVoucherCode(): string {
  let next = "";
  for (let i = 0; i < 6; i += 1) {
    next += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return next;
}

function todayKey(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

function newId(): string {
  return `vch_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function normalizeVoucherCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, "");
}

function asVoucher(value: unknown): Voucher | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<Voucher>;
  const code = normalizeVoucherCode(String(row.code || ""));
  if (!row.id || !code) return null;
  const kind = row.kind === "complimentary" ? "complimentary" : "discount";
  const discountMode = row.discountMode === "amount" ? "amount" : "percent";
  const discountValue = Number(row.discountValue);
  return {
    id: String(row.id),
    code,
    kind,
    discountMode,
    discountValue: Number.isFinite(discountValue) ? Math.max(0, discountValue) : 0,
    note: String(row.note || ""),
    active: row.active !== false,
    maxUses: Math.max(0, Math.floor(Number(row.maxUses) || 0)),
    usedCount: Math.max(0, Math.floor(Number(row.usedCount) || 0)),
    expiresOn: /^\d{4}-\d{2}-\d{2}$/.test(String(row.expiresOn || ""))
      ? String(row.expiresOn)
      : "",
    createdAt: String(row.createdAt || new Date().toISOString()),
  };
}

function loadVouchers(): Voucher[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(asVoucher).filter((row): row is Voucher => row !== null);
  } catch {
    return [];
  }
}

export function voucherLabel(voucher: Voucher, currency = ""): string {
  if (voucher.kind === "complimentary") return "Complimentary";
  if (voucher.discountMode === "percent") return `${voucher.discountValue}% off`;
  return `${currency}${voucher.discountValue} off`;
}

export type VoucherStatus = "active" | "off" | "expired" | "used";

/** Same order as checkout's refusal reasons. */
export function voucherStatus(voucher: Voucher): VoucherStatus {
  if (!voucher.active) return "off";
  if (voucher.expiresOn && voucher.expiresOn < todayKey()) return "expired";
  if (voucher.maxUses > 0 && voucher.usedCount >= voucher.maxUses) return "used";
  return "active";
}

export function priceAfterVoucher(voucher: Voucher, listPrice: number): number {
  const price = Math.max(0, listPrice);
  if (voucher.kind === "complimentary") return 0;
  if (voucher.discountMode === "percent") {
    const pct = Math.min(100, Math.max(0, voucher.discountValue));
    return Math.max(0, Math.round(price * (100 - pct)) / 100);
  }
  return Math.max(0, Math.round((price - voucher.discountValue) * 100) / 100);
}

export interface VoucherDraft {
  code: string;
  kind: VoucherKind;
  discountMode: DiscountMode;
  discountValue: number;
  note: string;
  active: boolean;
  maxUses: number;
  expiresOn: string;
}

export type VoucherQuote =
  | { ok: true; voucher: Voucher; due: number }
  | { ok: false; message: string };

export const useVoucherStore = defineStore("vouchers", () => {
  const vouchers = ref<Voucher[]>(loadVouchers());

  function persist() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(vouchers.value));
  }

  function codeTaken(code: string, exceptId?: string): boolean {
    const normalized = normalizeVoucherCode(code);
    return vouchers.value.some(
      (row) => row.code === normalized && row.id !== exceptId,
    );
  }

  function discountProblem(draft: VoucherDraft): string | null {
    if (draft.kind !== "discount") return null;
    if (draft.discountMode === "percent") {
      if (draft.discountValue <= 0 || draft.discountValue > 100) {
        return "Percent off must be between 1 and 100.";
      }
    } else if (draft.discountValue <= 0) {
      return "Enter an amount off greater than 0.";
    }
    return null;
  }

  function saveVoucher(draft: VoucherDraft, id?: string): { ok: true; id: string } | { ok: false; message: string } {
    const code = normalizeVoucherCode(draft.code);
    if (!code) return { ok: false, message: "Enter a code." };
    if (codeTaken(code, id)) return { ok: false, message: "That code is already in use." };
    const problem = discountProblem(draft);
    if (problem) return { ok: false, message: problem };
    const existing = id ? vouchers.value.find((row) => row.id === id) : undefined;
    const next: Voucher = {
      id: existing?.id || newId(),
      code,
      kind: draft.kind,
      discountMode: draft.discountMode,
      discountValue: draft.kind === "complimentary" ? 0 : draft.discountValue,
      note: draft.note.trim(),
      active: draft.active,
      maxUses: Math.max(0, Math.floor(draft.maxUses || 0)),
      usedCount: existing?.usedCount ?? 0,
      expiresOn: draft.expiresOn,
      createdAt: existing?.createdAt || new Date().toISOString(),
    };
    if (existing) {
      vouchers.value = vouchers.value.map((row) => (row.id === existing.id ? next : row));
    } else {
      vouchers.value = [next, ...vouchers.value];
    }
    persist();
    return { ok: true, id: next.id };
  }

  /**
   * Create `count` vouchers that share one offer, each with a fresh code.
   * Persists once so a batch of 50 does not write storage 50 times.
   */
  function saveVoucherBatch(
    draft: Omit<VoucherDraft, "code">,
    count: number,
  ): { ok: true; codes: string[] } | { ok: false; message: string } {
    const n = Math.floor(count);
    if (!Number.isFinite(n) || n < 2 || n > MAX_VOUCHER_BATCH) {
      return { ok: false, message: `Create between 2 and ${MAX_VOUCHER_BATCH} codes.` };
    }
    const problem = discountProblem({ ...draft, code: "BATCH" });
    if (problem) return { ok: false, message: problem };
    const taken = new Set(vouchers.value.map((row) => row.code));
    const codes: string[] = [];
    let guard = 0;
    while (codes.length < n && guard < n * 40) {
      guard += 1;
      const next = makeVoucherCode();
      if (taken.has(next)) continue;
      taken.add(next);
      codes.push(next);
    }
    if (codes.length < n) {
      return { ok: false, message: "Couldn't make enough unique codes. Try fewer." };
    }
    const createdAt = new Date().toISOString();
    const rows: Voucher[] = codes.map((code, index) => ({
      id: `vch_${Date.now().toString(36)}_${index.toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      code,
      kind: draft.kind,
      discountMode: draft.discountMode,
      discountValue: draft.kind === "complimentary" ? 0 : draft.discountValue,
      note: draft.note.trim(),
      active: draft.active,
      maxUses: Math.max(0, Math.floor(draft.maxUses || 0)),
      usedCount: 0,
      expiresOn: draft.expiresOn,
      createdAt,
    }));
    vouchers.value = [...rows, ...vouchers.value];
    persist();
    return { ok: true, codes };
  }

  function removeVoucher(id: string) {
    vouchers.value = vouchers.value.filter((row) => row.id !== id);
    persist();
  }

  /** Drop many codes in one write. Unknown ids are ignored. */
  function removeVouchers(ids: string[]) {
    const drop = new Set(ids);
    if (!drop.size) return;
    const next = vouchers.value.filter((row) => !drop.has(row.id));
    if (next.length === vouchers.value.length) return;
    vouchers.value = next;
    persist();
  }

  function setActive(id: string, active: boolean) {
    vouchers.value = vouchers.value.map((row) =>
      row.id === id ? { ...row, active } : row,
    );
    persist();
  }

  function reasonUnusable(voucher: Voucher): string | null {
    if (!voucher.active) return "This voucher is turned off.";
    if (voucher.expiresOn && voucher.expiresOn < todayKey()) return "This voucher has expired.";
    if (voucher.maxUses > 0 && voucher.usedCount >= voucher.maxUses) {
      return "This voucher has already been used.";
    }
    return null;
  }

  function quote(code: string, listPrice: number): VoucherQuote {
    const normalized = normalizeVoucherCode(code);
    if (!normalized) return { ok: false, message: "Enter a voucher code." };
    const voucher = vouchers.value.find((row) => row.code === normalized);
    if (!voucher) return { ok: false, message: "Voucher not found." };
    const reason = reasonUnusable(voucher);
    if (reason) return { ok: false, message: reason };
    return { ok: true, voucher, due: priceAfterVoucher(voucher, listPrice) };
  }

  /** Count one redemption. Call when the guest actually starts the session. */
  function commitUse(id: string) {
    vouchers.value = vouchers.value.map((row) =>
      row.id === id ? { ...row, usedCount: row.usedCount + 1 } : row,
    );
    persist();
  }

  return {
    vouchers,
    saveVoucher,
    saveVoucherBatch,
    removeVoucher,
    removeVouchers,
    setActive,
    quote,
    commitUse,
  };
});
