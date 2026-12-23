<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch } from "vue";
import { useRouter } from "vue-router";
import { storeToRefs } from "pinia";
import { usePaymentStore } from "@/stores/payment";
import { usePhotoboothStore } from "@/stores/photobooth";
import { useDashboardStore } from "@/stores/dashboard";
import { useVoucherStore, voucherLabel, type Voucher } from "@/stores/vouchers";
import {
  createBillAcceptorAdapter,
  type BillAcceptorAdapter,
} from "@/services/billAcceptor";
import KioskDecor from "@/components/KioskDecor.vue";
import GuestEmailField from "@/components/GuestEmailField.vue";
import { useKioskScreen } from "@/composables/useKioskScreen";
import { isOperatorRoute } from "@/utils/operatorRoute";
import { isDarkHex } from "@/utils/kioskLayout";

const router = useRouter();

// ── Payment wiring ───────────────────────────────────────────────
// This screen runs the payment state machine. The actual money-in
// signal comes from a bill-acceptor adapter — in production the
// LumaBooth Middleware (a separate app driving the physical bill
// acceptor + PayMongo QR payments), which reports a completed sale by
// calling the LumaBooth API our Electron main process impersonates
// (see electron/main.js `startLumaMiddlewareListener`). The screen
// itself never talks to hardware: it only reads the store and, in
// dev, can inject fake credit through the adapter's simulateCredit().
//
// Price shown/required comes from the ADMIN-CONFIGURED per-template
// price (Dashboard → Sales by Template → Edit), keyed by whichever
// template the customer just picked on the previous screen. This is
// our side of "the two apps' payment gateway working together": the
// middleware decides WHEN a sale is complete (it owns cash/QR
// handling and never tells us an amount), so the number that actually
// has to match between the two systems is what we ADVERTISE here —
// it must equal what the middleware is configured to charge. Falls
// back to the global VITE_SESSION_PRICE default when a template has
// no price configured yet, so an unconfigured template never
// silently becomes free.
const paymentStore = usePaymentStore();
const photoboothStore = usePhotoboothStore();
const dashboardStore = useDashboardStore();
const voucherStore = useVoucherStore();
const props = withDefaults(
  defineProps<{
    screenId?: "payment" | "polaroidPayment";
  }>(),
  { screenId: "payment" },
);
const {
  laidOut,
  boxStyle,
  textOf,
  textStyle,
  buttonLabel,
  buttonLook,
  buttonArt,
  colorBg,
} = useKioskScreen(props.screenId);
const { status, amountReceived, amountRequired, remaining, isPaid, currency, lastError } =
  storeToRefs(paymentStore);

const selectedTemplateName = computed(
  () => photoboothStore.selectedTemplate?.name ?? "",
);

const logoSrc = computed(
  () => photoboothStore.customLogoUrl || `${import.meta.env.BASE_URL}Logo.svg`,
);
const whiteLogo = computed(
  () =>
    props.screenId === "polaroidPayment" &&
    !photoboothStore.customLogoUrl &&
    (!colorBg.value || isDarkHex(colorBg.value)),
);
// Polaroid stays black unless the operator uploaded a payment background.
const showPaymentBackground = computed(
  () =>
    !!photoboothStore.effectivePaymentBackgroundUrl &&
    (props.screenId !== "polaroidPayment" ||
      photoboothStore.hasLoadedPaymentBackground),
);

// Operator-uploaded payment QR (Settings → Payment). Already a data: URL,
// so no BASE_URL prefix — that rule only governs bundled public/ assets.
const paymentQrSrc = computed(() => photoboothStore.paymentQrUrl);

let billAcceptor: BillAcceptorAdapter | null = null;

// Show the dev "simulate payment" controls in the Vite dev server, OR
// in a packaged build when VITE_ENABLE_PAYMENT_SIMULATOR=true is baked
// in at build time (an explicit opt-in for client trial/demo builds
// that don't have the LumaBooth Middleware / bill acceptor hardware
// wired up yet — leave this unset for real production builds).
// Deliberately adapter-agnostic: it credits the payment store DIRECTLY
// rather than going through the bill-acceptor adapter's
// simulateCredit(), because inside the real Electron window
// `createBillAcceptorAdapter()` correctly picks the IPC adapter (so
// real LumaBooth Middleware signals still work) — and
// IpcBillAcceptorAdapter has no simulateCredit method, only
// MockBillAcceptorAdapter (browser tabs without electronAPI) does.
// Gating on the adapter meant this button silently never rendered in
// the one place devs actually test against the real app (the Electron
// window) — only in a plain browser tab.
const isDevBuild = import.meta.env.DEV;
const simulatorForced = import.meta.env.VITE_ENABLE_PAYMENT_SIMULATOR === "true";
const canSimulate = computed(() => isDevBuild || simulatorForced);

function simulateBill(amount: number) {
  paymentStore.addCredit(amount);
}

// ── "U" cash payment ─────────────────────────────────────────────
// Pressing U records this sitting as cash and advances to shooting.
// Do not rely only on isPaid + watch — if credit already flipped
// paid but navigation failed, U must still proceed.
let lastUBypassAt = 0;
let advancingPaid = false;

