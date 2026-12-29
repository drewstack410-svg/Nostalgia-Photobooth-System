<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import {
  boothCloud,
  initializeBoothCloud,
} from "@/services/boothCloud";
import {
  getUploadQueueStatus,
  onUploadQueueChange,
} from "@/services/uploadQueue";

const queue = ref(getUploadQueueStatus());
let unsubscribe: (() => void) | null = null;

const visible = computed(
  () =>
    boothCloud.value.initializing ||
    boothCloud.value.initialized ||
    Boolean(boothCloud.value.error),
);

const title = computed(() => {
  if (boothCloud.value.initializing) return "Initializing booth";
  if (!boothCloud.value.initialized) return "Booth setup needed";
  return boothCloud.value.name || "Booth uploads";
});

const detail = computed(() => {
  if (boothCloud.value.initializing) return "Creating this booth in Firebase";
  if (!boothCloud.value.initialized) {
    return boothCloud.value.error || "Could not reach the server";
  }
  return queue.value.message;
});

const progress = computed(() => {
  if (!boothCloud.value.initialized) return boothCloud.value.initializing ? 18 : 0;
  return queue.value.progress;
});

const tone = computed(() => {
  if (!boothCloud.value.initialized && boothCloud.value.error) return "error";
  return queue.value.status;
});

const tooltip = computed(() =>
  detail.value ? `${title.value} — ${detail.value} (${progress.value}%)` : `${title.value} (${progress.value}%)`,
);

function handleClick() {
  if (!boothCloud.value.initialized && !boothCloud.value.initializing) {
    void initializeBoothCloud().then(() => {
      queue.value = getUploadQueueStatus();
    });
  }
}

onMounted(() => {
  queue.value = getUploadQueueStatus();
  unsubscribe = onUploadQueueChange(() => {
    queue.value = getUploadQueueStatus();
  });
});

onUnmounted(() => {
  unsubscribe?.();
  unsubscribe = null;
});
</script>

<template>
  <button
    v-if="visible"
    type="button"
    class="upload-status-chip"
    :class="`upload-status-chip--${tone}`"
    :title="tooltip"
    aria-live="polite"
    @click="handleClick"
  >
    <span class="upload-status-chip__dot" aria-hidden="true" />
    <span class="upload-status-chip__body">
      <span class="upload-status-chip__top">
        <strong class="upload-status-chip__title">{{ title }}</strong>
        <span class="upload-status-chip__pct">{{ progress }}%</span>
      </span>
      <span v-if="detail" class="upload-status-chip__detail">{{ detail }}</span>
      <span class="upload-status-chip__track" aria-hidden="true">
        <span
          class="upload-status-chip__fill"
          :style="{ width: `${progress}%` }"
        />
      </span>
    </span>
  </button>
</template>

<style scoped>
.upload-status-chip {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 15.5rem;
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  padding: 0.3rem 0.65rem;
  border: 1px solid rgba(139, 98, 56, 0.35);
  border-radius: 10px;
  background: rgba(61, 43, 31, 0.08);
  color: var(--color-brown-dark, #3d2b1f);
  text-align: left;
  cursor: pointer;
  transition: background 0.15s ease;
}

.upload-status-chip:hover {
  background: rgba(61, 43, 31, 0.14);
}

.upload-status-chip--error,
.upload-status-chip--failed {
  border-color: rgba(178, 59, 59, 0.42);
  background: rgba(178, 59, 59, 0.09);
}

.upload-status-chip--done {
  border-color: rgba(79, 122, 58, 0.4);
  background: rgba(79, 122, 58, 0.08);
}

.upload-status-chip__dot {
  flex: 0 0 auto;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #c9a227;
}

.upload-status-chip--error .upload-status-chip__dot,
.upload-status-chip--failed .upload-status-chip__dot {
  background: #b23b3b;
}

.upload-status-chip--done .upload-status-chip__dot {
  background: #4f7a3a;
}

.upload-status-chip__body {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.upload-status-chip__top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.4rem;
  line-height: 1.15;
}

.upload-status-chip__title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--font-display), Georgia, serif;
  font-size: 0.78rem;
  font-weight: 700;
}

.upload-status-chip__pct {
  flex: 0 0 auto;
  font-family: var(--font-body), sans-serif;
  font-size: 0.72rem;
  font-weight: 700;
  color: var(--color-brown, #6e4e35);
}

.upload-status-chip__detail {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--font-body), sans-serif;
  font-size: 0.72rem;
  line-height: 1.15;
  color: var(--color-brown, #6e4e35);
}

.upload-status-chip__track {
  display: block;
  height: 4px;
  overflow: hidden;
  border-radius: 999px;
  background: rgba(61, 43, 31, 0.14);
}

.upload-status-chip__fill {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, #c9a227, #dbb84d);
  transition: width 0.25s ease;
}

.upload-status-chip--error .upload-status-chip__fill,
.upload-status-chip--failed .upload-status-chip__fill {
  background: linear-gradient(90deg, #b23b3b, #d36a6a);
}

.upload-status-chip--done .upload-status-chip__fill {
  background: linear-gradient(90deg, #6f8f4e, #9bb56d);
}

@media (max-width: 640px) {
  .upload-status-chip {
    max-width: 9rem;
  }

  .upload-status-chip__detail {
    display: none;
  }
}
</style>
