<script setup lang="ts">
import { computed, defineAsyncComponent } from "vue";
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
const polaroid = computed(() => events.captureBoothMode === "polaroid");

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
  <PolaroidTitleScreen v-if="page === 'title' && polaroid" />
  <TitleScreen v-else-if="page === 'title'" />
  <PolaroidTemplatePage v-else-if="page === 'templates' && polaroid" />
  <TemplateSelect v-else-if="page === 'templates'" />
  <PolaroidPaymentView v-else-if="page === 'payment' && polaroid" />
  <BillAcceptorView v-else-if="page === 'payment'" />
  <PolaroidCameraView v-else-if="page === 'camera' && polaroid" />
  <CameraView v-else-if="page === 'camera'" />
  <PolaroidPrintingView v-else-if="page === 'printing' && polaroid" />
  <PrintingView v-else-if="page === 'printing'" />
  <PolaroidQRScanView v-else-if="page === 'qr' && polaroid" />
  <QRScanView v-else-if="page === 'qr'" />
</template>
