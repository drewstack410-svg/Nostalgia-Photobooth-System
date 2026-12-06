<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import {
  confirmDialogState,
  settleConfirmDialog,
} from "@/composables/useConfirmDialog";

const dialogRef = ref<HTMLElement | null>(null);
const cancelRef = ref<HTMLButtonElement | null>(null);

watch(
  () => confirmDialogState.open,
  (open) => {
    if (!open) return;
    void nextTick(() => cancelRef.value?.focus());
  },
);

function onKey(e: KeyboardEvent) {
  if (!confirmDialogState.open) return;
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    settleConfirmDialog(false);
    return;
  }
  if (e.key === "Tab" && dialogRef.value) {
    const items = dialogRef.value.querySelectorAll<HTMLElement>("button");
    const first = items[0];
    const last = items[items.length - 1];
    if (!first || !last) return;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
    return;
  }
  if (e.key === "Delete" || e.key === "Backspace") {
    e.preventDefault();
    e.stopPropagation();
  }
}

onMounted(() => window.addEventListener("keydown", onKey, true));
onUnmounted(() => window.removeEventListener("keydown", onKey, true));
</script>

<template>
  <Teleport to="body">
    <div
      v-if="confirmDialogState.open"
      class="confirm-dialog"
      @click="settleConfirmDialog(false)"
    >
      <div
        ref="dialogRef"
        class="confirm-dialog__panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        aria-describedby="confirm-dialog-message"
        @click.stop
      >
        <h2 id="confirm-dialog-title" class="confirm-dialog__title">
          {{ confirmDialogState.title }}
        </h2>
        <p id="confirm-dialog-message" class="confirm-dialog__message">
          {{ confirmDialogState.message }}
        </p>
        <div class="confirm-dialog__actions">
          <button
            ref="cancelRef"
            type="button"
            class="confirm-dialog__btn confirm-dialog__btn--secondary"
            @click="settleConfirmDialog(false)"
          >
            {{ confirmDialogState.cancelLabel }}
          </button>
          <button
            type="button"
            class="confirm-dialog__btn confirm-dialog__btn--danger"
            @click="settleConfirmDialog(true)"
          >
            {{ confirmDialogState.confirmLabel }}
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.confirm-dialog {
  position: fixed;
  inset: 0;
  z-index: 4000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1.5rem;
  background: rgba(61, 43, 31, 0.75);
}

.confirm-dialog__panel {
  width: min(420px, 100%);
  background: var(--color-cream);
  border: 3px solid var(--color-brown-dark);
  border-radius: 16px;
  padding: 1.5rem;
  box-shadow: var(--shadow-hard, 0 12px 40px rgba(61, 43, 31, 0.3));
}

.confirm-dialog__title {
  font-family: var(--font-display);
  font-size: 1.5rem;
  font-weight: 700;
  color: var(--color-brown-dark);
  margin: 0 0 1rem;
}

.confirm-dialog__message {
  font-family: var(--font-body);
  font-size: 1rem;
  line-height: 1.5;
  color: var(--color-brown);
  margin: 0 0 1.5rem;
}

.confirm-dialog__actions {
  display: flex;
  gap: 0.75rem;
  justify-content: flex-end;
}

.confirm-dialog__btn {
  font-family: var(--font-display);
  font-size: 1rem;
  font-weight: 600;
  padding: 0.55rem 1.1rem;
  border-radius: 10px;
  cursor: pointer;
  color: var(--color-brown-dark);
}

.confirm-dialog__btn--secondary {
  background: linear-gradient(
    180deg,
    var(--color-cream) 0%,
    var(--color-cream-dark) 100%
  );
  border: 2px solid var(--color-brown-light);
}

.confirm-dialog__btn--secondary:hover {
  border-color: var(--color-brown);
}

.confirm-dialog__btn--danger {
  background: var(--color-cream);
  border: 2px solid var(--color-brown);
}

.confirm-dialog__btn--danger:hover {
  background: var(--color-cream-dark);
}
</style>
