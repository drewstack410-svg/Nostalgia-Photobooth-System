<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import type { Template } from "@/stores/photobooth";
import { usePhotoboothStore } from "@/stores/photobooth";
import { usePaymentStore } from "@/stores/payment";
import { useDashboardStore } from "@/stores/dashboard";
import { useVoucherStore, voucherLabel } from "@/stores/vouchers";
import { createBillAcceptorAdapter, type BillAcceptorAdapter } from "@/services/billAcceptor";
import TemplateLivePreview from "@/components/TemplateLivePreview.vue";
import GuestEmailField from "@/components/GuestEmailField.vue";
import { screenOrientation } from "@/lib/boothConfig";
import { useKioskScreen } from "@/composables/useKioskScreen";

const props = defineProps<{
  templates: Template[];
  modelValue: number;
  mirror: boolean;
}>();

const emit = defineEmits<{
  "update:modelValue": [index: number];
}>();

const router = useRouter();
const store = usePhotoboothStore();
const paymentStore = usePaymentStore();
const dashboardStore = useDashboardStore();
const voucherStore = useVoucherStore();
const { laidOut, boxStyle, textOf, textStyle, buttonLabel, buttonLook, carouselAnimation } =
  useKioskScreen("polaroidTemplates");
const carouselMotion = computed(() => carouselAnimation("fade"));
const heroShift = ref(0);
const portrait = computed(() => screenOrientation.value === "portrait");

const SWIPE_START_PX = 8;
const SWIPE_COMMIT_PX = 48;

const current = computed(() => props.templates[props.modelValue]);
const hasMany = computed(() => props.templates.length > 1);

const heroDragging = ref(false);
const heroSettling = ref(false);
const heroDrag = ref(0);
const heroOpacity = ref(1);
let heroStartX = 0;
let heroStartY = 0;
let heroAxis: "h" | "v" | null = null;
let heroDir: -1 | 0 | 1 = 0;
let heroToken = 0;
let heroEntering = false;
let heroTimer = 0;
let suppressHeroClick = false;
let stopped = false;

function step(delta: number) {
  const n = props.templates.length;
  if (n < 2) return;
  emit("update:modelValue", (props.modelValue + delta + n) % n);
}

function nudge(direction: -1 | 1) {
  if (!hasMany.value || heroDragging.value || heroSettling.value || heroEntering) return;
  beginHero(direction === 1 ? -1 : 1);
}

const heroStyle = computed(() => {
  if (carouselMotion.value === "slide") {
    const x = heroDragging.value ? heroDrag.value : heroShift.value;
    return { transform: `translate3d(${x}px, 0, 0)` };
  }
  if (carouselMotion.value === "none") return { opacity: 1 };
  if (heroDragging.value) {
    const fade = Math.min(1, Math.abs(heroDrag.value) / 140);
    return { opacity: 1 - fade * 0.85 };
  }
  return { opacity: heroOpacity.value };
});

function clearHeroTimer() {
  if (!heroTimer) return;
  window.clearTimeout(heroTimer);
  heroTimer = 0;
}

function detachHeroListeners() {
  window.removeEventListener("pointermove", onHeroPointerMove);
  window.removeEventListener("pointerup", onHeroPointerUp);
  window.removeEventListener("pointercancel", onHeroPointerCancel);
}

function finishHero(token: number) {
  if (token !== heroToken || stopped) return;
  const dir = heroDir;
  heroDir = 0;
  heroDrag.value = 0;
  if (dir < 0) step(1);
  else if (dir > 0) step(-1);
  heroEntering = dir !== 0;
  heroOpacity.value = 1;
  clearHeroTimer();
  heroTimer = window.setTimeout(() => {
    if (token !== heroToken) return;
    heroEntering = false;
    heroSettling.value = false;
  }, 280);
}

function beginHero(dir: -1 | 0 | 1) {
  if (carouselMotion.value === "none") {
    if (dir < 0) step(1);
    else if (dir > 0) step(-1);
    heroDrag.value = 0;
    heroShift.value = 0;
    heroOpacity.value = 1;
    heroSettling.value = false;
    return;
  }
  const token = ++heroToken;
  heroDir = dir;
  heroDragging.value = false;
  heroSettling.value = true;
  heroEntering = false;
  if (carouselMotion.value === "slide") {
    heroOpacity.value = 1;
    heroShift.value = dir < 0 ? -140 : dir > 0 ? 140 : 0;
    clearHeroTimer();
    heroTimer = window.setTimeout(() => {
      if (token !== heroToken || stopped) return;
      if (dir < 0) step(1);
      else if (dir > 0) step(-1);
      heroDir = 0;
      heroDrag.value = 0;
      heroShift.value = 0;
      heroSettling.value = false;
    }, dir === 0 ? 180 : 280);
    return;
  }
  heroShift.value = 0;
  heroOpacity.value = dir === 0 ? 1 : 0;
  clearHeroTimer();
  heroTimer = window.setTimeout(() => finishHero(token), 280);
}

