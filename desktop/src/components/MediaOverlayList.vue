<script setup lang="ts">
/**
 * Shared list for filter and layout media overlays: preview, name,
 * blend, opacity, and the trash actions. Parents own the files.
 */
import type { BlendMode, OverlayMediaKind } from "@/stores/photobooth";
import { BLEND_MODES } from "@/stores/photobooth";

export type MediaOverlayRow = {
  id: string;
  name: string;
  blendMode: BlendMode;
  opacity: number;
  kind: OverlayMediaKind;
  previewUrl?: string | null;
};

export type MediaOverlayPatch = {
  name?: string;
  blendMode?: BlendMode;
  opacity?: number;
};

defineProps<{
  title: string;
  rows: MediaOverlayRow[];
  /** Section heading inside a filter card, or a form label on a layout. */
  variant?: "section" | "field";
}>();

const emit = defineEmits<{
  update: [id: string, patch: MediaOverlayPatch];
  delete: [row: MediaOverlayRow];
  "delete-all": [];
  "video-error": [];
}>();

function percent(opacity: number) {
  return Math.round(opacity * 100);
}

function onNameChange(row: MediaOverlayRow, event: Event) {
  emit("update", row.id, { name: (event.target as HTMLInputElement).value });
}

function onBlendChange(row: MediaOverlayRow, event: Event) {
  emit("update", row.id, {
    blendMode: (event.target as HTMLSelectElement).value as BlendMode,
  });
}

function onOpacityInput(row: MediaOverlayRow, event: Event) {
  emit("update", row.id, {
    opacity: Number((event.target as HTMLInputElement).value) / 100,
  });
}

function onOpacityCommit(row: MediaOverlayRow, event: Event) {
  const n = Number((event.target as HTMLInputElement).value);
  if (!Number.isFinite(n)) return;
  emit("update", row.id, { opacity: Math.min(100, Math.max(0, Math.round(n))) / 100 });
}
</script>

<template>
  <div class="mol" :class="variant === 'field' ? 'mol--field' : 'mol--section'">
    <div class="mol-heading">
      <component :is="variant === 'field' ? 'span' : 'h3'" class="mol-title">
        {{ title }}
      </component>
      <button
        v-if="rows.length > 1"
        type="button"
        class="mol-delete"
        title="Delete all overlays"
        aria-label="Delete all overlays"
        @click="emit('delete-all')"
      >
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M4 7h16" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
          <path d="M9 7V5h6v2" stroke="currentColor" stroke-width="2" stroke-linejoin="round" />
          <path d="M8 7l.8 13h6.4L16 7" stroke="currentColor" stroke-width="2" stroke-linejoin="round" />
          <path d="M10 11v6M14 11v6" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
        </svg>
      </button>
    </div>

    <div v-for="row in rows" :key="row.id" class="mol-item">
      <div class="mol-head">
        <video
          v-if="row.kind === 'video' && row.previewUrl"
          :src="row.previewUrl"
          class="mol-thumb"
          muted
          loop
          autoplay
          playsinline
          @error="emit('video-error')"
        />
        <img
          v-else-if="row.previewUrl"
          :src="row.previewUrl"
          alt=""
          class="mol-thumb"
        />
        <span v-else class="mol-thumb mol-thumb--empty">
          {{ row.kind === "video" ? "MOV" : "IMG" }}
        </span>
        <input
          type="text"
          class="mol-name"
          :value="row.name"
          aria-label="Overlay name"
          @change="onNameChange(row, $event)"
          @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
        />
        <button
          type="button"
          class="mol-delete"
          title="Delete overlay"
          aria-label="Delete overlay"
          @click.stop="emit('delete', row)"
        >
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M4 7h16" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
            <path d="M9 7V5h6v2" stroke="currentColor" stroke-width="2" stroke-linejoin="round" />
            <path d="M8 7l.8 13h6.4L16 7" stroke="currentColor" stroke-width="2" stroke-linejoin="round" />
            <path d="M10 11v6M14 11v6" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
          </svg>
        </button>
      </div>
      <label class="mol-blend">
        <span>Blend</span>
        <select
          class="mol-blend-select"
          :value="row.blendMode"
          aria-label="Media overlay blend mode"
          @change="onBlendChange(row, $event)"
        >
          <option v-for="mode in BLEND_MODES" :key="mode.value" :value="mode.value">
            {{ mode.label }}
          </option>
        </select>
      </label>
      <label class="mol-opacity">
        <span>Opacity</span>
        <input
          type="range"
          min="0"
          max="100"
          step="1"
          :value="percent(row.opacity)"
          :style="{ '--range-pct': `${percent(row.opacity)}%` }"
          aria-label="Media overlay opacity"
          @input="onOpacityInput(row, $event)"
        />
        <input
          type="number"
          class="mol-opacity-value"
          min="0"
          max="100"
          step="1"
          :value="percent(row.opacity)"
          aria-label="Media overlay opacity value"
          @change="onOpacityCommit(row, $event)"
          @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
        />
      </label>
    </div>
  </div>
