<script setup lang="ts">
import { computed, ref, watch } from "vue";

interface Props {
  modelValue: string;
  inputType?: "text" | "password";
  placeholder?: string;
  /** Open on the number row. Used for number fields. */
  numeric?: boolean;
}

interface Emits {
  (e: "update:modelValue", value: string): void;
  (e: "enter"): void;
}

const props = withDefaults(defineProps<Props>(), {
  inputType: "text",
  placeholder: "",
  numeric: false,
});

const emit = defineEmits<Emits>();

type KeyboardMode = "letters" | "numbers" | "symbols";

const mode = ref<KeyboardMode>(props.numeric ? "numbers" : "letters");
const isShift = ref(false);
const isCapsLock = ref(false);
let lastShiftTap = 0;

watch(
  () => props.numeric,
  (on) => {
    mode.value = on ? "numbers" : "letters";
  },
);

const letterRows = [
  ["q", "w", "e", "r", "t", "y", "u", "i", "o", "p"],
  ["a", "s", "d", "f", "g", "h", "j", "k", "l"],
  ["z", "x", "c", "v", "b", "n", "m"],
];

const numberRows = [
  ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"],
  ["-", "/", ":", ";", "(", ")", "$", "&", '"'],
  ["_", ",", "?", "!", "'", "+", "="],
];

const symbolRows = [
  ["[", "]", "{", "}", "#", "%", "^", "*", "+", "="],
  ["_", "\\", "|", "~", "<", ">", "€", "£", "¥"],
  [".", ",", "?", "!", "'", '"', "/"],
];

const activeRows = computed(() => {
  if (mode.value === "numbers") return numberRows;
  if (mode.value === "symbols") return symbolRows;
  return letterRows;
});

const hasValue = computed(() => props.modelValue.length > 0);

function handleKeyPress(key: string) {
  if (key === "shift") {
    if (mode.value === "numbers") {
      mode.value = "symbols";
      return;
    }
    if (mode.value === "symbols") {
      mode.value = "numbers";
      return;
    }
    const now = Date.now();
    if (isCapsLock.value) {
      isCapsLock.value = false;
      isShift.value = false;
    } else if (isShift.value && now - lastShiftTap < 350) {
      isCapsLock.value = true;
      isShift.value = false;
    } else {
      isShift.value = !isShift.value;
    }
    lastShiftTap = now;
    return;
  }

  if (key === "space") {
    emit("update:modelValue", props.modelValue + " ");
    return;
  }

  if (key === "backspace") {
    emit("update:modelValue", props.modelValue.slice(0, -1));
    return;
  }

  if (key === "enter") {
    emit("enter");
    return;
  }

  if (key === "mode") {
    mode.value = mode.value === "letters" ? "numbers" : "letters";
    return;
  }

  let char = key;
  if (mode.value === "letters") {
    if (isShift.value || isCapsLock.value) {
      char = key.toUpperCase();
    }
    if (isShift.value) {
      isShift.value = false;
    }
  }

  emit("update:modelValue", props.modelValue + char);
}

function getDisplayChar(key: string): string {
  if (mode.value === "letters" && (isShift.value || isCapsLock.value)) {
    return key.toUpperCase();
  }
  return key;
}
</script>

<template>
  <div class="keyboard-container">
    <div class="keyboard">
      <!-- Row 1: 10 keys -->
      <div class="keyboard-row keyboard-row--top">
        <button
          v-for="key in activeRows[0]"
          :key="`r1-${key}`"
          type="button"
          tabindex="-1"
          class="key"
          @click="handleKeyPress(key)"
        >
          {{ getDisplayChar(key) }}
        </button>
      </div>

      <!-- Row 2: 9 keys, centered -->
      <div class="keyboard-row keyboard-row--middle">
        <button
          v-for="key in activeRows[1]"
          :key="`r2-${key}`"
          type="button"
          tabindex="-1"
          class="key"
          @click="handleKeyPress(key)"
        >
          {{ getDisplayChar(key) }}
        </button>
      </div>

      <!-- Row 3: Shift + 7 keys + Backspace -->
      <div class="keyboard-row keyboard-row--lower">
        <button
          type="button"
          tabindex="-1"
          class="key key-action key-shift"
          :class="{ active: mode === 'letters' && (isShift || isCapsLock) }"
          :aria-label="
            mode === 'letters'
              ? isCapsLock
                ? 'Caps lock on'
                : 'Shift'
              : mode === 'numbers'
                ? 'More symbols'
                : 'Numbers'
          "
          @click="handleKeyPress('shift')"
        >
          <template v-if="mode === 'letters'">
            <svg
              class="key-icon"
              viewBox="0 0 24 24"
              :fill="isShift || isCapsLock ? 'currentColor' : 'none'"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M12 4.5 4.5 13h4.5v6.5h6V13h4.5L12 4.5Z" />
            </svg>
          </template>
          <span v-else class="key-label-sm">
            {{ mode === "numbers" ? "#+=" : "123" }}
          </span>
        </button>

        <div class="keyboard-row__letters">
          <button
            v-for="key in activeRows[2]"
            :key="`r3-${key}`"
            type="button"
            tabindex="-1"
            class="key"
            @click="handleKeyPress(key)"
          >
            {{ getDisplayChar(key) }}
          </button>
        </div>

        <button
          type="button"
          tabindex="-1"
          class="key key-action key-backspace"
          aria-label="Backspace"
          @click="handleKeyPress('backspace')"
        >
          <svg
            class="key-icon key-icon--backspace"
            viewBox="0 0 28 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M10 5h13a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10l-7-7 7-7Z" />
            <path d="m14 9.5 5 5m0-5-5 5" />
          </svg>
        </button>
      </div>

      <!-- Row 4: 123, Space, @, ., Submit -->
      <div class="keyboard-row keyboard-row--bottom">
        <button
          type="button"
          tabindex="-1"
          class="key key-bottom-wide key-mode"
          @click="handleKeyPress('mode')"
        >
          {{ mode === "letters" ? "123" : "ABC" }}
        </button>

        <button
          type="button"
          tabindex="-1"
          class="key key-bottom-wide key-space"
          aria-label="Space"
          @click="handleKeyPress('space')"
        />

        <button
          type="button"
          tabindex="-1"
          class="key key-bottom-char"
          @click="handleKeyPress('@')"
        >
          @
        </button>

        <button
          type="button"
          tabindex="-1"
          class="key key-bottom-char"
          @click="handleKeyPress('.')"
        >
          .
        </button>

        <button
          type="button"
          tabindex="-1"
          class="key key-bottom-wide key-enter"
          :class="{ 'is-ready': hasValue }"
          aria-label="Done"
          @click="handleKeyPress('enter')"
        >
          <svg
            class="key-icon key-icon--chevron"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2.2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="m9 5 7 7-7 7" />
          </svg>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.keyboard-container {
  width: 100%;
  max-width: 100%;
  margin: 0;
  padding: 0;
  box-sizing: border-box;
}