function goToCameraAfterPay() {
  // Listener only lives while this view is mounted — do not also require
  // route.name === "bill-acceptor" (that can fail mid-transition and
  // leave U looking "dead" after credit already applied).
  if (isUnmounted || advancingPaid) return;
  if (!paymentStore.hasGuestEmail) return;
  advancingPaid = true;
  const applied = paymentStore.appliedVoucher;
  if (applied) voucherStore.commitUse(applied.id);
  resetInactivityTimer();
  paymentStore.grantSessionAccess();
  paymentStore.consume();
  void window.electronAPI?.notifyPaymentSession?.({ phase: "consume" });
  router.push("/camera").finally(() => {
    advancingPaid = false;
  });
}

function takeCashPayment() {
  if (isUnmounted) return;
  const now = Date.now();
  if (now - lastUBypassAt < 400) return;
  lastUBypassAt = now;

  if (!isPaid.value) {
    const credit = Math.max(
      remaining.value,
      amountRequired.value,
      1,
    );
    console.log("[Payment] Cash payment — crediting", credit);
    paymentStore.addCredit(credit);
  } else {
    console.log("[Payment] Cash payment — already paid, forcing camera");
  }
  // After addCredit, so a fresh beginSession inside it cannot clear this.
  paymentStore.markCashPayment();
  // Always grant + navigate (watch alone can miss if consume races isPaid).
  goToCameraAfterPay();
}

function isUKeyEvent(e: KeyboardEvent) {
  // Physical keys, Windows OSK / Touch Keyboard, and some USB HID
  // overlays disagree on key vs code vs keyCode — accept all of them.
  return (
    e.key === "u" ||
    e.key === "U" ||
    e.code === "KeyU" ||
    e.keyCode === 85 ||
    e.which === 85
  );
}

