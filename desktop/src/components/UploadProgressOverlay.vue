<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import {
  boothCloud,
  initializeBoothCloud,
} from "@/services/boothCloud";
import {
  getUploadQueueStatus,
  onUploadQueueChange,
} from "@/services/uploadQueue";

const queue = ref(getUploadQueueStatus());
const dismissed = ref(false);
watch([() => queue.value.currentSessionId, () => boothCloud.value.error, () => queue.value.status],
  ([id, error, status], [previousId]) => {
    if ((id && id !== previousId) || error || status === "failed") dismissed.value = false;
  },
);
let unsubscribe: (() => void) | null = null;
let retryTimer: ReturnType<typeof setInterval> | null = null;

const visible = computed(
  () => boothCloud.value.initializing || boothCloud.value.initialized || Boolean(boothCloud.value.error),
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

onMounted(() => {
  queue.value = getUploadQueueStatus();
  unsubscribe = onUploadQueueChange(() => {
    queue.value = getUploadQueueStatus();
  });
  void initializeBoothCloud().then(() => {
    queue.value = getUploadQueueStatus();
  });
  retryTimer = setInterval(() => {
    if (!boothCloud.value.initialized && !boothCloud.value.initializing) {
      void initializeBoothCloud();
    }
  }, 15000);
});

onUnmounted(() => {
  unsubscribe?.();
  unsubscribe = null;
  if (retryTimer) clearInterval(retryTimer);
  retryTimer = null;
});
</script>

<template>
  <aside
    v-if="visible && !dismissed"
    class="upload-progress"
    :class="`upload-progress--${tone}`"
    aria-live="polite"
  >
    <div class="upload-progress__head">
      <strong>{{ title }}</strong>
      <span>{{ progress }}%</span>
      <button
        type="button"
        class="upload-progress__close"
        aria-label="Dismiss upload status"
        @click.stop="dismissed = true"
      >×</button>
    </div>
    <p>{{ detail }}</p>
    <div class="upload-progress__track" aria-hidden="true">
      <div class="upload-progress__fill" :style="{ width: `${progress}%` }" />
    </div>
  </aside>
</template>

<style scoped>
.upload-progress {
  position: fixed;
  right: 18px;
  bottom: 18px;
  z-index: 80;
  width: min(320px, calc(100vw - 36px));
  padding: 12px 14px 13px;
  border-radius: 12px;
  background: rgba(45, 31, 20, 0.92);
  color: #fbf2de;
  box-shadow: 0 10px 28px rgba(45, 31, 20, 0.28);
  pointer-events: none;
}

.upload-progress__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-family: var(--font-display), Georgia, serif;
}

.upload-progress__head strong {
  flex: 1;
  overflow-wrap: anywhere;
  font-size: 0.98rem;
  font-weight: 600;
}

.upload-progress__close {
  pointer-events: auto;
  flex: 0 0 40px;
  height: 40px;
  margin: -6px -6px -6px 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: inherit;
  font: 24px/1 sans-serif;
  cursor: pointer;
}

.upload-progress__close:hover,
.upload-progress__close:focus-visible {
  background: rgba(255, 255, 255, 0.16);
}

.upload-progress__head span {
  font-size: 0.85rem;
  color: #dbb84d;
}

.upload-progress p {
  margin: 4px 0 8px;
  font-size: 0.86rem;
  line-height: 1.3;
  color: rgba(251, 242, 222, 0.86);
}

.upload-progress__track {
  height: 8px;
  overflow: hidden;
  border-radius: 999px;
  background: rgba(251, 242, 222, 0.16);
}

.upload-progress__fill {
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, #c9a227, #dbb84d);
  transition: width 0.25s ease;
}

.upload-progress--failed .upload-progress__fill,
.upload-progress--error .upload-progress__fill {
  background: linear-gradient(90deg, #b23b3b, #d36a6a);
}

.upload-progress--done .upload-progress__fill {
  background: linear-gradient(90deg, #6f8f4e, #9bb56d);
}
</style>