function onHeroPointerDown(e: PointerEvent) {
  if (!hasMany.value || e.button !== 0) return;
  if (heroSettling.value) {
    heroToken += 1;
    clearHeroTimer();
    heroSettling.value = false;
    heroEntering = false;
    heroOpacity.value = 1;
    heroDrag.value = 0;
    heroDir = 0;
  }
  heroStartX = e.clientX;
  heroStartY = e.clientY;
  heroAxis = null;
  heroDragging.value = true;
  heroDrag.value = 0;
  window.addEventListener("pointermove", onHeroPointerMove);
  window.addEventListener("pointerup", onHeroPointerUp);
  window.addEventListener("pointercancel", onHeroPointerCancel);
}

function onHeroPointerMove(e: PointerEvent) {
  if (!heroDragging.value) return;
  const dx = e.clientX - heroStartX;
  const dy = e.clientY - heroStartY;
  if (!heroAxis) {
    if (Math.abs(dx) < SWIPE_START_PX && Math.abs(dy) < SWIPE_START_PX) return;
    heroAxis = Math.abs(dx) >= Math.abs(dy) ? "h" : "v";
  }
  if (heroAxis !== "h") return;
  heroDrag.value = dx;
}

function onHeroPointerUp(e: PointerEvent) {
  if (!heroDragging.value) return;
  detachHeroListeners();
  const dx = e.clientX - heroStartX;
  const swiped = heroAxis === "h" && Math.abs(dx) >= SWIPE_COMMIT_PX;
  heroAxis = null;
  heroDragging.value = false;
  if (!swiped) {
    if (heroDrag.value !== 0) beginHero(0);
    return;
  }
  suppressHeroClick = true;
  beginHero(dx < 0 ? -1 : 1);
}

function onHeroPointerCancel() {
  if (!heroDragging.value) return;
  detachHeroListeners();
  const x = heroDrag.value;
  heroAxis = null;
  heroDragging.value = false;
  if (x !== 0) beginHero(0);
  else heroDrag.value = 0;
}

function onHeroClickCapture(e: MouseEvent) {
  if (!suppressHeroClick) return;
  suppressHeroClick = false;
  e.preventDefault();
  e.stopPropagation();
}

let lastUBypassAt = 0;
let unsubscribeUHotkey: (() => void) | null = null;

function isUKeyEvent(e: KeyboardEvent) {
  return (
    e.key === "u" ||
    e.key === "U" ||
    e.code === "KeyU" ||
    e.keyCode === 85 ||
    e.which === 85
  );
}

function takeCashPayment() {
  if (stopped) return;
  const now = Date.now();
  if (now - lastUBypassAt < 400) return;
  lastUBypassAt = now;
  if (!store.paymentEnabled || paymentStore.isPaid) return;
  const credit = Math.max(paymentStore.remaining, paymentStore.amountRequired, 1);
  paymentStore.addCredit(credit);
  paymentStore.markCashPayment();
}

function onBypassKey(e: KeyboardEvent) {
  if (!isUKeyEvent(e)) return;
  const target = e.target;
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  ) {
    return;
  }
  e.preventDefault();
  e.stopPropagation();
  takeCashPayment();
}

const paymentQrSrc = computed(() => store.paymentQrUrl);
const canShoot = computed(
  () => paymentStore.hasGuestEmail && (!store.paymentEnabled || paymentStore.isPaid || paymentStore.paidForSession),
);
const voucherCode = ref("");
const voucherMessage = ref("");
let billAcceptor: BillAcceptorAdapter | null = null;

function templatePrice(id: string | undefined): number | undefined {
  const configured = id ? dashboardStore.priceByTemplateId[id] : undefined;
  return typeof configured === "number" && configured > 0 ? configured : undefined;
}

function armSale() {
  if (!store.paymentEnabled) return;
  const template = props.templates[props.modelValue];
  paymentStore.beginSession(templatePrice(template?.id));
  voucherCode.value = "";
  voucherMessage.value = "";
  void window.electronAPI?.notifyPaymentSession?.({
    phase: "begin",
    required: paymentStore.amountRequired,
    templateId: template?.id ?? null,
  });
}