.keyboard {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  background: #e5d8be;
  border-radius: 14px;
  padding: 0.9rem;
  width: 100%;
  max-width: 100%;
  margin: 0 auto;
  box-sizing: border-box;
  overflow: hidden;
  font-family: var(--font-display, "Playfair Display", Georgia, serif);
}

.keyboard-row {
  display: flex;
  gap: 0.6rem;
  justify-content: center;
  align-items: stretch;
  width: 100%;
  flex-wrap: nowrap;
  box-sizing: border-box;
}

.keyboard-row--middle {
  padding: 0 5%;
}

.keyboard-row--lower {
  gap: 0.9rem;
}

.keyboard-row__letters {
  flex: 7 1 0;
  min-width: 0;
  display: flex;
  gap: 0.6rem;
}

.key {
  min-width: 0;
  height: 62px;
  padding: 0;
  white-space: nowrap;
  background: var(--color-cream, #fbf2de);
  border: 1px solid rgba(139, 115, 85, 0.35);
  border-radius: 12px;
  box-shadow:
    0 2px 0 rgba(92, 64, 51, 0.28),
    0 1px 3px rgba(61, 43, 31, 0.1);
  font-family: inherit;
  font-size: 1.55rem;
  font-weight: 500;
  line-height: 1;
  color: var(--color-brown-dark, #3d2b1f);
  cursor: pointer;
  transition:
    background-color 0.08s ease,
    transform 0.08s ease,
    box-shadow 0.08s ease;
  display: flex;
  align-items: center;
  justify-content: center;
  position: relative;
  touch-action: manipulation;
  user-select: none;
  flex: 1 1 0;
  box-sizing: border-box;
}

.key:hover {
  background: #fff9ec;
  border-color: rgba(139, 115, 85, 0.55);
}

.key:active {
  background: var(--color-cream-dark, #bfb49d);
  transform: translateY(1px);
  box-shadow: 0 0 0 rgba(61, 43, 31, 0.15);
}

.key-action {
  flex: 1.35 1 0;
}

.key-shift.active {
  background: linear-gradient(
    180deg,
    #f2d67d 0%,
    var(--color-gold-light, #dbb84d) 50%,
    var(--color-gold, #c9a227) 100%
  );
  border-color: var(--color-brown, #5c4033);
  color: var(--color-brown-dark, #3d2b1f);
}

.key-label-sm {
  font-size: 1.05rem;
  font-weight: 600;
}

.key-icon {
  width: 26px;
  height: 26px;
  display: block;
}

.key-icon--backspace {
  width: 30px;
  height: 26px;
}

.key-icon--chevron {
  width: 24px;
  height: 24px;
}

.key-bottom-wide {
  flex: 2.4 1 0;
}

.key-bottom-char {
  flex: 1.1 1 0;
}

.key-mode {
  font-size: 1.2rem;
  font-weight: 600;
  letter-spacing: 0.02em;
}

.key-enter {
  color: rgba(92, 64, 51, 0.35);
}

.key-enter.is-ready {
  background: linear-gradient(
    180deg,
    #f2d67d 0%,
    var(--color-gold-light, #dbb84d) 50%,
    var(--color-gold, #c9a227) 100%
  );
  border-color: var(--color-brown, #5c4033);
  color: var(--color-brown-dark, #3d2b1f);
}

.key-enter.is-ready:hover {
  filter: brightness(1.04);
}

@media (max-width: 640px) {
  .keyboard {
    padding: 0.55rem;
    gap: 0.5rem;
    border-radius: 10px;
  }

  .keyboard-row,
  .keyboard-row__letters {
    gap: 0.35rem;
  }

  .keyboard-row--lower {
    gap: 0.55rem;
  }

  .key {
    height: 48px;
    border-radius: 9px;
    font-size: 1.3rem;
  }

  .key-mode {
    font-size: 1.05rem;
  }

  .key-icon {
    width: 21px;
    height: 21px;
  }

  .key-icon--backspace {
    width: 24px;
    height: 21px;
  }
}
</style>
