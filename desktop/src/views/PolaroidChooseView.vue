<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { usePhotoboothStore } from "@/stores/photobooth";
import { useGalleryEventsStore } from "@/stores/galleryEvents";
import type { Template } from "@/stores/photobooth";
import TemplateLivePreview from "@/components/TemplateLivePreview.vue";
import { screenOrientation } from "@/lib/boothConfig";

const router = useRouter();
const store = usePhotoboothStore();
const events = useGalleryEventsStore();

const selected = ref<number[]>([]);

const template = computed(
  () => store.sessionTemplate ?? store.selectedTemplate,
);

const photos = computed(() => store.capturedPhotos);

/** One pick for each cell on the polaroid sheet. */
function templateCellCount(t: Template | null | undefined) {
  if (!t) return 1;
  if (t.cells?.length) return t.cells.length;
  const rows = t.frameRows ?? 0;
  const cols = t.frameCols ?? 0;
  if (rows > 0 && cols > 0) return rows * cols;
  return Math.max(1, t.photoCount ?? 1);
}

const need = computed(() =>
  Math.min(photos.value.length, templateCellCount(template.value)),
);

const chooseWord = computed(() => {
  const words = [
    "",
    "ONE",
    "TWO",
    "THREE",
    "FOUR",
    "FIVE",
    "SIX",
    "SEVEN",
    "EIGHT",
    "NINE",
    "TEN",
  ];
  return words[need.value] ?? String(need.value);
});

const previewPhotos = computed(() =>
  selected.value.map((i) => photos.value[i]?.dataUrl || ""),
);

const ready = computed(() => selected.value.length === need.value && need.value > 0);

const portrait = computed(() => screenOrientation.value === "portrait");

const gridCols = computed(() => {
  const n = photos.value.length;
  if (n <= 1) return 1;
  if (n <= 4) return 2;
  return 3;
});

function slotLabel(index: number) {
  const n = String(index + 1).padStart(2, "0");
  return selected.value[index] != null ? `${n}: PHOTO LINKED` : `${n}: CHOOSE PHOTO`;
}

function toggle(index: number) {
  const at = selected.value.indexOf(index);
  if (at >= 0) {
    selected.value = selected.value.filter((i) => i !== index);
    return;
  }
  if (selected.value.length >= need.value) return;
  selected.value = [...selected.value, index];
}

function selectionNumber(index: number) {
  const at = selected.value.indexOf(index);
  return at >= 0 ? at + 1 : 0;
}

function printChosen() {
  if (!ready.value) return;
  store.applyPolaroidPick(selected.value);
  router.push("/printing");
}

onMounted(() => {
  if (events.captureBoothMode !== "polaroid" || !template.value) {
    router.replace("/templates");
    return;
  }
  if (store.polaroidPickDone) {
    router.replace("/printing");
    return;
  }
  if (photos.value.length === 0) {
    router.replace("/templates");
  }
});
</script>

<template>
  <div class="choose" :class="{ 'choose--portrait': portrait }">
    <h1 class="choose__title">CHOOSE {{ chooseWord }}</h1>

    <div class="choose__body">
      <div
        class="choose__grid"
        :style="{ gridTemplateColumns: `repeat(${gridCols}, minmax(0, 1fr))` }"
      >
        <button
          v-for="(photo, index) in photos"
          :key="photo.id"
          type="button"
          class="choose__shot"
          :class="{ 'is-on': selectionNumber(index) > 0 }"
          @click="toggle(index)"
        >
          <img :src="photo.dataUrl" alt="" />
          <span v-if="selectionNumber(index)" class="choose__badge">{{
            selectionNumber(index)
          }}</span>
        </button>
      </div>

      <div class="choose__stage">
        <div class="choose__preview">
          <TemplateLivePreview
            v-if="template"
            :template="template"
            :photos="previewPhotos"
            fluid
          />
        </div>
        <div class="choose__links">
          <p v-for="slot in need" :key="slot">{{ slotLabel(slot - 1) }}</p>
        </div>
        <button
          type="button"
          class="choose__print"
          :disabled="!ready"
          @click="printChosen"
        >
          PRINT
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.choose {
  height: 100%;
  width: 100%;
  box-sizing: border-box;
  padding: 1.6rem 2.2rem 1.8rem;
  display: flex;
  flex-direction: column;
  gap: 1rem;
  color: #3d2b1f;
}

.choose__title {
  margin: 0;
  text-align: center;
  font-family: var(--font-display);
  font-size: clamp(1.4rem, 2.4vw, 2rem);
  font-weight: 700;
  letter-spacing: 0.16em;
}

.choose__body {
  flex: 1 1 auto;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 0.92fr) minmax(0, 1.08fr);
  gap: 1.6rem;
  align-items: stretch;
}

.choose__grid {
  min-height: 0;
  display: grid;
  gap: 0.7rem;
  align-content: center;
}

.choose__shot {
  position: relative;
  padding: 0;
  border: 3px solid transparent;
  border-radius: 4px;
  background: #1c140e;
  overflow: hidden;
  cursor: pointer;
  aspect-ratio: 3 / 2;
}

.choose__shot img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.choose__shot.is-on {
  border-color: #c4a46a;
  box-shadow: 0 0 0 2px #f4ead5;
}

.choose__badge {
  position: absolute;
  top: 0.35rem;
  left: 0.35rem;
  min-width: 1.5rem;
  height: 1.5rem;
  padding: 0 0.3rem;
  border-radius: 999px;
  background: #c4a46a;
  color: #1c140e;
  font-family: var(--font-display);
  font-weight: 700;
  line-height: 1.5rem;
}

.choose__stage {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.7rem;
  padding: 1rem 1.1rem 1.1rem;
  border-radius: 8px;
  background: #f7f1e4;
  box-shadow: inset 0 0 0 1px rgba(90, 62, 40, 0.12);
}

.choose__preview {
  flex: 1 1 auto;
  width: 100%;
  min-height: 0;
  container-type: size;
  display: flex;
  align-items: center;
  justify-content: center;
}

.choose__links {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 0.35rem 1.1rem;
}

.choose__links p {
  margin: 0;
  font-family: var(--font-display);
  font-size: 0.78rem;
  letter-spacing: 0.08em;
  color: #6a5344;
}

.choose__print {
  width: min(16rem, 70%);
  height: 3.1rem;
  border: none;
  border-radius: 6px;
  background: #5c5c5c;
  color: #f7f1e4;
  font-family: var(--font-display);
  font-size: 1.15rem;
  font-weight: 700;
  letter-spacing: 0.14em;
  cursor: pointer;
}

.choose__print:disabled {
  opacity: 0.4;
  cursor: default;
}

.choose--portrait .choose__body {
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: minmax(0, 0.9fr) minmax(0, 1.1fr);
}

.choose--portrait .choose__shot {
  aspect-ratio: 3 / 2;
}
</style>