function publishDue(due: number) {
  const templateId = props.templates[props.modelValue]?.id ?? null;
  if (due <= 0 || paymentStore.amountReceived >= due) {
    void window.electronAPI?.notifyPaymentSession?.({ phase: "reset" });
  } else {
    void window.electronAPI?.notifyPaymentSession?.({
      phase: "begin",
      required: due,
      templateId,
    });
  }
  paymentStore.setDue(due);
}

function applyVoucherCode() {
  const result = voucherStore.quote(voucherCode.value, paymentStore.listPrice);
  if (!result.ok) {
    voucherMessage.value = result.message;
    return;
  }
  voucherMessage.value = "";
  paymentStore.setAppliedVoucher({
    id: result.voucher.id,
    code: result.voucher.code,
    label: voucherLabel(result.voucher, paymentStore.currency),
  });
  voucherCode.value = "";
  publishDue(result.due);
}

function clearVoucher() {
  paymentStore.setAppliedVoucher(null);
  voucherMessage.value = "";
  publishDue(paymentStore.listPrice);
}

watch(
  () => [props.templates[props.modelValue]?.id, store.paymentEnabled] as const,
  () => {
    if (store.paymentEnabled) armSale();
  },
  { immediate: true },
);

function startShoot() {
  if (!canShoot.value) return;
  const template = props.templates[props.modelValue];
  if (!template) return;
  store.selectTemplate(template);
  if (store.paymentEnabled) {
    const applied = paymentStore.appliedVoucher;
    if (applied) voucherStore.commitUse(applied.id);
    paymentStore.grantSessionAccess();
    paymentStore.consume();
    void window.electronAPI?.notifyPaymentSession?.({ phase: "consume" });
  } else {
    paymentStore.grantSessionAccess();
  }
  router.push("/camera");
}

onMounted(() => {
  window.addEventListener("keydown", onBypassKey, true);
  window.addEventListener("keypress", onBypassKey, true);
  unsubscribeUHotkey = window.electronAPI?.onUHotkey?.(takeCashPayment) ?? null;
  if (!store.paymentEnabled) return;
  billAcceptor = createBillAcceptorAdapter();
  billAcceptor.start(paymentStore);
});

onUnmounted(() => {
  stopped = true;
  clearHeroTimer();
  detachHeroListeners();
  window.removeEventListener("keydown", onBypassKey, true);
  window.removeEventListener("keypress", onBypassKey, true);
  unsubscribeUHotkey?.();
  billAcceptor?.stop();
  if (store.paymentEnabled && !paymentStore.paidForSession) {
    paymentStore.reset();
    void window.electronAPI?.notifyPaymentSession?.({ phase: "reset" });
  }
});
</script>

<template>
  <div class="portrait-template" :class="{ 'kiosk-laid-out': laidOut }">
    <header
      class="portrait-heading"
      :style="laidOut ? { ...boxStyle('title'), ...textStyle('title') } : undefined"
    >
      <h1 class="screen-title kiosk-title">
        <template v-if="laidOut">{{ textOf("title").content }}</template>
        <template v-else-if="portrait">Choose Your Template</template>
        <template v-else>Choose Your<br />Template</template>
      </h1>
      <p class="screen-subtitle">Choose the template you want.</p>
    </header>
    <p v-if="templates.length === 0" class="portrait-empty">No templates available.</p>
    <div
      v-else
      class="paper-pick"
      :style="laidOut ? boxStyle('carousel') : undefined"
    >
      <button
        v-if="hasMany"
        type="button"
        class="paper-arrow paper-arrow--left"
        aria-label="Previous template"
        @click="nudge(-1)"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M15 18l-6-6 6-6" />
        </svg>
      </button>
      <div
        class="paper-hero"
        :class="{
          'is-dragging': heroDragging,
          'is-settling': heroSettling,
          'is-slide': carouselMotion === 'slide',
        }"
        :style="heroStyle"
        @pointerdown="onHeroPointerDown"
        @dragstart.prevent
        @click.capture="onHeroClickCapture"
      >
        <TemplateLivePreview
          v-if="current"
          :template="current"
          :photos="[]"
          :active-index="0"
          :mirror="mirror"
          fluid
        />
      </div>
      <button
        v-if="hasMany"
        type="button"
        class="paper-arrow paper-arrow--right"
        aria-label="Next template"
        @click="nudge(1)"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M9 18l6-6-6-6" />
        </svg>
      </button>
    </div>
    <footer class="portrait-dock">
      <GuestEmailField compact />
      <div v-if="store.paymentEnabled && !paymentStore.isPaid && !paymentStore.paidForSession" class="portrait-dock__pay">
        <img
          v-if="paymentQrSrc"
          :src="paymentQrSrc"
          alt="Payment QR code"
          class="portrait-dock__qr"
        />
        <div v-else class="portrait-dock__qr portrait-dock__qr--amount">
          {{ paymentStore.currency }}{{ paymentStore.amountRequired }}
        </div>
        <form class="portrait-dock__voucher" @submit.prevent="applyVoucherCode">
          <p class="portrait-dock__instruction">
            Insert a {{ paymentStore.currency }}{{ paymentStore.amountRequired }} bill to operate,
            or scan the QR code for online payment.
          </p>
          <div v-if="paymentStore.appliedVoucher" class="portrait-dock__voucher-row">
            <p class="portrait-dock__applied">
              {{ paymentStore.appliedVoucher.code }}
              <span v-if="paymentStore.isPaid"> · Ready</span>
              <span v-else> · {{ paymentStore.currency }}{{ paymentStore.amountRequired }} due</span>
            </p>
            <button type="button" class="portrait-dock__apply" @click="clearVoucher">
              Remove
            </button>
          </div>
          <div v-else class="portrait-dock__voucher-row">
            <input
              v-model="voucherCode"
              class="portrait-dock__input"
              type="text"
              autocomplete="off"
              spellcheck="false"
              placeholder="Voucher code"
              aria-label="Voucher code"
            />
            <button type="submit" class="portrait-dock__apply">Apply</button>
          </div>
          <p v-if="voucherMessage" class="portrait-dock__message">{{ voucherMessage }}</p>
        </form>
      </div>
      <p v-else-if="canShoot" class="portrait-dock__retake-note">
        Tap Start to continue.
      </p>
      <button
        type="button"
        class="portrait-dock__shoot"
        :style="laidOut ? buttonLook('selectBtn') : undefined"
        :disabled="!canShoot || templates.length === 0"
        @click="startShoot"
      >
        {{ laidOut ? buttonLabel("selectBtn", "Start") : "Start" }}
      </button>
    </footer>
  </div>