</template>

<style scoped>
.mol {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
}

.mol-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}

.mol-title {
  margin: 0;
  font-family: var(--font-display);
  color: var(--color-brown-dark);
}

.mol--section .mol-title {
  font-size: 0.85rem;
  font-weight: 700;
}

.mol--field .mol-title {
  font-size: 0.88rem;
  font-weight: 600;
}

.mol-delete {
  flex: 0 0 auto;
  width: 28px;
  height: 28px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--color-brown-light);
  cursor: pointer;
}

.mol-delete svg {
  width: 16px;
  height: 16px;
}

.mol-delete:hover {
  background: rgba(229, 62, 62, 0.15);
  color: #c53030;
}

.mol-item {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
  padding: 0.55rem;
  border: 1px solid var(--color-brown-dark);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.35);
}

.mol-head {
  display: flex;
  align-items: center;
  gap: 0.45rem;
}

.mol-thumb {
  width: 42px;
  height: 42px;
  object-fit: cover;
  border-radius: 6px;
  flex: 0 0 auto;
  background: rgba(0, 0, 0, 0.08);
}

.mol-thumb--empty {
  display: grid;
  place-items: center;
  font-size: 0.65rem;
  font-weight: 700;
}

.mol-name {
  width: 100%;
  min-width: 0;
  padding: 0.35rem 0.6rem;
  font-family: var(--font-body);
  font-size: 0.88rem;
  border: 1px solid var(--color-brown-light);
  border-radius: 6px;
  background: var(--color-bg);
  color: var(--color-brown-dark);
}

.mol-name:focus {
  outline: 2px solid var(--color-gold);
  outline-offset: 2px;
}

.mol-blend {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  font-size: 0.8rem;
  font-weight: 600;
  color: var(--color-brown-dark);
}

.mol-blend-select {
  width: 100%;
  padding: 4px 6px;
  border: 1px solid var(--color-cream-dark);
  border-radius: 6px;
  background: #fff;
  font-size: 0.85rem;
}

.mol-opacity {
  display: grid;
  grid-template-columns: 5.6rem 1fr 3.6rem;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--color-brown-dark);
}

.mol-opacity input[type="range"] {
  width: 100%;
}

.mol-opacity-value {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  padding: 0.2rem 0.25rem;
  border: 1px solid color-mix(in srgb, var(--color-brown) 35%, transparent);
  border-radius: 4px;
  background: #fff;
  color: var(--color-brown-dark);
  font: inherit;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  text-align: right;
  -moz-appearance: textfield;
}

.mol-opacity-value::-webkit-outer-spin-button,
.mol-opacity-value::-webkit-inner-spin-button {
  -webkit-appearance: none;
  margin: 0;
}

.mol-opacity-value:focus {
  outline: 2px solid color-mix(in srgb, var(--color-brown) 45%, transparent);
  outline-offset: 1px;
}
</style>
