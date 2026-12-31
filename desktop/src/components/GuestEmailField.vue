<script setup lang="ts">
import { computed } from "vue";
import { usePaymentStore } from "@/stores/payment";
import { isGuestEmail } from "@/utils/guestEmail";

const props = withDefaults(defineProps<{
  compact?: boolean;
}>(), { compact: false });

const paymentStore = usePaymentStore();
const invalid = computed(() => {
  const value = paymentStore.guestEmail;
  return Boolean(value) && !isGuestEmail(value);
});

function onInput(event: Event) {
  const target = event.target;
  if (target instanceof HTMLInputElement) paymentStore.setGuestEmail(target.value);
}
</script>

<template>
  <label class="guest-email" :class="{ compact: props.compact, invalid }">
    <span class="guest-email__label">Email (optional)</span>
    <input
      class="guest-email__input"
      type="email"
      inputmode="email"
      autocomplete="email"
      spellcheck="false"
      placeholder="Enter your email to receive your digital photos."
      aria-label="Email (optional)"
      :value="paymentStore.guestEmail"
      @input="onInput"
    />
    <span v-if="invalid" class="guest-email__hint">Enter a valid email or leave blank.</span>
    <span v-else-if="!paymentStore.guestEmail" class="guest-email__hint">Optional — leave blank if you don't have one.</span>
  </label>
</template>

<style scoped>
.guest-email {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 0.35rem;
  width: min(100%, 360px);
  z-index: 40;
}
.guest-email.compact {
  width: 100%;
}
.guest-email__label {
  font-family: var(--font-body);
  font-size: 0.92rem;
  font-weight: 700;
  color: var(--color-brown-dark);
}
.guest-email__input {
  height: 44px;
  border: 2px solid var(--color-brown-light);
  border-radius: 8px;
  padding: 0 0.75rem;
  background: white;
  color: var(--color-brown-dark);
  font-family: var(--font-body);
  font-size: 1rem;
}
.guest-email.invalid .guest-email__input {
  border-color: #9b2c2c;
}
.guest-email__hint {
  font-size: 0.82rem;
  color: var(--color-brown);
}
.guest-email.compact .guest-email__label,
.guest-email.compact .guest-email__hint {
  color: #fff8ec;
}
</style>