</template>

<style scoped>
.portrait-template.kiosk-laid-out {
  padding: 0;
}

.portrait-template.kiosk-laid-out .portrait-heading,
.portrait-template.kiosk-laid-out .paper-pick {
  margin: 0;
}

.portrait-template.kiosk-laid-out .portrait-heading .screen-title {
  white-space: pre-wrap;
  font-size: inherit;
  color: inherit;
}

.portrait-template.kiosk-laid-out .portrait-dock {
  display: contents;
}

.portrait-template.kiosk-laid-out .portrait-dock__retake-note {
  position: absolute;
  left: 4%;
  right: 28%;
  bottom: 1.4rem;
  z-index: 8;
}

.portrait-template.kiosk-laid-out .portrait-dock__pay {
  position: absolute;
  left: 4%;
  right: 4%;
  bottom: 1.2rem;
  z-index: 8;
  width: auto;
}

.portrait-template.kiosk-laid-out .portrait-dock__shoot {
  flex: none;
  min-width: 0;
}

.portrait-template {
  position: relative;
  width: 100%;
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-start;
  box-sizing: border-box;
  padding: 0 1.65rem 0;
}

.portrait-heading {
  margin: 1.35rem 0 0.45rem;
  text-align: center;
}

.screen-title {
  font-family: var(--font-display);
  font-size: 1.5rem;
  font-weight: 700;
  line-height: 1.2;
  color: var(--color-brown-dark);
  text-align: center;
  margin: 0;
}

.screen-subtitle {
  margin: 0.2rem 0 0;
  font-family: var(--font-display);
  font-size: 1.05rem;
  font-weight: 600;
  line-height: 1.3;
  color: var(--color-brown);
}

.portrait-empty {
  margin: 2rem 0 0;
  font-family: var(--font-display);
  font-size: 1.5rem;
  color: var(--color-brown);
}

.paper-pick {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  justify-content: center;
  overflow: hidden;
}

.paper-hero {
  flex: 1 1 auto;
  width: 100%;
  height: 100%;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  container-type: size;
  position: relative;
  cursor: pointer;
  touch-action: pan-y;
  user-select: none;
}

.paper-hero.is-settling {
  transition: opacity 0.28s ease;
}

.paper-hero.is-settling.is-slide {
  transition: transform 0.28s cubic-bezier(0.22, 0.82, 0.24, 1);
}

.paper-hero.is-dragging {
  cursor: grabbing;
  transition: none;
}

.paper-hero :deep(img) {
  pointer-events: none;
  -webkit-user-drag: none;
  user-select: none;
}

.paper-hero :deep(.tlp-active::before) {
  content: none;
  animation: none;
  box-shadow: none;
}

