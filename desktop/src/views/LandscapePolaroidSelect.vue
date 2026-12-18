<script setup lang="ts">
import type { Template } from "@/stores/photobooth";
import TemplatePreview from "@/components/TemplatePreview.vue";

const props = defineProps<{
  templates: Template[];
  modelValue: number;
}>();

const emit = defineEmits<{
  "update:modelValue": [index: number];
  select: [];
}>();

const current = () => props.templates[props.modelValue];

function pick(index: number) {
  emit("update:modelValue", index);
}

function choose() {
  if (!current()) return;
  emit("select");
}
</script>

<template>
  <div class="polaroid-page">
    <header class="polaroid-page__head">
      <h1 class="polaroid-page__title">Choose your Polaroid</h1>
      <p class="polaroid-page__subtitle">Pick the frame you want.</p>
    </header>

    <p v-if="templates.length === 0" class="polaroid-page__empty">
      No Polaroid templates available.
    </p>

    <div v-else class="polaroid-page__row" role="listbox" aria-label="Polaroid templates">
      <button
        v-for="(template, i) in templates"
        :key="template.id"
        type="button"
        class="polaroid-card"
        :class="{ 'is-on': i === modelValue }"
        role="option"
        :aria-selected="i === modelValue"
        @click="pick(i)"
      >
        <span class="polaroid-card__frame">
          <TemplatePreview :template="template" size="full" :active="i === modelValue" />
        </span>
        <span class="polaroid-card__name">{{ template.name }}</span>
      </button>
    </div>

    <footer class="polaroid-page__dock">
      <p class="polaroid-page__note">
        {{ current()?.name || "Select a Polaroid to continue." }}
      </p>
      <button
        type="button"
        class="polaroid-page__go"
        :disabled="!current()"
        @click="choose"
      >
        Select
      </button>
    </footer>
  </div>
</template>

<style scoped>
.polaroid-page {
  position: relative;
  z-index: 1;
  width: 100%;
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  padding: 1.5rem 2.5rem 0;
  color: var(--color-cream, #fbf2de);
}

.polaroid-page__head {
  flex: 0 0 auto;
}

.polaroid-page__title {
  margin: 0;
  font-family: var(--font-display);
  font-size: 2.4rem;
  font-weight: 700;
  line-height: 1.05;
  color: var(--color-brown-dark, #3d2b1f);
}

.polaroid-page__subtitle {
  margin: 0.35rem 0 0;
  font-family: var(--font-display);
  font-size: 1.05rem;
  color: var(--color-brown, #6b4b32);
}

.polaroid-page__empty {
  margin: auto;
  font-family: var(--font-display);
  font-size: 1.2rem;
  color: var(--color-brown-dark, #3d2b1f);
}

.polaroid-page__row {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  align-items: center;
  gap: 1.25rem;
  overflow-x: auto;
  padding: 1.25rem 0.25rem 1rem;
}

.polaroid-card {
  flex: 0 0 16rem;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 0.55rem;
  padding: 0.7rem 0.7rem 0.85rem;
  border: none;
  border-radius: 4px;
  background: #f7f4ee;
  color: #2a2118;
  box-shadow: 0 10px 24px rgba(42, 28, 16, 0.18);
  cursor: pointer;
  transform: rotate(-1.5deg);
}

.polaroid-card:nth-child(even) {
  transform: rotate(1.5deg);
}

.polaroid-card.is-on {
  outline: 3px solid #c4a46a;
  transform: rotate(0deg) scale(1.04);
}

.polaroid-card__frame {
  display: block;
  height: 18rem;
  overflow: hidden;
  background: #efe8dc;
}

.polaroid-card__frame :deep(.template-preview),
.polaroid-card__frame :deep(img) {
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.polaroid-card__name {
  font-family: "Segoe Script", "Bradley Hand", cursive;
  font-size: 1.15rem;
  text-align: center;
}

.polaroid-page__dock {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 1rem;
  margin: 0 -2.5rem;
  padding: 0.7rem 1.25rem;
  background: linear-gradient(180deg, var(--color-wood) 0%, var(--color-wood-dark) 100%);
}

.polaroid-page__note {
  flex: 1 1 auto;
  margin: 0;
  font-family: var(--font-display);
  font-size: 1.15rem;
  font-weight: 700;
}

.polaroid-page__go {
  flex: 0 0 8rem;
  height: 4.5rem;
  border: none;
  border-radius: 12px;
  background: #e4c48a;
  color: #1c140e;
  font-family: var(--font-display);
  font-size: 1.25rem;
  font-weight: 700;
  cursor: pointer;
}

.polaroid-page__go:disabled {
  opacity: 0.4;
  cursor: default;
}
</style>
