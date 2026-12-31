<script setup lang="ts">
/**
 * Opens the booth keyboard whenever a text field is focused, including
 * number fields and the screen editor's editable text.
 */
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import OnScreenKeyboard from "@/components/OnScreenKeyboard.vue";

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLElement;

const TEXT_TYPES = new Set([
  "",
  "text",
  "password",
  "search",
  "email",
  "url",
  "tel",
  "number",
]);

const active = ref<Field | null>(null);
const value = ref("");

const numeric = computed(() => {
  const el = active.value;
  return (
    el instanceof HTMLInputElement &&
    (el.type === "number" || el.dataset.oskNumber === "1")
  );
});
const password = computed(
  () => active.value instanceof HTMLInputElement && active.value.type === "password",
);

/** Short name for the focused field, so the preview says what is being typed. */
function fieldLabel(el: Field): string {
  const aria = el.getAttribute("aria-label");
  if (aria) return aria;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const label = el.labels?.[0];
    if (label) {
      const copy = label.cloneNode(true) as HTMLElement;
      copy.querySelectorAll("input, textarea, select, button, em").forEach((n) => n.remove());
      const text = (copy.textContent || "").replace(/\s+/g, " ").trim();
      if (text) return text.slice(0, 40);
    }
    if (el.placeholder) return el.placeholder;
  }
  return el.title || "Typing";
}

const label = computed(() => (active.value ? fieldLabel(active.value) : ""));
const placeholder = computed(() => {
  const el = active.value;
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
    ? el.placeholder
    : "";
});
const shownValue = computed(() =>
  password.value ? "•".repeat(value.value.length) : value.value,
);

const panelRef = ref<HTMLElement | null>(null);
let panelObserver: ResizeObserver | null = null;

/** Lets fixed dialogs lift themselves above the keyboard. */
function publishInset(px: number) {
  const root = document.documentElement;
  if (px > 0) root.style.setProperty("--osk-inset", `${Math.ceil(px)}px`);
  else root.style.removeProperty("--osk-inset");
  root.classList.toggle("osk-open", px > 0);
}

watch(panelRef, (el) => {
  panelObserver?.disconnect();
  if (!el) {
    publishInset(0);
    return;
  }
  panelObserver = new ResizeObserver(() => {
    publishInset(el.offsetHeight);
    const field = active.value;
    if (field?.isConnected) field.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
  panelObserver.observe(el);
});

function isTextControl(target: EventTarget | null): target is HTMLInputElement | HTMLTextAreaElement {
  if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) {
    return false;
  }
  if (target.disabled || target.readOnly) return false;
  if (target.dataset.osk === "off") return false;
  if (target instanceof HTMLTextAreaElement) return true;
  return TEXT_TYPES.has((target.type || "text").toLowerCase());
}

function isEditableText(target: EventTarget | null): target is HTMLElement {
  return (
    target instanceof HTMLElement &&
    target.isContentEditable &&
    target.dataset.osk !== "off" &&
    !target.closest(".global-osk")
  );
}

function isField(target: EventTarget | null): target is Field {
  return isTextControl(target) || isEditableText(target);
}

function readField(el: Field): string {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return el.value;
  return el.innerText ?? "";
}

function writeField(el: Field, next: string) {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const prototype =
      el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(el, next);
    return;
  }
  el.innerText = next;
}

function placeCaret(el: Field) {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const caret = el.value.length;
    try {
      el.setSelectionRange(caret, caret);
    } catch {
      /* number inputs reject a selection range */
    }
    return;
  }
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function prepareNumber(el: Field) {
  if (!(el instanceof HTMLInputElement) || el.type !== "number") return;
  el.dataset.oskNumber = "1";
  el.type = "text";
  el.inputMode = "decimal";
}