.paper-arrow {
  position: absolute;
  top: 50%;
  z-index: 5;
  width: 48px;
  height: 48px;
  min-width: 48px;
  min-height: 48px;
  margin-top: -24px;
  padding: 0;
  border: none;
  border-radius: 14px;
  background: linear-gradient(180deg, var(--color-wood) 0%, var(--color-wood-dark) 100%);
  color: var(--color-cream, #fbf2de);
  box-shadow: inset 0 1px 0 rgba(255, 248, 236, 0.28), 0 2px 0 rgba(0, 0, 0, 0.35);
  cursor: pointer;
}

.paper-arrow:active {
  background: var(--color-wood-dark);
  box-shadow: inset 0 2px 4px rgba(0, 0, 0, 0.35);
}

.paper-arrow svg {
  width: 28px;
  height: 28px;
}

.paper-arrow--left {
  left: 0.35rem;
}

.paper-arrow--right {
  right: 0.35rem;
}

.portrait-dock {
  position: relative;
  z-index: 40;
  flex-shrink: 0;
  align-self: stretch;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 0.65rem;
  width: calc(100% + 1.65rem + 1.65rem + 1.25rem + 1.25rem);
  margin-left: calc(-1.65rem - 1.25rem);
  margin-right: calc(-1.65rem - 1.25rem);
  padding: 0.5rem 0.8rem 0.55rem;
  background: linear-gradient(180deg, var(--color-wood) 0%, var(--color-wood-dark) 100%);
  color: rgba(251, 242, 222, 0.78);
  box-shadow: inset 0 1px 0 rgba(0, 0, 0, 0.35);
}

.portrait-dock__pay {
  display: flex;
  align-items: center;
  gap: 0.7rem;
  flex: 1 1 auto;
  min-width: 0;
}

.portrait-dock__qr {
  width: 7.4rem;
  height: 7.4rem;
  flex: 0 0 auto;
  object-fit: contain;
  background: #fff;
  border-radius: 10px;
}

.portrait-dock__qr--amount {
  display: flex;
  align-items: center;
  justify-content: center;
  font-family: var(--font-display);
  font-size: 1.15rem;
  font-weight: 700;
  color: #1c140e;
  text-align: center;
  padding: 0.35rem;
}

.portrait-dock__voucher {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 0.4rem;
  flex: 1 1 auto;
  min-width: 0;
}

.portrait-dock__instruction {
  margin: 0;
  font-family: var(--font-display);
  font-size: 0.86rem;
  font-weight: 700;
  line-height: 1.2;
  color: var(--color-cream, #fbf2de);
}

.portrait-dock__voucher-row {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  min-width: 0;
}

.portrait-dock__input {
  flex: 1 1 7rem;
  min-width: 0;
  height: 2.25rem;
  padding: 0 0.6rem;
  border: 1px solid rgba(255, 248, 236, 0.28);
  border-radius: 8px;
  background: #2a211a;
  color: #fff8ec;
  font-family: var(--font-display);
  font-size: 0.95rem;
}

.portrait-dock__input::placeholder {
  color: rgba(255, 248, 236, 0.55);
}

.portrait-dock__apply {
  height: 2.25rem;
  padding: 0 0.8rem;
  border: none;
  border-radius: 8px;
  background: #fff8ec;
  color: #1c140e;
  font-family: var(--font-display);
  font-size: 0.85rem;
  font-weight: 700;
  cursor: pointer;
}

.portrait-dock__applied,
.portrait-dock__message {
  margin: 0;
  font-family: var(--font-display);
  font-size: 0.82rem;
  color: var(--color-cream, #fbf2de);
}

.portrait-dock__applied {
  flex: 1 1 auto;
  min-width: 0;
}

.portrait-dock__message {
  color: #f0b4a4;
}

.portrait-dock__shoot {
  flex: 0 0 7.4rem;
  width: 7.4rem;
  height: 7.4rem;
  min-width: 7.4rem;
  padding: 0;
  border: none;
  border-radius: 12px;
  background: #e4c48a;
  color: #1c140e;
  font-family: var(--font-display);
  font-size: 1.25rem;
  font-weight: 700;
  cursor: pointer;
}

.portrait-dock__shoot:disabled {
  opacity: 0.4;
  cursor: default;
}

.portrait-dock__retake-note {
  flex: 1 1 auto;
  margin: 0;
  padding: 0 0.4rem;
  font-family: var(--font-display);
  font-size: 1.15rem;
  font-weight: 700;
  line-height: 1.25;
  color: var(--color-cream, #fbf2de);
}
</style>
