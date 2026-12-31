<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { usePhotoboothStore } from "@/stores/photobooth";
import { useGalleryEventsStore } from "@/stores/galleryEvents";
import type { Template } from "@/stores/photobooth";
import TemplateLivePreview from "@/components/TemplateLivePreview.vue";
import KioskDecor from "@/components/KioskDecor.vue";
import { useKioskScreen } from "@/composables/useKioskScreen";
import { screenOrientation } from "@/lib/boothConfig";

const router = useRouter();
const store = usePhotoboothStore();
const events = useGalleryEventsStore();
const { laidOut, boxStyle, textOf, textStyle, buttonLabel, buttonLook, buttonArt } =
  useKioskScreen("polaroidChoose");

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

const chooseTitle = computed(() => `CHOOSE ${need.value} PHOTO`);

const titleLabel = computed(() => {
  if (!laidOut.value) return chooseTitle.value;
  const saved = textOf("title").content.trim();
  if (!saved || /^CHOOSE\b/i.test(saved)) return chooseTitle.value;
  return saved;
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

function toggle(index: number) {
  const at = selected.value.indexOf(index);
  if (at >= 0) {
    selected.value = selected.value.filter((i) => i !== index);
    return;
  }
  if (selected.value.length >= need.value) return;
  selected.value = [...selected.value, index];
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
  <div
    class="choose"
    :class="{ 'choose--portrait': portrait, 'kiosk-laid-out': laidOut }"
  >
    <KioskDecor screen-id="polaroidChoose" />
    <div
      class="choose__grid"
      :style="{
        gridTemplateColumns: `repeat(${gridCols}, minmax(0, 1fr))`,
        ...(laidOut ? boxStyle('grid') : {}),
      }"
    >
      <button
        v-for="(photo, index) in photos"
        :key="photo.id"
        type="button"
        class="choose__shot"
        :class="{ 'is-on': selected.includes(index) }"
        :aria-pressed="selected.includes(index)"
        @click="toggle(index)"
      >
        <img :src="photo.dataUrl" alt="" />
      </button>
    </div>

    <h1
      class="choose__title"
      :style="laidOut ? { ...boxStyle('title'), ...textStyle('title') } : undefined"
    >
      {{ titleLabel }}
    </h1>

    <div class="choose__stage" :style="laidOut ? boxStyle('preview') : undefined">
      <div class="choose__preview">
        <TemplateLivePreview
          v-if="template"
          :template="template"
          :photos="previewPhotos"
          fluid
        />
      </div>
    </div>

    <button
      type="button"
      class="choose__print"
      :disabled="!ready"
      :style="laidOut ? buttonLook('printBtn') : undefined"
      @click="printChosen"
    >
      <img
        v-if="laidOut && buttonArt('printBtn')"
        :src="buttonArt('printBtn')"
        alt=""
        class="kiosk-btn-art"
      />
      <template v-else>{{ laidOut ? buttonLabel("printBtn", "PRINT") : "PRINT" }}</template>
    </button>
  </div>
</template>

<style scoped>
.choose {
  position: relative;
  height: 100%;
  width: 100%;
  box-sizing: border-box;
  padding: 1.5rem 2rem 1.6rem;
  display: grid;
  grid-template-columns: minmax(0, 0.9fr) minmax(0, 1fr);
  grid-template-rows: auto minmax(0, 1fr) auto;
  grid-template-areas:
    "grid title"
    "grid preview"
    "grid print";
  column-gap: 1.4rem;
  row-gap: 0.7rem;
  align-items: center;
  background: #000;
  color: #fff;
}

.choose.kiosk-laid-out {
  display: block;
  padding: 0;
}

.choose.kiosk-laid-out .choose__title,
.choose.kiosk-laid-out .choose__grid,
.choose.kiosk-laid-out .choose__stage,
.choose.kiosk-laid-out .choose__print {
  position: absolute;
}

.choose__title {
  grid-area: title;
  margin: 0;
  text-align: center;
  font-family: Arial, Helvetica, "Segoe UI", sans-serif;
  font-size: clamp(1.35rem, 2.2vw, 2rem);
  font-weight: 700;
  letter-spacing: 0.08em;
  color: #fff;
  z-index: 2;
}

.choose__grid {
  grid-area: grid;
  min-height: 0;
  height: 100%;
  display: grid;
  gap: 0.55rem;
  grid-auto-rows: minmax(0, 1fr);
  align-content: stretch;
  z-index: 2;
}

.choose__shot {
  position: relative;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: #111;
  overflow: hidden;
  cursor: pointer;
  min-width: 0;
  min-height: 0;
  height: 100%;
}

.choose__shot img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  transition: filter 0.18s ease;
}

/* Picked shots go dark, so the ones still on offer stay bright. */
.choose__shot.is-on img {
  filter: brightness(0.34);
}

.choose__stage {
  grid-area: preview;
  min-width: 0;
  min-height: 0;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  z-index: 2;
}

.choose__preview {
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  container-type: size;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}

.choose__preview :deep(.tlp--fluid) {
  min-width: 0;
  min-height: 0;
  max-width: 100%;
  max-height: 100%;
}

.choose__print {
  grid-area: print;
  justify-self: center;
  min-width: 7.4rem;
  min-height: 2.7rem;
  padding: 0.45rem 1.15rem;
  border: 2px solid var(--btn-bezel-from, #fff);
  border-radius: var(--btn-radius, 2px);
  background: var(--btn-face-from, #000);
  color: var(--btn-label-color, #fff);
  font-family: Arial, Helvetica, "Segoe UI", sans-serif;
  font-size: var(--btn-font-size, 1.25rem);
  font-weight: 700;
  letter-spacing: 0.08em;
  cursor: pointer;
  z-index: 2;
}

.choose.kiosk-laid-out .choose__print {
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
}

.choose__print:has(.kiosk-btn-art) {
  border: none;
  background: transparent;
  padding: 0;
  box-shadow: none;
}

.choose__print:disabled {
  opacity: 0.45;
  cursor: default;
}

.choose--portrait {
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto minmax(0, 0.9fr) minmax(0, 1fr) auto;
  grid-template-areas:
    "title"
    "grid"
    "preview"
    "print";
  padding: 1.1rem 1rem 1.2rem;
}
</style>
