<script setup lang="ts">
import { computed, defineAsyncComponent } from "vue";
import { useRoute } from "vue-router";
import { useGalleryEventsStore } from "@/stores/galleryEvents";
import TitleScreen from "@/views/TitleScreen.vue";

const props = defineProps<{
  page:
    | "title"
    | "templates"
    | "payment"
    | "camera"
    | "printing"
    | "qr";
}>();
const page = computed(() => props.page);

const events = useGalleryEventsStore();
// A gallery reprint names the booth its sitting came from. Read once, so
// leaving the page doesn't swap the screen while it fades.
const reprintBooth = useRoute().query.booth;
const polaroid = computed(() =>
  reprintBooth
    ? reprintBooth === "polaroid"
    : events.captureBoothMode === "polaroid",
);
const newspaper = computed(() =>
  reprintBooth
    ? reprintBooth === "newspaper"
    : events.captureBoothMode === "newspaper",
);

const PolaroidTitleScreen = defineAsyncComponent(
  () => import("@/views/polaroid/PolaroidTitleScreen.vue"),
);
const TemplateSelect = defineAsyncComponent(
  () => import("@/views/TemplateSelect.vue"),
);
const PolaroidTemplatePage = defineAsyncComponent(
  () => import("@/views/polaroid/PolaroidTemplatePage.vue"),
);
const BillAcceptorView = defineAsyncComponent(
  () => import("@/views/BillAcceptorView.vue"),
);
const PolaroidPaymentView = defineAsyncComponent(
  () => import("@/views/polaroid/PolaroidPaymentView.vue"),
);
const CameraView = defineAsyncComponent(() => import("@/views/CameraView.vue"));
const PolaroidCameraView = defineAsyncComponent(
  () => import("@/views/polaroid/PolaroidCameraView.vue"),
);
const PrintingView = defineAsyncComponent(
  () => import("@/views/PrintingView.vue"),
);
const PolaroidPrintingView = defineAsyncComponent(
  () => import("@/views/polaroid/PolaroidPrintingView.vue"),
);
const QRScanView = defineAsyncComponent(() => import("@/views/QRScanView.vue"));
const PolaroidQRScanView = defineAsyncComponent(
  () => import("@/views/polaroid/PolaroidQRScanView.vue"),
);
</script>

<template>
  <div class="booth-flow-page">
    <PolaroidTitleScreen v-if="page === 'title' && polaroid" />
    <TitleScreen v-else-if="page === 'title'" />
    <PolaroidTemplatePage v-else-if="page === 'templates' && polaroid" />
    <TemplateSelect
      v-else-if="page === 'templates'"
      :screen-id="newspaper ? 'newspaperTemplates' : 'templates'"
    />
    <PolaroidPaymentView v-else-if="page === 'payment' && polaroid" />
    <BillAcceptorView
      v-else-if="page === 'payment'"
      :screen-id="newspaper ? 'newspaperPayment' : 'payment'"
    />
    <PolaroidCameraView v-else-if="page === 'camera' && polaroid" />
    <CameraView v-else-if="page === 'camera'" />
    <PolaroidPrintingView v-else-if="page === 'printing' && polaroid" />
    <PrintingView
      v-else-if="page === 'printing'"
      :screen-id="newspaper ? 'newspaperPrinting' : 'printing'"
    />
    <PolaroidQRScanView v-else-if="page === 'qr' && polaroid" />
    <QRScanView
      v-else-if="page === 'qr'"
      :screen-id="newspaper ? 'newspaperQr' : 'qr'"
    />
  </div>
</template>

<style scoped>
/* One element root, so the page fade has something to animate while the
   lazily loaded screen arrives. */
.booth-flow-page {
  height: 100%;
  width: 100%;
}
</style>