function onBypassKey(e: KeyboardEvent) {
  if (!isUKeyEvent(e)) return;
  // A voucher code can contain U. Don't treat that as a cash payment.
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

// Auto-advance once paid (real bill / QR / U credit).
function onPaid() {
  goToCameraAfterPay();
}

watch(isPaid, (paid) => {
  if (paid) onPaid();
});

watch(
  () => paymentStore.hasGuestEmail,
  (ready) => {
    if (ready && isPaid.value) onPaid();
  },
);

const showInactivityWarning = ref(false);
const inactivityCountdown = ref(10);
let inactivityTimer: ReturnType<typeof setTimeout> | null = null;
let warningTimer: ReturnType<typeof setTimeout> | null = null;
let countdownInterval: ReturnType<typeof setInterval> | null = null;
let eventListeners: Array<{ event: string; handler: () => void }> = [];
let isUnmounted = false;
let unsubscribeUHotkey: (() => void) | null = null;

// Inactivity timer: 1 minute (60000ms)
const INACTIVITY_TIMEOUT = 60000;
const WARNING_COUNTDOWN = 10; // seconds before auto-return

function onGuestIdle(): boolean {
  return !isUnmounted && !isOperatorRoute(router.currentRoute.value.name);
}

function resetInactivityTimer() {
  // Clear existing timers
  if (inactivityTimer) {
    clearTimeout(inactivityTimer);
    inactivityTimer = null;
  }
  if (warningTimer) {
    clearTimeout(warningTimer);
    warningTimer = null;
  }
  if (countdownInterval) {
    clearInterval(countdownInterval);
    countdownInterval = null;
  }

  // Hide warning if shown
  showInactivityWarning.value = false;
  inactivityCountdown.value = WARNING_COUNTDOWN;

  if (isUnmounted || isOperatorRoute(router.currentRoute.value.name)) return;

  // Start new inactivity timer
  inactivityTimer = setTimeout(() => {
    if (!onGuestIdle()) return;
    showInactivityWarning.value = true;
    inactivityCountdown.value = WARNING_COUNTDOWN;

    // Start countdown after a small delay to ensure UI is updated
    warningTimer = setTimeout(() => {
      warningTimer = null;
      if (!onGuestIdle()) return;
      countdownInterval = setInterval(() => {
        if (!onGuestIdle()) {
          if (countdownInterval) {
            clearInterval(countdownInterval);
            countdownInterval = null;
          }
          return;
        }
        inactivityCountdown.value--;

        if (inactivityCountdown.value <= 0) {
          if (countdownInterval) {
            clearInterval(countdownInterval);
            countdownInterval = null;
          }
          returnToHome();
        }
      }, 1000);
    }, 100);
  }, INACTIVITY_TIMEOUT);
}

function returnToHome() {
  if (!onGuestIdle()) return;
  resetInactivityTimer();
  router.push("/");
}

function cancelInactivityWarning() {
  resetInactivityTimer();
}

const voucherCode = ref("");
const voucherMessage = ref("");

function publishDue(due: number) {
  const templateId = photoboothStore.selectedTemplate?.id ?? null;
  // A free sitting should not leave a payment intent open. A lower
  // price replaces the intent so the QR matches what the guest owes.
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

interface RedeemPreview {
  voucher: Voucher;
  label: string;
  listPrice: number;
  due: number;
}

/** Shown before the voucher is applied, so the guest sees what it gives. */
const redeemPreview = ref<RedeemPreview | null>(null);

function money(amount: number): string {
  const n = Math.max(0, amount);
  return `${currency.value}${Number.isInteger(n) ? n : n.toFixed(2)}`;
}

function formatValidUntil(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, {
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

const voucherSavings = computed(() =>
  Math.max(0, paymentStore.listPrice - amountRequired.value),
);

function applyVoucherCode() {
  const result = voucherStore.quote(voucherCode.value, paymentStore.listPrice);
  if (!result.ok) {
    voucherMessage.value = result.message;
    return;
  }
  voucherMessage.value = "";
  // The code field still has focus, so the keyboard would sit on top of
  // this dialog and take the tap meant for "Start my session".
  if (document.activeElement instanceof HTMLElement) {
    document.activeElement.blur();
  }
  redeemPreview.value = {
    voucher: result.voucher,
    label: voucherLabel(result.voucher, paymentStore.currency),
    listPrice: paymentStore.listPrice,
    due: result.due,
  };
}

function confirmRedeem() {
  const preview = redeemPreview.value;
  if (!preview) return;
  redeemPreview.value = null;
  paymentStore.setAppliedVoucher({
    id: preview.voucher.id,
    code: preview.voucher.code,
    label: preview.label,
  });
  voucherCode.value = "";
  publishDue(preview.due);
}

function cancelRedeem() {
  redeemPreview.value = null;
}

function clearVoucher() {
  paymentStore.setAppliedVoucher(null);
  voucherMessage.value = "";
  publishDue(paymentStore.listPrice);
}

function goBack() {
  // Cancelling the sale clears any inserted credit.
  resetInactivityTimer();
  paymentStore.reset();
  void window.electronAPI?.notifyPaymentSession?.({ phase: "reset" });
  router.push("/templates");
}

onMounted(() => {
  resetInactivityTimer();

  // Arm the payment state machine + bill-acceptor adapter for a new
  // sale, at THIS template's configured price. `priceByTemplateId`
  // only ever holds explicit, non-zero prices (setPricePerTemplate
  // treats 0 as "clear") — so an absent key means "never configured",
  // not "free". Pass `undefined` in that case so beginSession() falls
  // back to its own default (env VITE_SESSION_PRICE) instead of
  // arming a free session. The adapter only forwards credit into the
  // store — it never drives navigation.
  const templateId = photoboothStore.selectedTemplate?.id;
  const configuredPrice = templateId
    ? dashboardStore.priceByTemplateId[templateId]
    : undefined;
  // Only pass a real number — undefined must use the env default, not
  // arm a ₱0 "already paid" session that auto-advances to the camera.
  paymentStore.beginSession(
    typeof configuredPrice === "number" && configuredPrice > 0
      ? configuredPrice
      : undefined,
  );
  billAcceptor = createBillAcceptorAdapter();
  billAcceptor.start(paymentStore);
  // templateId lets the middleware attribute the sale to a template
  // (per-template pricing + reporting on their side).
  void window.electronAPI?.notifyPaymentSession?.({
    phase: "begin",
    required: amountRequired.value,
    templateId: templateId ?? null,
  });

  // Track user interactions
  const events = ["click", "touchstart", "keydown", "mousemove"];
  events.forEach((event) => {
    const handler = resetInactivityTimer;
    eventListeners.push({ event, handler });
    document.addEventListener(event, handler, { passive: true });
  });

  // Registered separately from `eventListeners` above: that array is typed
  // `handler: () => void` and can't carry a KeyboardEvent handler, and this
  // one must not be passive (it calls preventDefault).
  // Capture phase so kiosk overlays can't swallow U before we see it.
  // keypress covers Windows On-Screen / Touch Keyboard paths that emit
  // char/keypress without a usable keydown in the renderer.
  window.addEventListener("keydown", onBypassKey, true);
  window.addEventListener("keypress", onBypassKey, true);
  unsubscribeUHotkey =
    window.electronAPI?.onUHotkey?.(takeCashPayment) ?? null;
  if (!window.electronAPI?.onUHotkey) {
    console.warn(
      "[Payment] onUHotkey missing — U relies on window keydown only",
    );
  }
});

onUnmounted(() => {
  isUnmounted = true;
  // Detach the bill-acceptor adapter so it stops forwarding credit
  // once we've left the screen.
  billAcceptor?.stop();
  billAcceptor = null;

  // Clear all timers immediately
  if (inactivityTimer) {
    clearTimeout(inactivityTimer);
    inactivityTimer = null;
  }
  if (warningTimer) {
    clearTimeout(warningTimer);
    warningTimer = null;
  }
  if (countdownInterval) {
    clearInterval(countdownInterval);
    countdownInterval = null;
  }

  // Remove all event listeners
  eventListeners.forEach(({ event, handler }) => {
    document.removeEventListener(event, handler);
  });
  eventListeners = [];
  // Without this the handler survives navigation and "U" would fire the
  // bypass from the camera/printing screens too.
  window.removeEventListener("keydown", onBypassKey, true);
  window.removeEventListener("keypress", onBypassKey, true);
  unsubscribeUHotkey?.();
  unsubscribeUHotkey = null;

  // Reset state
  showInactivityWarning.value = false;
  inactivityCountdown.value = WARNING_COUNTDOWN;
});
</script>

<template>
  <div
    class="bill-acceptor-screen"
    :class="{
      'kiosk-laid-out': laidOut,
      'bill-acceptor-screen--columns': screenId === 'polaroidPayment',
      'polaroid-theme': screenId === 'polaroidPayment',
    }"
  >
    <KioskDecor :screen-id="screenId" />
    <!-- Operator-uploaded background (Settings → Payment screen
         background). When a Screen Editor layout is saved, KioskDecor
         owns the background instead. -->
    <div
      v-if="!laidOut && showPaymentBackground"
      class="pay-screen-bg"
    >
      <img
        v-if="photoboothStore.effectivePaymentBackgroundType === 'image'"
        :src="photoboothStore.effectivePaymentBackgroundUrl"
        alt=""
        class="pay-screen-bg-media"
      />
      <video
        v-else
        :src="photoboothStore.effectivePaymentBackgroundUrl"
        class="pay-screen-bg-media"
        autoplay
        muted
        loop
        playsinline
      />
    </div>

    <!-- Back — return to template select and cancel the sale. -->
    <button
      class="ghost-btn kiosk-action-btn back-btn"
      :style="buttonLook('backBtn')"
      @click="goBack"
    >
      <img
        v-if="buttonArt('backBtn')"
        :src="buttonArt('backBtn')"
        alt=""
        class="kiosk-btn-art"
      />
      <template v-else>{{ buttonLabel("backBtn", "Back") }}</template>
    </button>

    <!-- Main Content -->
    <div class="bill-acceptor-content">
      <div class="pay-col pay-col--details">
      <img
        :src="logoSrc"
        alt="Nostalgia Photobooth"
        class="pay-wordmark"
        :class="{ 'polaroid-theme__logo': whiteLogo }"
        :style="laidOut ? boxStyle('logo') : undefined"
      />

      <h1
        class="pay-instruction"
        :style="laidOut ? { ...boxStyle('instruction'), ...textStyle('instruction') } : undefined"
      >
        <template v-if="laidOut">{{
          textOf("instruction").content.replaceAll(
            "{amount}",
            `${currency}${amountRequired}`,
          )
        }}</template>
        <template v-else>
          Please Insert a {{ currency }}{{ amountRequired }} Bill to Operate<br />
          or Scan the QR Code for Online Payment
        </template>
      </h1>

      <div class="pay-fields">
        <GuestEmailField />

        <form
          v-if="!isPaid && status !== 'error'"
          class="voucher-entry"
          @submit.prevent="applyVoucherCode"
        >
          <template v-if="paymentStore.appliedVoucher">
            <p class="voucher-applied">
              <strong>{{ paymentStore.appliedVoucher.code }}</strong>
              · {{ paymentStore.appliedVoucher.label }}
              <template v-if="voucherSavings > 0"> · You save {{ money(voucherSavings) }}</template>
            </p>
            <button type="button" class="voucher-apply" @click="clearVoucher">
              Remove
            </button>
          </template>
          <template v-else>
            <input
              v-model="voucherCode"
              class="voucher-input"
              type="text"
              autocomplete="off"
              spellcheck="false"
              placeholder="Voucher code"
              aria-label="Voucher code"
            />
            <button type="submit" class="voucher-apply">Apply</button>
          </template>
          <p v-if="voucherMessage" class="voucher-message">{{ voucherMessage }}</p>
        </form>
      </div>
      </div>

      <div class="pay-col pay-col--pay">

      <div
        class="pay-frame"
        :class="{ 'is-paid': isPaid, 'is-error': status === 'error' }"
        :style="laidOut ? boxStyle('qrFrame') : undefined"
      >
        <div class="pay-frame-inner">
          <p v-if="status === 'error'" class="pay-frame-message">
            Payment Error<br />
            <span class="pay-frame-sub">{{ lastError }}</span>
          </p>
          <p v-else-if="isPaid" class="pay-frame-message">
            Payment Received<br />
            <span class="pay-frame-sub">{{
              paymentStore.hasGuestEmail
                ? "Starting your session…"
                : "Enter your email to continue"
            }}</span>
          </p>
          <!-- Operator-uploaded payment QR (Settings → Payment → Payment
               QR code). Falls back to the amount + hint when none is set. -->
          <img
            v-else-if="paymentQrSrc"
            :src="paymentQrSrc"
            alt="Scan to pay"
            class="pay-frame-qr"
            :style="{ transform: `scale(${photoboothStore.paymentQrScale})` }"
          />
          <template v-else>
            <div class="pay-frame-amount">{{ currency }}{{ amountRequired }}</div>
            <p class="pay-frame-sub">Insert bill or scan QR to continue</p>
          </template>
        </div>
      </div>

      <!-- Insert progress sits BELOW the frame: the instruction above
           already states the amount, and the frame's interior belongs to
           the QR. -->
      <div
        v-if="!isPaid && status !== 'error'"
        class="payment-progress"
        :style="laidOut ? boxStyle('progress') : undefined"
      >
        <div class="payment-progress-bar">
          <div
            class="payment-progress-fill"
            :style="{
              width:
                amountRequired > 0
                  ? Math.min(100, (amountReceived / amountRequired) * 100) + '%'
                  : '0%',
            }"
          ></div>
        </div>
        <!-- Only show a running total once something has actually been
             credited. The LumaBooth middleware reports a single "paid in
             full" signal and never reports individual notes, so until it
             posts per-bill amounts to /api/payment this counter cannot
             move — and a frozen "PHP0 / PHP300" reads as a broken screen
             while the guest is feeding money in. The amount due is already
             stated above. The moment per-bill credit arrives, the real
             total appears here on its own. -->
        <p class="payment-progress-text">
          <template v-if="amountReceived > 0">
            {{ currency }}{{ amountReceived }} / {{ currency }}{{ amountRequired }}
            <span v-if="remaining > 0"> · {{ currency }}{{ remaining }} more</span>
          </template>
          <template v-else>Waiting for payment…</template>
        </p>
      </div>

      <!-- DEV-ONLY: simulate bill insertion. Hidden in packaged
           kiosk builds (import.meta.env.DEV is false there). Lets
           the screen be tested before the LumaBooth / hardware
           adapter exists. -->
      <div v-if="canSimulate" class="bill-acceptor-actions dev-controls">
        <p class="dev-controls-label">DEV — simulate bill</p>
        <div class="dev-buttons">
          <button class="proceed-btn dev" @click="simulateBill(20)">
            + {{ currency }} 20
          </button>
          <button class="proceed-btn dev" @click="simulateBill(50)">
            + {{ currency }} 50
          </button>
          <button class="proceed-btn dev" @click="simulateBill(100)">
            + {{ currency }} 100
          </button>
        </div>
      </div>
      </div>
    </div>

    <div
      v-if="redeemPreview"
      class="inactivity-modal-overlay"
      @click.self="cancelRedeem"
    >
      <div
        class="inactivity-modal redeem-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="redeem-title"
      >
        <div class="modal-content">
          <p class="redeem-code">{{ redeemPreview.voucher.code }}</p>
          <h2 id="redeem-title" class="modal-title">
            {{ redeemPreview.voucher.kind === "complimentary" ? "Free session" : redeemPreview.label }}
          </h2>
          <p class="redeem-what">
            <template v-if="redeemPreview.voucher.kind === 'complimentary'">
              This voucher covers your whole photo session.
            </template>
            <template v-else>Discount on your photo session.</template>
          </p>
          <dl class="redeem-lines">
            <div>
              <dt>Regular price</dt>
              <dd>{{ money(redeemPreview.listPrice) }}</dd>
            </div>
            <div>
              <dt>Voucher</dt>
              <dd>− {{ money(redeemPreview.listPrice - redeemPreview.due) }}</dd>
            </div>
            <div class="redeem-lines__total">
              <dt>You pay</dt>
              <dd>{{ redeemPreview.due <= 0 ? "Free" : money(redeemPreview.due) }}</dd>
            </div>
          </dl>
          <p v-if="redeemPreview.voucher.expiresOn" class="redeem-valid">
            Valid until {{ formatValidUntil(redeemPreview.voucher.expiresOn) }}
          </p>
          <div class="redeem-actions">
            <button type="button" class="redeem-cancel" @click="cancelRedeem">
              Not now
            </button>
            <button type="button" class="modal-button" @click="confirmRedeem">
              {{ redeemPreview.due <= 0 ? "Start my session" : "Use voucher" }}
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Inactivity Warning Modal -->
    <div
      v-if="showInactivityWarning"
      class="inactivity-modal-overlay"
      @click="cancelInactivityWarning"
    >
      <div class="inactivity-modal" @click.stop>
        <div class="modal-content">
          <h2 class="modal-title">⚠️ Inactivity Detected</h2>
          <p class="modal-message">
            No activity detected. Returning to home screen in
            <strong>{{ inactivityCountdown }}</strong> seconds.
          </p>
          <button class="modal-button" @click="cancelInactivityWarning">
            Continue
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.bill-acceptor-screen {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  position: relative;
  overflow: hidden;
}

.kiosk-laid-out .bill-acceptor-content {
  display: contents;
}

.kiosk-laid-out .pay-fields {
  display: contents;
}

.kiosk-laid-out .pay-wordmark,
.kiosk-laid-out .pay-instruction,
.kiosk-laid-out .pay-frame,
.kiosk-laid-out .payment-progress,
.kiosk-laid-out .voucher-entry,
.kiosk-laid-out .guest-email,
.kiosk-laid-out .back-btn {
  position: absolute;
  margin: 0;
}

.kiosk-laid-out .voucher-entry {
  left: 6%;
  top: 58%;
  width: 26%;
  transform: none;
  z-index: 40;
}

.kiosk-laid-out :deep(.guest-email) {
  position: absolute;
  left: 6%;
  top: 40%;
  width: 26%;
  transform: none;
  z-index: 40;
}

.back-btn {
  position: absolute;
  bottom: 3rem;
  left: 7rem;
  z-index: 30;
}

.kiosk-laid-out .pay-instruction {
  white-space: pre-wrap;
}

.kiosk-laid-out .pay-wordmark {
  width: 100%;
  height: 100%;
}

.kiosk-laid-out .pay-frame {
  width: 100%;
  height: auto;
  aspect-ratio: 1 / 1;
}

/* Operator-uploaded payment background — sits behind everything; the
   content block already carries z-index:20. */
.pay-screen-bg {
  position: absolute;
  inset: 0;
  z-index: 0;
}

.pay-screen-bg-media {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.bill-acceptor-content {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 1.35rem 2rem 5.4rem;
  gap: 0.7rem;
  /* Sit above the decorative film strips (z-index 6 in VintageTheme). */
  position: relative;
  z-index: 20;
}

/* The column wrappers only take effect on the two-column screen. */
.pay-col {
  display: contents;
}

.bill-acceptor-screen--columns:not(.kiosk-laid-out) .bill-acceptor-content {
  flex-direction: row;
  gap: 4vw;
  padding: 2rem 6vw 6.5rem;
}

.bill-acceptor-screen--columns:not(.kiosk-laid-out) .pay-col {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1rem;
}

.bill-acceptor-screen--columns:not(.kiosk-laid-out) .pay-frame,
.bill-acceptor-screen--columns:not(.kiosk-laid-out) .payment-progress {
  width: min(60vh, 100%, 640px);
}

/* Less cream margin around the code, so the QR itself fills the frame. */
.bill-acceptor-screen--columns .pay-frame-inner {
  padding: 0.75rem;
}

.bill-acceptor-screen--columns .pay-frame-amount {
  font-size: clamp(2.8rem, 8vh, 5.5rem);
}

.bill-acceptor-screen--columns .pay-frame-sub {
  font-size: clamp(1rem, 2.2vh, 1.4rem);
}

.bill-acceptor-screen--columns.kiosk-laid-out :deep(.guest-email) {
  left: 10%;
  top: 52%;
  width: 35%;
}

.bill-acceptor-screen--columns.kiosk-laid-out .voucher-entry {
  left: 10%;
  top: 66%;
  width: 35%;
}

/* Nostalgia wordmark, top-centered (v2). */
.pay-wordmark {
  width: min(22vw, 250px);
  height: auto;
  object-fit: contain;
}

.pay-instruction {
  text-align: center;
  font-family: var(--font-display);
  font-weight: 700;
  font-size: clamp(1.45rem, 2.15vw, 2.05rem);
  line-height: 1.25;
  color: var(--color-brown-dark);
  margin: 0;
}

.pay-fields {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 0.55rem;
  width: min(100%, 360px);
}

.pay-fields :deep(.guest-email) {
  width: 100%;
}

.voucher-entry {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  align-items: center;
  gap: 0.5rem;
  width: 100%;
  margin: 0;
  z-index: 40;
}

.voucher-input,
.voucher-apply {
  height: 44px;
  border: 2px solid var(--color-brown-light);
  border-radius: 8px;
  font-family: var(--font-body);
  font-size: 1rem;
}

.voucher-input {
  flex: 1 1 8rem;
  width: auto;
  min-width: 0;
  padding: 0 0.75rem;
  background: white;
  color: var(--color-brown-dark);
  text-transform: uppercase;
}

.voucher-apply {
  padding: 0 0.9rem;
  background: var(--color-brown-dark);
  color: var(--color-cream);
  font-family: var(--font-display);
  font-weight: 600;
  cursor: pointer;
}

.voucher-applied,
.voucher-message {
  margin: 0;
  font-family: var(--font-body);
  color: var(--color-brown-dark);
}

.voucher-message {
  flex-basis: 100%;
  text-align: center;
  color: #8b2e2e;
}

/* Wooden picture-frame (matches the thick, rounded QR frame in the
   design): wood-grain border, rounded, cream interior. */
.pay-frame {
  width: min(28vh, 280px);
  aspect-ratio: 1 / 1;
  border-radius: 22px;
  padding: 16px;
  background:
    repeating-linear-gradient(
      92deg,
      #6b4326 0px,
      #7c5233 2px,
      #6b4326 4px,
      #5a381f 6px
    );
  box-shadow:
    0 10px 30px rgba(61, 43, 31, 0.35),
    inset 0 0 0 2px rgba(0, 0, 0, 0.25);
}

.pay-frame-inner {
  width: 100%;
  height: 100%;
  border-radius: 12px;
  background: #f2efe9;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.75rem;
  padding: 1.5rem;
  box-shadow: inset 0 2px 8px rgba(0, 0, 0, 0.12);
}

.pay-frame.is-paid .pay-frame-inner {
  background: #eaf5ec;
}

.pay-frame.is-error .pay-frame-inner {
  background: #f8ecea;
}

.pay-frame-amount {
  font-family: var(--font-display);
  font-size: clamp(2.1rem, 4.2vh, 2.8rem);
  font-weight: 800;
  color: var(--color-brown-dark);
  line-height: 1;
}

/* Operator-uploaded payment QR. The frame is a fixed 1:1 box, so
   `contain` keeps a non-square QR export undistorted — a stretched QR
   can fail to scan. */
.pay-frame-qr {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}

.pay-frame-message {
  font-family: var(--font-display);
  font-size: 1.6rem;
  font-weight: 700;
  color: var(--color-brown-dark);
  text-align: center;
  margin: 0;
  line-height: 1.35;
}

.pay-frame-sub {
  font-family: var(--font-body);
  font-size: 1rem;
  font-weight: 500;
  color: var(--color-brown-light);
  display: block;
  margin-top: 0.35rem;
}

/* Payment progress — now a sibling BELOW .pay-frame (the frame interior
   belongs to the QR, and the instruction above already states the
   amount). Width tracks the frame so their edges line up. */
.payment-progress {
  width: min(28vh, 280px);
  max-width: 100%;
  margin-top: 0;
}

.payment-progress-bar {
  width: 100%;
  height: 12px;
  background: rgba(139, 115, 85, 0.2);
  border-radius: 999px;
  overflow: hidden;
  position: relative;
}

/* A slow travelling highlight over the empty track. The booth is waiting
   on the acceptor and a completely static bar reads as a hung screen. */
.payment-progress-bar::after {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: 999px;
  background: linear-gradient(
    90deg,
    transparent 0%,
    rgba(139, 115, 85, 0.28) 50%,
    transparent 100%
  );
  transform: translateX(-100%);
  animation: paymentWaiting 1.9s ease-in-out infinite;
  pointer-events: none;
}

@keyframes paymentWaiting {
  to {
    transform: translateX(100%);
  }
}

.payment-progress-fill {
  height: 100%;
  background: linear-gradient(135deg, #8b7355 0%, #6b5a45 100%);
  border-radius: 999px;
  transition: width 0.35s ease;
}

.payment-progress-text {
  margin: 0.6rem 0 0;
  text-align: center;
  font-size: 1.05rem;
  font-weight: 600;
  color: #5a4a3a;
}

/* DEV-only simulate controls */
.dev-controls {
  flex-direction: column;
  gap: 0.6rem;
}

.dev-controls-label {
  margin: 0;
  font-size: 0.8rem;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: #b08;
  opacity: 0.7;
}

.dev-buttons {
  display: flex;
  gap: 0.6rem;
  flex-wrap: wrap;
  justify-content: center;
}

.proceed-btn.dev {
  padding: 0.8rem 1.4rem;
  font-size: 1rem;
  background: linear-gradient(135deg, #6a5acd 0%, #483d8b 100%);
  box-shadow: 0 4px 8px rgba(72, 61, 139, 0.3);
}

.proceed-btn.dev:hover {
  background: linear-gradient(135deg, #7a6add 0%, #584d9b 100%);
}

.bill-acceptor-actions {
  width: 100%;
  max-width: 400px;
  display: flex;
  justify-content: center;
}

.dev-controls {
  gap: 0.35rem;
}

.dev-controls .proceed-btn.dev {
  padding: 0.4rem 0.8rem;
  font-size: 0.85rem;
}

.proceed-btn {
  background: linear-gradient(135deg, #8b7355 0%, #6b5a45 100%);
  color: white;
  border: none;
  border-radius: 16px;
  padding: 1.5rem 3rem;
  font-size: 1.5rem;
  font-weight: 700;
  cursor: pointer;
  transition: all 0.3s ease;
  box-shadow: 0 6px 12px rgba(139, 115, 85, 0.3);
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

.proceed-btn:hover {
  transform: translateY(-3px);
  box-shadow: 0 8px 16px rgba(139, 115, 85, 0.4);
  background: linear-gradient(135deg, #9b8365 0%, #7b6a55 100%);
}

.proceed-btn:active {
  transform: translateY(-1px);
  box-shadow: 0 4px 8px rgba(139, 115, 85, 0.3);
}

/* Inactivity Warning Modal */
.inactivity-modal-overlay {
  position: fixed;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  background: rgba(0, 0, 0, 0.7);
  display: flex;
  align-items: center;
  justify-content: center;
  /* Above the on-screen keyboard (z-index 3200). */
  z-index: 3400;
  backdrop-filter: blur(4px);
}

.inactivity-modal {
  background: white;
  border-radius: 20px;
  padding: 0;
  max-width: 500px;
  width: 90%;
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.3);
  animation: modalSlideIn 0.3s ease-out;
}

@keyframes modalSlideIn {
  from {
    opacity: 0;
    transform: translateY(-20px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.modal-content {
  padding: 2.5rem;
  text-align: center;
}

.modal-title {
  font-size: 2rem;
  font-weight: 700;
  color: #5a4a3a;
  margin: 0 0 1rem 0;
}

.modal-message {
  font-size: 1.125rem;
  color: #8b7355;
  margin: 0 0 2rem 0;
  line-height: 1.6;
}

.modal-message strong {
  color: #5a4a3a;
  font-weight: 700;
}

.modal-button {
  background: linear-gradient(135deg, #8b7355 0%, #6b5a45 100%);
  color: white;
  border: none;
  border-radius: 12px;
  padding: 1rem 2.5rem;
  font-size: 1.125rem;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.3s ease;
  box-shadow: 0 4px 8px rgba(139, 115, 85, 0.3);
}

.modal-button:hover {
  transform: translateY(-2px);
  box-shadow: 0 6px 12px rgba(139, 115, 85, 0.4);
}

.modal-button:active {
  transform: translateY(0);
}

.redeem-modal {
  max-width: 440px;
  background: var(--color-cream, #fdf6e9);
  border: 3px solid var(--color-brown-dark, #3b2a14);
}

.redeem-modal .modal-content {
  padding: 2rem 2rem 1.75rem;
}

.redeem-code {
  display: inline-block;
  margin: 0 0 0.75rem;
  padding: 0.3rem 0.8rem;
  border: 2px dashed var(--color-brown-light);
  border-radius: 8px;
  background: #fff;
  font-family: ui-monospace, "Cascadia Mono", Consolas, monospace;
  font-size: 1.05rem;
  font-weight: 700;
  letter-spacing: 0.12em;
  color: var(--color-brown-dark);
}

.redeem-modal .modal-title {
  margin-bottom: 0.35rem;
  font-family: var(--font-display);
  color: var(--color-brown-dark);
}

.redeem-what {
  margin: 0 0 1.25rem;
  font-family: var(--font-body);
  font-size: 1.05rem;
  color: var(--color-brown);
}

.redeem-lines {
  margin: 0 0 1rem;
  padding: 0.75rem 1rem;
  border: 1px solid var(--color-brown-light);
  border-radius: 12px;
  background: #fff;
  font-family: var(--font-body);
  font-size: 1rem;
  color: var(--color-brown-dark);
}

.redeem-lines div {
  display: flex;
  justify-content: space-between;
  gap: 1rem;
  padding: 0.3rem 0;
}

.redeem-lines dt,
.redeem-lines dd {
  margin: 0;
}

.redeem-lines__total {
  margin-top: 0.3rem;
  padding-top: 0.6rem !important;
  border-top: 1px solid rgba(139, 109, 80, 0.3);
  font-family: var(--font-display);
  font-size: 1.25rem;
  font-weight: 700;
}

.redeem-valid {
  margin: 0 0 1.25rem;
  font-family: var(--font-body);
  font-size: 0.9rem;
  color: var(--color-brown);
}

.redeem-actions {
  display: flex;
  justify-content: center;
  gap: 0.75rem;
  flex-wrap: wrap;
}

.redeem-actions .modal-button {
  padding: 1rem 1.6rem;
  font-family: var(--font-display);
}

.redeem-cancel {
  padding: 1rem 1.6rem;
  border: 2px solid var(--color-brown-light);
  border-radius: 12px;
  background: #fff;
  font-family: var(--font-display);
  font-size: 1.125rem;
  font-weight: 600;
  color: var(--color-brown-dark);
  cursor: pointer;
}

/* Responsive adjustments */
@media (max-width: 900px) {
  .pay-instruction {
    font-size: 1.8rem;
  }

  .pay-frame {
    width: min(46vw, 300px);
  }

  .proceed-btn {
    font-size: 1.25rem;
    padding: 1.25rem 2.5rem;
  }
}

html[data-orientation="portrait"] .bill-acceptor-screen:not(.kiosk-laid-out) .back-btn {
  left: 1.15rem;
  bottom: 1.15rem;
}

html[data-orientation="portrait"]
  .bill-acceptor-screen:not(.kiosk-laid-out)
  .pay-instruction {
  font-size: 1.85rem;
  padding: 0 0.5rem;
}

html[data-orientation="portrait"] .bill-acceptor-screen:not(.kiosk-laid-out) .pay-frame {
  width: min(52vw, 340px);
}

html[data-orientation="portrait"] .bill-acceptor-screen:not(.kiosk-laid-out) .pay-wordmark {
  width: min(52vw, 360px);
}

html[data-orientation="portrait"] .bill-acceptor-screen:not(.kiosk-laid-out) .bill-acceptor-content {
  padding: 1.2rem 1.1rem 4.6rem;
  gap: 0.65rem;
}

html[data-orientation="portrait"] .bill-acceptor-screen:not(.kiosk-laid-out) .payment-progress {
  width: min(52vw, 340px);
}

/* An upright booth is too narrow for two columns, so they stack again. */
html[data-orientation="portrait"]
  .bill-acceptor-screen--columns:not(.kiosk-laid-out)
  .bill-acceptor-content {
  flex-direction: column;
  gap: 0.65rem;
  padding: 1.2rem 1.1rem 4.6rem;
}

html[data-orientation="portrait"]
  .bill-acceptor-screen--columns:not(.kiosk-laid-out)
  .pay-col {
  display: contents;
}

html[data-orientation="portrait"]
  .bill-acceptor-screen--columns:not(.kiosk-laid-out)
  .pay-frame,
html[data-orientation="portrait"]
  .bill-acceptor-screen--columns:not(.kiosk-laid-out)
  .payment-progress {
  width: min(72vw, 40vh, 640px);
}
</style>
