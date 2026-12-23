import { createRouter, createWebHashHistory } from "vue-router";
import BoothFlowPages from "@/views/BoothFlowPages.vue";
import AdminPanel from "@/views/AdminPanel/index.vue";
import { useAuthStore } from "@/stores/auth";
import { usePhotoboothStore } from "@/stores/photobooth";
import { usePaymentStore } from "@/stores/payment";

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    {
      path: "/",
      name: "title",
      component: BoothFlowPages,
      props: { page: "title" },
    },
    {
      path: "/templates",
      name: "templates",
      component: BoothFlowPages,
      props: { page: "templates" },
    },
    {
      path: "/bill-acceptor",
      name: "bill-acceptor",
      component: BoothFlowPages,
      props: { page: "payment" },
    },
    {
      path: "/camera",
      name: "camera",
      component: BoothFlowPages,
      props: { page: "camera" },
      meta: { requiresPayment: true },
    },
    {
      path: "/polaroid-choose",
      name: "polaroid-choose",
      component: () => import("@/views/PolaroidChooseView.vue"),
    },
    {
      path: "/printing",
      name: "printing",
      component: BoothFlowPages,
      props: { page: "printing" },
    },
    {
      path: "/qr",
      name: "qr",
      component: BoothFlowPages,
      props: { page: "qr" },
    },
    {
      path: "/reprint",
      name: "reprint",
      component: () => import("@/views/ReprintView.vue"),
    },
    {
      path: "/gallery",
      name: "gallery",
      component: () => import("@/views/AdminPanel/GalleryView.vue"),
      // Auth removed — booth runs on-prem on operator-controlled
      // hardware; the kiosk doesn't gate access. Re-add
      // `meta: { requiresAuth: true }` here if you bring login back.
    },
    {
      // Login route kept available but no longer reached from the UI.
      // Useful if auth is re-enabled later (just point the badge tap
      // back at "/login" in TitleScreen.vue and the guard below will
      // do the rest).
      path: "/login",
      name: "login",
      component: () => import("@/views/LoginView.vue"),
    },
    {
      path: "/admin",
      name: "admin",
      component: AdminPanel,
      // Auth removed — see note on /gallery above.
    },
  ],
});

// Auth guard (inert unless a route sets meta.requiresAuth) + payment
// gate so /camera cannot be reached while Payment mode is ON without
// a consumed sale / free-booth grant.
router.beforeEach((to, _from, next) => {
  const authStore = useAuthStore();
  if (to.meta.requiresAuth && !authStore.checkAuth()) {
    next({ name: "login", query: { redirect: to.fullPath } });
    return;
  }
  if (to.meta.requiresPayment) {
    const booth = usePhotoboothStore();
    const payment = usePaymentStore();
    if (booth.paymentEnabled && !payment.paidForSession) {
      next(
        booth.selectedTemplate
          ? { name: "bill-acceptor" }
          : { name: "templates" },
      );
      return;
    }
    if (!payment.hasGuestEmail) {
      next({ name: "templates" });
      return;
    }
  }
  next();
});

export default router;
