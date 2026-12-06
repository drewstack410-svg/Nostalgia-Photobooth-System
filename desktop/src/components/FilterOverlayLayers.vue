<script setup lang="ts">
/**
 * Colour wash + image/video overlay + vignette + grain, stacked
 * in the same order capture bakes them (tone/LUT/glow is on the feed
 * underneath). Isolation on the parent (.camera-feed / .flp-frame) is
 * what keeps mix-blend-mode blending against the photo, not the page.
 */
import { nextTick, ref, watch } from "vue";
import type { OverlayMediaKind } from "@/stores/photobooth";

export type StackedMedia = {
  id: string;
  url: string;
  kind: OverlayMediaKind;
  style: Record<string, string>;
};

const props = defineProps<{
  overlayStyle?: Record<string, string> | null;
  mediaUrl?: string | null;
  mediaKind?: OverlayMediaKind | null;
  mediaStyle?: Record<string, string> | null;
  /** Several overlays, painted bottom to top. Replaces the single media props. */
  medias?: StackedMedia[] | null;
  vignetteStyle?: Record<string, string> | null;
  grainStyle?: Record<string, string> | null;
}>();

const rootEl = ref<HTMLElement | null>(null);
const mediaEl = ref<HTMLImageElement | HTMLVideoElement | null>(null);

function bindMediaEl(el: Element | null) {
  mediaEl.value = el as HTMLImageElement | HTMLVideoElement | null;
}

function mediaElements(): (HTMLImageElement | HTMLVideoElement)[] {
  const root = rootEl.value;
  if (!root) return mediaEl.value ? [mediaEl.value] : [];
  return [
    ...root.querySelectorAll<HTMLImageElement | HTMLVideoElement>(
      "img.filter-stack-media, video.filter-stack-media",
    ),
  ];
}

watch(
  () =>
    [
      props.mediaUrl,
      props.mediaKind,
      ...(props.medias ?? []).map((layer) => layer.url),
    ] as const,
  () => {
    void playOverlayVideo();
  },
  { immediate: true },
);

async function playOverlayVideo() {
  await nextTick();
  const videos = mediaElements().filter(
    (el): el is HTMLVideoElement => el instanceof HTMLVideoElement,
  );
  const single =
    mediaEl.value instanceof HTMLVideoElement ? [mediaEl.value] : [];
  for (const el of videos.length ? videos : single) {
    el.muted = true;
    el.defaultMuted = true;
    el.loop = true;
    el.playsInline = true;
    el.setAttribute("playsinline", "");
    el.setAttribute("webkit-playsinline", "");
    try {
      await el.play();
    } catch {
      const retry = () => {
        el.play().catch(() => {});
      };
      el.addEventListener("canplay", retry, { once: true });
      el.addEventListener("loadeddata", retry, { once: true });
    }
  }
}

defineExpose({ mediaEl, mediaElements });
</script>

<template>
  <div ref="rootEl" class="filter-stack-root">
  <div
    v-if="overlayStyle"
    class="filter-stack-color"
    :style="overlayStyle"
    aria-hidden="true"
  />
  <img
    v-if="!medias?.length && mediaUrl && mediaKind === 'image' && mediaStyle"
    :ref="bindMediaEl"
    class="filter-stack-media"
    :src="mediaUrl"
    :style="mediaStyle"
    alt=""
    aria-hidden="true"
  />
  <video
    v-else-if="!medias?.length && mediaUrl && mediaKind === 'video' && mediaStyle"
    :ref="bindMediaEl"
    class="filter-stack-media"
    :src="mediaUrl"
    :style="mediaStyle"
    autoplay
    muted
    loop
    playsinline
    preload="auto"
    @loadeddata="playOverlayVideo"
    @canplay="playOverlayVideo"
    aria-hidden="true"
  />
  <template v-for="layer in medias" :key="layer.id">
    <img
      v-if="layer.kind === 'image'"
      class="filter-stack-media"
      :src="layer.url"
      :style="layer.style"
      alt=""
      aria-hidden="true"
    />
    <video
      v-else
      class="filter-stack-media"
      :src="layer.url"
      :style="layer.style"
      autoplay
      muted
      loop
      playsinline
      preload="auto"
      @loadeddata="playOverlayVideo"
      @canplay="playOverlayVideo"
      aria-hidden="true"
    />
  </template>
  <div
    v-if="vignetteStyle"
    class="filter-stack-vignette"
    :style="vignetteStyle"
    aria-hidden="true"
  />
  <div
    v-if="grainStyle"
    class="filter-stack-grain"
    :style="grainStyle"
    aria-hidden="true"
  />
  </div>
</template>

<style scoped>
.filter-stack-root {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.filter-stack-color,
.filter-stack-media,
.filter-stack-vignette,
.filter-stack-grain {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 1;
}

.filter-stack-media {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.filter-stack-grain {
  mix-blend-mode: overlay;
  /* The bitmap is 512px and painted at 256px, so display scaling
     shrinks it instead of enlarging each speck into a square.
     The image itself is set from the grain style. */
  background-size: 256px 256px;
  background-repeat: repeat;
  image-rendering: auto;
}
</style>
