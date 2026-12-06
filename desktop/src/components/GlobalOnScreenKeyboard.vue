<script setup lang="ts">
/**
 * Opens the booth keyboard whenever a text field is focused, including
 * number fields and the screen editor's editable text.
 */
import { computed, nextTick, onMounted, onUnmounted, ref } from "vue";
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

function show(el: Field) {
  if (active.value && active.value !== el) restoreNumber(active.value);
  active.value = el;
  value.value = readField(el);
  el.style.scrollMarginBottom = "320px";
  window.setTimeout(() => {
    if (active.value !== el) return;
    prepareNumber(el);
    el.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, 0);
}

function hideIfLeft(next: EventTarget | null) {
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
  el?.blur();
}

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
});
</script>

<template>
  <div v-if="active" class="global-osk" @mousedown.prevent>
    <div class="global-osk-bar">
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
  padding: 0.4rem 0.75rem 0.75rem;
  background: rgba(245, 236, 220, 0.96);
  box-shadow: 0 -8px 24px rgba(61, 43, 31, 0.18);
}

.global-osk-bar {
  display: flex;
  justify-content: flex-end;
}

.global-osk-close {
  width: 36px;
  height: 36px;
  border: 2px solid var(--color-brown-light);
  border-radius: 8px;
  background: white;
  color: var(--color-brown-dark);
  font-size: 1.4rem;
  line-height: 1;
  cursor: pointer;
}
</style>