function restoreNumber(el: Field | null) {
  if (!(el instanceof HTMLInputElement) || el.dataset.oskNumber !== "1") return;
  let next = el.value;
  if (next === "-" || next === "." || next === "-.") next = "";
  else if (next.endsWith(".")) next = next.slice(0, -1);
  const prototype = HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(el, next);
  el.type = "number";
  delete el.dataset.oskNumber;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

let fieldWatch = 0;

function stopFieldWatch() {
  if (!fieldWatch) return;
  cancelAnimationFrame(fieldWatch);
  fieldWatch = 0;
}

/** The field can be removed while focused (the voucher form drops the
 * amount box when Free session is chosen). focusout does not bubble
 * from a node that is already gone, so the keyboard would stay up. */
function watchField() {
  stopFieldWatch();
  const tick = () => {
    const el = active.value;
    if (!el) return;
    if (!el.isConnected) {
      active.value = null;
      return;
    }
    fieldWatch = requestAnimationFrame(tick);
  };
  fieldWatch = requestAnimationFrame(tick);
}

function show(el: Field) {
  if (active.value && active.value !== el) restoreNumber(active.value);
  active.value = el;
  value.value = readField(el);
  watchField();
  el.style.scrollMarginBottom = "320px";
  window.setTimeout(() => {
    if (active.value !== el) return;
    prepareNumber(el);
    el.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, 0);
}

function hideIfLeft(next: EventTarget | null) {
  if (active.value && !active.value.isConnected) {
    active.value = null;
    return;
  }
  const current = document.activeElement;
  if (isField(current)) {
    if (active.value !== current) show(current);
    return;
  }
  if (isField(next)) {
    show(next);
    return;
  }
  if (next instanceof Element && next.closest(".global-osk")) return;
  if (current instanceof Element && current.closest(".global-osk")) return;
  restoreNumber(active.value);
  active.value = null;
}

function onFocusIn(event: FocusEvent) {
  if (isField(event.target)) show(event.target);
}

function onFocusOut() {
  // Wait until focus has settled. Changing a number field, or moving
  // from one field to another, can blur for a moment first.
  window.setTimeout(() => hideIfLeft(document.activeElement), 50);
}

async function applyValue(next: string) {
  const el = active.value;
  if (!el || !el.isConnected) {
    active.value = null;
    return;
  }
  if (el instanceof HTMLInputElement && el.dataset.oskNumber === "1") {
    el.type = "text";
    if (next !== "" && next !== "-" && next !== "." && next !== "-." && !/^-?\d*\.?\d*$/.test(next)) {
      return;
    }
  }
  writeField(el, next);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  value.value = next;
  await nextTick();
  if (active.value !== el || !el.isConnected) return;
  if (el instanceof HTMLInputElement && el.dataset.oskNumber === "1") {
    el.type = "text";
    if (el.value !== next) writeField(el, next);
  }
  value.value = readField(el);
  el.focus({ preventScroll: true });
  placeCaret(el);
}

function close() {
  const el = active.value;
  restoreNumber(el);
  active.value = null;
  if (el?.isConnected) el.blur();
}

watch(active, (el) => {
  if (!el) stopFieldWatch();
});

function onEnter() {
  const el = active.value;
  if (!el) return;
  el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  close();
}

onMounted(() => {
  document.addEventListener("focusin", onFocusIn);
  document.addEventListener("focusout", onFocusOut);
});

onUnmounted(() => {
  document.removeEventListener("focusin", onFocusIn);
  document.removeEventListener("focusout", onFocusOut);
  panelObserver?.disconnect();
  stopFieldWatch();
  publishInset(0);
});
</script>

<template>
  <div v-if="active" ref="panelRef" class="global-osk" @mousedown.prevent>
    <div class="global-osk-bar">
      <div class="global-osk-preview" aria-live="polite">
        <span class="global-osk-preview__label">{{ label }}</span>
        <span class="global-osk-preview__value">
          <span v-if="shownValue" class="global-osk-preview__text">{{ shownValue }}</span>
          <span v-else-if="placeholder" class="global-osk-preview__hint">{{ placeholder }}</span>
          <span class="global-osk-preview__caret" aria-hidden="true" />
        </span>
      </div>
      <button
        type="button"
        class="global-osk-close"
        tabindex="-1"
        aria-label="Close keyboard"
        @click="close"
      >
        ×
      </button>
    </div>
    <OnScreenKeyboard
      :model-value="value"
      :numeric="numeric"
      :input-type="password ? 'password' : 'text'"
      @update:model-value="applyValue"
      @enter="onEnter"
    />
  </div>
</template>

<style scoped>
.global-osk {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 3200;
  padding: 0.5rem 0.75rem 0.75rem;
  background: #e5d8be;
  border-top: 2px solid var(--color-brown-light, #8b7355);
  box-shadow: 0 -8px 26px rgba(61, 43, 31, 0.24);
}

.global-osk-bar {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  max-width: 1100px;
  margin: 0 auto 0.25rem;
}

.global-osk-preview {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 0.6rem;
  padding: 0.35rem 0.6rem 0.35rem 0.85rem;
  border: 1.5px solid var(--color-brown-light, #8b7355);
  border-radius: 12px;
  background: var(--color-cream, #fbf2de);
  box-shadow: 0 2px 0 rgba(92, 64, 51, 0.2);
}

.global-osk-preview__label {
  flex: 0 0 auto;
  max-width: 40%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--font-display, "Playfair Display", Georgia, serif);
  font-size: 0.78rem;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--color-brown, #5c4033);
}

.global-osk-preview__value {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  overflow: hidden;
  font-family: var(--font-body, "Cormorant Garamond", Georgia, serif);
  font-size: 1.25rem;
  font-weight: 600;
  line-height: 1.6;
  color: var(--color-brown-dark, #3d2b1f);
  white-space: pre;
}

.global-osk-preview__text {
  overflow: hidden;
  direction: rtl;
  text-overflow: clip;
  unicode-bidi: plaintext;
}

.global-osk-preview__hint {
  overflow: hidden;
  text-overflow: ellipsis;
  color: rgba(92, 64, 51, 0.48);
}

.global-osk-preview__caret {
  flex: 0 0 auto;
  width: 2px;
  height: 1.3em;
  margin-left: 1px;
  background: var(--color-brown-dark, #3d2b1f);
  animation: osk-caret 1s steps(1) infinite;
}

@keyframes osk-caret {
  50% {
    opacity: 0;
  }
}

.global-osk :deep(.keyboard-container) {
  max-width: 1100px;
  margin: 0 auto;
  padding: 0;
}

.global-osk :deep(.keyboard) {
  padding: 0.45rem 0 0;
  border-radius: 0;
  background: transparent;
}

.global-osk-close {
  flex: 0 0 auto;
  width: 42px;
  height: 42px;
  border: 1.5px solid var(--color-brown-light, #8b7355);
  border-radius: 12px;
  background: var(--color-cream, #fbf2de);
  box-shadow: 0 2px 0 rgba(92, 64, 51, 0.24);
  color: var(--color-brown-dark, #3d2b1f);
  font-size: 1.4rem;
  line-height: 1;
  cursor: pointer;
}

.global-osk-close:hover {
  background: #fff9ec;
}

.global-osk-close:active {
  background: var(--color-cream-dark, #bfb49d);
}
</style>
