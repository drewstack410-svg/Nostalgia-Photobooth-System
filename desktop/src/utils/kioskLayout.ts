/**
 * Layout for the non-Welcome kiosk screens (template choose, payment,
 * shooting, polaroid shooting, printing, QR). Fractional boxes of the
 * active booth canvas (1920×1080 landscape, 1080×1920 when the booth
 * is vertical).
 */
import { screenOrientation } from "@/lib/boothConfig";
import {
  activeCanvas,
  assetItemId,
  assetKey,
  clampBox,
  defaultStartButtonStyle,
  defaultWelcomeText,
  isAssetId,
  parseStartButtonStyle,
  parseTextStyle,
  startButtonCssVars,
  WELCOME_CANVAS_H,
  WELCOME_CANVAS_W,
  type WelcomeAsset,
  type WelcomeAssetKind,
  type WelcomeBox,
  type WelcomeStartButtonStyle,
  type WelcomeTextStyle,
} from "@/utils/welcomeLayout";

export { WELCOME_CANVAS_W as KIOSK_CANVAS_W, WELCOME_CANVAS_H as KIOSK_CANVAS_H };

/** Matches `.kiosk-action-btn` (13.75rem × 4.6rem at a 16px root). */
const ACTION_BTN_W_PX = 13.75 * 16;
const ACTION_BTN_H_PX = 4.6 * 16;
const ACTION_INSET_X_PX = 7 * 16;
const ACTION_INSET_Y_PX = 3 * 16;

export const KIOSK_ACTION_BTN_W = ACTION_BTN_W_PX / WELCOME_CANVAS_W;
export const KIOSK_ACTION_BTN_H = ACTION_BTN_H_PX / WELCOME_CANVAS_H;

export function kioskActionButtonBox(side: "left" | "right"): WelcomeBox {
  const { w: cw, h: ch } = activeCanvas();
  const btnW = ACTION_BTN_W_PX / cw;
  const btnH = ACTION_BTN_H_PX / ch;
  const insetX = ACTION_INSET_X_PX / cw;
  const insetY = ACTION_INSET_Y_PX / ch;
  return {
    x: side === "left" ? insetX : 1 - insetX - btnW,
    y: 1 - insetY - btnH,
    w: btnW,
    h: btnH,
  };
}

export function lockKioskActionButtonSize(
  box: WelcomeBox,
  scale = 1,
): WelcomeBox {
  const { w: cw, h: ch } = activeCanvas();
  const s = Math.min(1.5, Math.max(0.5, scale));
  return { ...box, w: (ACTION_BTN_W_PX / cw) * s, h: (ACTION_BTN_H_PX / ch) * s };
}

/**
 * Live CameraView Start is `clamp(150px, 52cqi, 220px)` in the right
 * column. At 1920×1080 that column is ~400px, so 52cqi = 208px.
 */
const START_BTN_PX = 208;
export const KIOSK_START_BTN_W = START_BTN_PX / WELCOME_CANVAS_W;
export const KIOSK_START_BTN_H = START_BTN_PX / WELCOME_CANVAS_H;

export function kioskStartButtonBox(): WelcomeBox {
  const { w: cw, h: ch } = activeCanvas();
  const btnW = START_BTN_PX / cw;
  const btnH = START_BTN_PX / ch;
  if (screenOrientation.value === "portrait") {
    return {
      x: 0.52,
      y: 0.73,
      w: btnW,
      h: btnH,
    };
  }
  const col = 400 / cw;
  const insetX = 48 / cw;
  const gap = 32 / cw;
  const rightX = insetX + col + gap + col * 2.4 + gap;
  return {
    x: rightX + (col - btnW) / 2,
    y: 0.345,
    w: btnW,
    h: btnH,
  };
}

export function lockKioskStartButtonSize(
  box: WelcomeBox,
  scale = 1,
): WelcomeBox {
  const { w: cw, h: ch } = activeCanvas();
  const s = Math.min(1.5, Math.max(0.5, scale));
  return { ...box, w: (START_BTN_PX / cw) * s, h: (START_BTN_PX / ch) * s };
}

/**
 * Polaroid shooting Start is the outlined START control on the live page.
 * Landscape sits on the right of the portrait viewfinder; portrait sits
 * under it.
 */
function polaroidStartBtnPx(): { w: number; h: number } {
  return screenOrientation.value === "portrait"
    ? { w: 10.5 * 16, h: 3.4 * 16 }
    : { w: 10.75 * 16, h: 3.5 * 16 };
}

export function kioskPolaroidStartButtonBox(): WelcomeBox {
  const { w: cw, h: ch } = activeCanvas();
  const px = polaroidStartBtnPx();
  const btnW = px.w / cw;
  const btnH = px.h / ch;
  if (screenOrientation.value === "portrait") {
    return { x: (1 - btnW) / 2, y: 0.785, w: btnW, h: btnH };
  }
  return { x: 0.805, y: 0.468, w: btnW, h: btnH };
}

export function lockKioskPolaroidStartButtonSize(
  box: WelcomeBox,
  scale = 1,
): WelcomeBox {
  const { w: cw, h: ch } = activeCanvas();
  const s = Math.min(1.5, Math.max(0.5, scale));
  const px = polaroidStartBtnPx();
  return { ...box, w: (px.w / cw) * s, h: (px.h / ch) * s };
}

export function isKioskShootStartButton(
  screenId: KioskScreenId,
  itemId: string,
): boolean {
  return (
    itemId === "startBtn" &&
    (kioskScreenFamily(screenId) === "camera" ||
      kioskScreenFamily(screenId) === "polaroid")
  );
}

export function lockKioskShootStartButtonSize(
  screenId: KioskScreenId,
  box: WelcomeBox,
  scale = 1,
): WelcomeBox {
  if (kioskScreenFamily(screenId) === "polaroid") {
    return lockKioskPolaroidStartButtonSize(box, scale);
  }
  return lockKioskStartButtonSize(box, scale);
}

/** Live PrintingView: 500px gold slot, 280px square plaque. */
const PRINT_SLOT_W_PX = 500;
const PRINT_SLOT_H_PX = 340;
const PRINT_PLAQUE_PX = 280;

export function kioskPrintSlotBox(): WelcomeBox {
  const { w: cw, h: ch } = activeCanvas();
  if (screenOrientation.value === "portrait") {
    const w = 0.72;
    const h = (PRINT_SLOT_H_PX * 1.7) / ch;
    return { x: (1 - w) / 2, y: 0.08, w, h };
  }
  const w = PRINT_SLOT_W_PX / cw;
  const h = PRINT_SLOT_H_PX / ch;
  return { x: (1 - w) / 2, y: 0.1, w, h };
}

export function kioskPrintPlaqueBox(): WelcomeBox {
  const { w: cw, h: ch } = activeCanvas();
  const w = PRINT_PLAQUE_PX / cw;
  const h = PRINT_PLAQUE_PX / ch;
  if (screenOrientation.value === "portrait") {
    return { x: (1 - w) / 2, y: 0.62, w, h };
  }
  return { x: (1 - w) / 2, y: 0.54, w, h };
}

export function kioskPrintStatusBox(): WelcomeBox {
  return { x: 0.34, y: 0.435, w: 0.32, h: 0.07 };
}

export function isKioskActionButton(
  screenId: KioskScreenId,
  itemId: string,
): boolean {
  if (itemId === "backBtn") return true;
  if (screenId === "newspaperTemplates") return false;
  return kioskScreenFamily(screenId) === "templates" && itemId === "selectBtn";
}

export type KioskScreenId =
  | "templates"
  | "payment"
  | "camera"
  | "polaroid"
  | "printing"
  | "qr"
  | "polaroidTemplates"
  | "polaroidPayment"
  | "polaroidChoose"
  | "polaroidPrinting"
  | "polaroidQr"
  | "newspaperTemplates"
  | "newspaperPayment"
  | "newspaperCamera"
  | "newspaperPrinting"
  | "newspaperQr";

export type KioskScreenFamily =
  | "templates"
  | "payment"
  | "camera"
  | "polaroid"
  | "choose"
  | "printing"
  | "qr";

export function kioskScreenFamily(id: KioskScreenId): KioskScreenFamily {
  if (id === "polaroidTemplates" || id === "newspaperTemplates") return "templates";
  if (id === "polaroidPayment" || id === "newspaperPayment") return "payment";
  if (id === "newspaperCamera") return "camera";
  if (id === "polaroidChoose") return "choose";
  if (id === "polaroidPrinting" || id === "newspaperPrinting") return "printing";
  if (id === "polaroidQr" || id === "newspaperQr") return "qr";
  return id;
}

export function isPaymentKioskScreen(id: KioskScreenId): boolean {
  return kioskScreenFamily(id) === "payment";
}

/** Every Polaroid screen shares the Polaroid shooting screen's default look. */
export function isPolaroidKioskScreen(id: KioskScreenId): boolean {
  return id.startsWith("polaroid");
}

/** Newspaper screens are always edited and stored as portrait (9:16). */
export function isNewspaperKioskScreen(id: KioskScreenId): boolean {
  return id.startsWith("newspaper");
}

/** True for colors dark enough to need white artwork on top. */
export function isDarkHex(color: string): boolean {
  const hex = color.replace("#", "");
  const full =
    hex.length === 3
      ? [...hex].map((c) => c + c).join("")
      : hex.padEnd(6, "0");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
  return r! * 0.299 + g! * 0.587 + b! * 0.114 < 140;
}

function defaultKioskBackgroundColor(id: KioskScreenId): string {
  return isPolaroidKioskScreen(id) ? "#000000" : "#f4ead5";
}

export type KioskItemKind = "text" | "button" | "logo" | "widget";
export type KioskButtonVariant = "wood" | "ghost" | "start";
export type KioskBackgroundFill = "theme" | "color" | "media";

export type KioskItemDef = {
  id: string;
  label: string;
  kind: KioskItemKind;
  box: WelcomeBox;
  text?: WelcomeTextStyle;
  buttonLabel?: string;
  buttonVariant?: KioskButtonVariant;
};

export type KioskScreenDef = {
  id: KioskScreenId;
  name: string;
  description: string;
  items: KioskItemDef[];
};

export type KioskButtonStyle = WelcomeStartButtonStyle & {
  /** Optional uploaded artwork. When set, label/colors are hidden. */
  imageSrc?: string;
  /** 0.5–1.5, same idea as the Welcome start-button size slider. */
  scale: number;
};

export function defaultKioskButtonStyle(
  label: string,
  variant: KioskButtonVariant = "wood",
): KioskButtonStyle {
  const base = defaultStartButtonStyle();
  if (variant === "ghost") {
    return {
      ...base,
      label,
      fontSize: 27,
      labelColor: "#c4b59a",
      faceColor: "#fdfbf7",
      bezelColor: "#c4b59a",
      shadowColor: "#4e3218",
      radius: 22,
      scale: 1,
    };
  }
  if (variant === "start") {
    return {
      ...base,
      label,
      fontSize: 32,
      labelColor: "#3d2b1f",
      faceColor: "#fdc66c",
      bezelColor: "#9c6b3f",
      shadowColor: "#3d2b1f",
      radius: 110,
      scale: 1,
    };
  }
  return {
    ...base,
    label,
    fontSize: 27,
    labelColor: "#3d2417",
    faceColor: "#fdc668",
    bezelColor: "#6e4a28",
    shadowColor: "#3d2b1f",
    radius: 8,
    scale: 1,
  };
}

/** Outlined START used by the Polaroid live shoot. */
export function defaultPolaroidStartButtonStyle(
  label = "START",
): KioskButtonStyle {
  return {
    ...defaultKioskButtonStyle(label, "ghost"),
    label,
    fontSize: 28,
    fontWeight: 700,
    labelColor: "#ffffff",
    faceColor: "#000000",
    bezelColor: "#ffffff",
    shadowColor: "#000000",
    radius: 2,
    scale: 1,
  };
}

export function defaultKioskButtonStyleFor(
  screenId: KioskScreenId,
  itemId: string,
  label: string,
  variant: KioskButtonVariant = "wood",
): KioskButtonStyle {
  if (isPolaroidKioskScreen(screenId)) {
    const fallback =
      itemId === "startBtn" ? "START" : itemId === "printBtn" ? "PRINT" : "";
    return defaultPolaroidStartButtonStyle(label || fallback);
  }
  if (screenId === "newspaperTemplates" && itemId === "selectBtn") {
    return {
      label: label || "Start",
      fontSize: 32,
      fontWeight: 700,
      labelColor: "#1c140e",
      faceColor: "#e4c48a",
      bezelColor: "#e4c48a",
      shadowColor: "#1c140e",
      radius: 12,
      scale: 1,
    };
  }
  return defaultKioskButtonStyle(label, variant);
}

function clampScale(v: unknown, fallback = 1): number {
  const n =
    typeof v === "number" ? v : typeof v === "string" ? parseFloat(v) : NaN;
  if (!isFinite(n)) return fallback;
  return Math.min(1.5, Math.max(0.5, n));
}

export function kioskButtonRadiusMax(variant: KioskButtonVariant): number {
  return variant === "start" ? 110 : 24;
}

function clampRadius(v: unknown, fallback: number, max: number): number {
  const n =
    typeof v === "number" ? v : typeof v === "string" ? parseFloat(v) : NaN;
  if (!isFinite(n)) return fallback;
  return Math.min(max, Math.max(0, n));
}

export function parseKioskButtonStyle(
  raw: unknown,
  label: string,
  variant: KioskButtonVariant = "wood",
  defaults?: KioskButtonStyle,
): KioskButtonStyle {
  const d = defaults ?? defaultKioskButtonStyle(label, variant);
  const parsed = parseStartButtonStyle({ ...d, ...(raw && typeof raw === "object" ? raw : {}) });
  const t = raw && typeof raw === "object" ? (raw as Partial<KioskButtonStyle>) : {};
  const imageSrc =
    typeof t.imageSrc === "string" && t.imageSrc.startsWith("data:image/")
      ? t.imageSrc
      : undefined;
  return {
    ...parsed,
    label:
      typeof t.label === "string" && t.label.trim() ? t.label : d.label,
    imageSrc,
    scale: clampScale(t.scale, d.scale),
    radius: clampRadius(t.radius, d.radius, kioskButtonRadiusMax(variant)),
  };
}

export function kioskButtonCssVars(
  style: KioskButtonStyle,
): Record<string, string> {
  return startButtonCssVars(style, style.scale);
}

export type KioskCarouselAnimation = "slide" | "fade" | "none";

export type KioskCarouselStyle = {
  animation: KioskCarouselAnimation;
};

export const KIOSK_CAROUSEL_ANIMATIONS: {
  id: KioskCarouselAnimation;
  label: string;
}[] = [
  { id: "slide", label: "Slide" },
  { id: "fade", label: "Fade" },
  { id: "none", label: "None" },
];

export type KioskLayout = {
  items: Record<string, WelcomeBox>;
  texts: Record<string, WelcomeTextStyle>;
  buttons: Record<string, KioskButtonStyle>;
  assets: WelcomeAsset[];
  order: string[];
  backgroundFill: KioskBackgroundFill;
  backgroundColor: string;
  /** Saved template-carousel motion. Omitted layouts keep the current guest setup. */
  carousel?: KioskCarouselStyle;
  /** Polaroid shot dots. */
  dots?: KioskDotStyle;
};

export type KioskDotStyle = {
  /** Percent of the size the Shot dots box alone gives. */
  size: number;
  /** Space between dots, as a percent of one dot. */
  gap: number;
  color: string;
};

export function parseKioskDotStyle(raw: unknown): KioskDotStyle {
  const s = (raw && typeof raw === "object" ? raw : {}) as Partial<KioskDotStyle>;
  const within = (v: unknown, min: number, max: number, fallback: number) =>
    typeof v === "number" && isFinite(v)
      ? Math.min(max, Math.max(min, v))
      : fallback;
  return {
    size: within(s.size, 40, 300, 100),
    gap: within(s.gap, 0, 300, 100),
    color:
      typeof s.color === "string" && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(s.color)
        ? s.color
        : "#ffffff",
  };
}

/** Read by the dot rules in both the editor and the guest screen. */
export function kioskDotVars(style?: KioskDotStyle): Record<string, string> {
  const s = parseKioskDotStyle(style);
  return {
    "--dot-scale": String(s.size / 100),
    "--dot-gap": String(s.gap / 100),
    "--dot-color": s.color,
  };
}

export function isKioskCarouselScreen(id: KioskScreenId): boolean {
  return (
    id === "templates" ||
    id === "polaroidTemplates" ||
    id === "newspaperTemplates"
  );
}

/** Motion the template carousel already uses on this booth screen. */
export function defaultKioskCarouselAnimation(
  screenId: KioskScreenId,
): KioskCarouselAnimation {
  if (
    screenId === "polaroidTemplates" &&
    screenOrientation.value === "portrait"
  ) {
    return "fade";
  }
  return "slide";
}

export function parseKioskCarouselAnimation(
  raw: unknown,
): KioskCarouselAnimation | null {
  if (raw === "slide" || raw === "fade" || raw === "none") return raw;
  return null;
}

export function parseKioskCarousel(
  raw: unknown,
): KioskCarouselStyle | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const animation = parseKioskCarouselAnimation(
    (raw as { animation?: unknown }).animation,
  );
  return animation ? { animation } : undefined;
}

export function kioskCarouselAnimation(
  screenId: KioskScreenId,
  layout: KioskLayout | null | undefined,
  fallback: KioskCarouselAnimation,
): KioskCarouselAnimation {
  return (
    parseKioskCarouselAnimation(layout?.carousel?.animation) ??
    fallback ??
    defaultKioskCarouselAnimation(screenId)
  );
}

export const KIOSK_SCREEN_IDS: KioskScreenId[] = [
  "templates",
  "payment",
  "camera",
  "polaroid",
  "printing",
  "qr",
  "polaroidTemplates",
  "polaroidPayment",
  "polaroidChoose",
  "polaroidPrinting",
  "polaroidQr",
  "newspaperTemplates",
  "newspaperPayment",
  "newspaperCamera",
  "newspaperPrinting",
  "newspaperQr",
];

export function isKioskScreenId(id: string | null | undefined): id is KioskScreenId {
  return !!id && (KIOSK_SCREEN_IDS as string[]).includes(id);
}

/** Shared by the Polaroid countdown and its "HOLD STILL" message. */
const SHOOT_FONT = '"Bahnschrift Condensed", "Arial Narrow", sans-serif';

function heading(
  content: string,
  fontSize: number,
  extra: Partial<WelcomeTextStyle> = {},
): WelcomeTextStyle {
  return {
    ...defaultWelcomeText(),
    content,
    fontSize,
    fontWeight: 700,
    align: "center",
    ...extra,
  };
}

function body(
  content: string,
  fontSize: number,
  extra: Partial<WelcomeTextStyle> = {},
): WelcomeTextStyle {
  return {
    ...defaultWelcomeText(),
    content,
    fontFamily: "var(--font-body)",
    fontSize,
    fontWeight: 400,
    align: "center",
    ...extra,
  };
}

export const KIOSK_SCREENS: KioskScreenDef[] = [
  {
    id: "templates",
    name: "Choose template",
    description: "Carousel where guests pick a photo-strip layout.",
    items: [
      {
        id: "title",
        label: "Title",
        kind: "text",
        box: { x: 0.07, y: 0.05, w: 0.42, h: 0.16 },
        text: heading("Choose Your\nTemplate", 48, {
          align: "left",
          valign: "top",
        }),
      },
      {
        id: "dots",
        label: "Progress dots",
        kind: "widget",
        box: { x: 0.58, y: 0.07, w: 0.32, h: 0.05 },
      },
      {
        id: "carousel",
        label: "Template carousel",
        kind: "widget",
        box: { x: 0.04, y: 0.16, w: 0.92, h: 0.64 },
      },
      {
        id: "backBtn",
        label: "Back button",
        kind: "button",
        box: kioskActionButtonBox("left"),
        buttonLabel: "Back",
        buttonVariant: "ghost",
      },
      {
        id: "selectBtn",
        label: "Select button",
        kind: "button",
        box: kioskActionButtonBox("right"),
        buttonLabel: "Select",
        buttonVariant: "wood",
      },
    ],
  },
  {
    id: "payment",
    name: "Payment",
    description: "Bill / QR payment before the shoot.",
    items: [
      {
        id: "logo",
        label: "Logo",
        kind: "logo",
        box: { x: 0.36, y: 0.06, w: 0.28, h: 0.12 },
      },
      {
        id: "instruction",
        label: "Instructions",
        kind: "text",
        box: { x: 0.1, y: 0.2, w: 0.8, h: 0.16 },
        text: heading(
          "Please Insert a {amount} Bill to Operate\nor Scan the QR Code for Online Payment",
          36,
        ),
      },
      {
        id: "qrFrame",
        label: "QR frame",
        kind: "widget",
        box: { x: 0.375, y: 0.38, w: 0.25, h: 0.44 },
      },
      {
        id: "emailField",
        label: "Email input",
        kind: "widget",
        box: { x: 0.06, y: 0.4, w: 0.26, h: 0.12 },
      },
      {
        id: "voucherField",
        label: "Voucher input",
        kind: "widget",
        box: { x: 0.06, y: 0.58, w: 0.26, h: 0.09 },
      },
      {
        id: "progress",
        label: "Progress",
        kind: "widget",
        box: { x: 0.28, y: 0.84, w: 0.44, h: 0.07 },
      },
      {
        id: "backBtn",
        label: "Back button",
        kind: "button",
        box: kioskActionButtonBox("left"),
        buttonLabel: "Back",
        buttonVariant: "ghost",
      },
    ],
  },
  {
    id: "camera",
    name: "Shooting",
    description: "Live viewfinder, filters, and the capture button.",
    items: [
      {
        id: "strip",
        label: "Strip preview",
        kind: "widget",
        box: { x: 0.035, y: 0.08, w: 0.2, h: 0.68 },
      },
      {
        id: "viewfinder",
        label: "Viewfinder",
        kind: "widget",
        box: { x: 0.24, y: 0.06, w: 0.5, h: 0.68 },
      },
      {
        id: "filters",
        label: "Filters",
        kind: "widget",
        box: { x: 0.22, y: 0.76, w: 0.56, h: 0.16 },
      },
      {
        id: "startBtn",
        label: "Start button",
        kind: "button",
        box: kioskStartButtonBox(),
        buttonLabel: "Start",
        buttonVariant: "start",
      },
      {
        id: "counter",
        label: "Photo counter",
        kind: "text",
        box: { x: 0.74, y: 0.53, w: 0.22, h: 0.07 },
        text: body("Photo {n} of {total}", 28, { fontFamily: "var(--font-display)" }),
      },
      {
        id: "backBtn",
        label: "Back button",
        kind: "button",
        box: kioskActionButtonBox("left"),
        buttonLabel: "Back",
        buttonVariant: "ghost",
      },
    ],
  },
  {
    id: "polaroid",
    name: "Polaroid shooting",
    description:
      "Black Polaroid live shoot: logo, portrait viewfinder, countdown, message, START, and shot dots.",
    items: [
      {
        id: "logo",
        label: "Logo",
        kind: "logo",
        box: { x: 0.052, y: 0.452, w: 0.188, h: 0.09 },
      },
      {
        id: "viewfinder",
        label: "Viewfinder",
        kind: "widget",
        box: { x: 0.323, y: 0.038, w: 0.354, h: 0.84 },
      },
      {
        id: "startBtn",
        label: "Start button",
        kind: "button",
        box: kioskPolaroidStartButtonBox(),
        buttonLabel: "START",
        buttonVariant: "start",
      },
      {
        id: "shots",
        label: "Shot dots",
        kind: "widget",
        box: { x: 0.42, y: 0.905, w: 0.16, h: 0.042 },
      },
      {
        id: "countdown",
        label: "Countdown",
        kind: "text",
        box: { x: 0.4, y: 0.64, w: 0.2, h: 0.17 },
        // {n} is the number of seconds left.
        text: heading("{n}", 120, {
          fontFamily: SHOOT_FONT,
          color: "#ffffff",
        }),
      },
      {
        id: "holdStill",
        label: "Countdown message",
        kind: "text",
        box: { x: 0.35, y: 0.878, w: 0.3, h: 0.04 },
        text: heading("HOLD STILL", 30, {
          fontFamily: SHOOT_FONT,
          color: "#ffffff",
          lineHeight: 1,
        }),
      },
    ],
  },
  {
    id: "printing",
    name: "Printing",
    description: "Printer slot, status, and the photos-delivered plaque.",
    items: [
      {
        id: "doneBtn",
        label: "Done button",
        kind: "button",
        box: { x: 0.78, y: 0.045, w: 0.14, h: 0.08 },
        buttonLabel: "Done",
        buttonVariant: "wood",
      },
      {
        id: "slot",
        label: "Printer slot",
        kind: "widget",
        box: kioskPrintSlotBox(),
      },
      {
        id: "status",
        label: "Print status",
        kind: "text",
        box: kioskPrintStatusBox(),
        text: body("Printing your photo…", 26, {
          fontFamily: "var(--font-display)",
        }),
      },
      {
        id: "plaque",
        label: "Delivery plaque",
        kind: "widget",
        box: kioskPrintPlaqueBox(),
      },
    ],
  },
  {
    id: "qr",
    name: "Photo QR",
    description: "QR code so guests can download their digital copies.",
    items: [
      {
        id: "doneBtn",
        label: "Done button",
        kind: "button",
        box: { x: 0.78, y: 0.05, w: 0.14, h: 0.09 },
        buttonLabel: "Done",
        buttonVariant: "wood",
      },
      {
        id: "title",
        label: "Title",
        kind: "text",
        box: { x: 0.1, y: 0.1, w: 0.8, h: 0.14 },
        text: heading("SCAN THIS QR CODE\nTO GET YOUR DIGITAL COPIES", 42, {
          fontFamily: 'Arial, Helvetica, "Segoe UI", sans-serif',
          color: "#2c140a",
        }),
      },
      {
        id: "qrFrame",
        label: "QR frame",
        kind: "widget",
        box: { x: 0.36, y: 0.26, w: 0.28, h: 0.5 },
      },
      {
        id: "thankYou",
        label: "Thank you",
        kind: "text",
        box: { x: 0.1, y: 0.78, w: 0.8, h: 0.14 },
        text: heading("THANK YOU!", 86, {
          fontFamily: 'Arial, Helvetica, "Segoe UI", sans-serif',
          color: "#2c140a",
        }),
      },
    ],
  },
];

function cloneKioskScreen(
  from: KioskScreenId,
  id: KioskScreenId,
  name: string,
  description: string,
  textColor: string | null = "#ffffff",
): KioskScreenDef {
  const source = KIOSK_SCREENS.find((screen) => screen.id === from);
  if (!source) {
    throw new Error(`Missing kiosk screen ${from}`);
  }
  return {
    id,
    name,
    description,
    items: source.items.map((item) => ({
      ...item,
      box: { ...item.box },
      text: item.text
        ? { ...item.text, ...(textColor ? { color: textColor } : {}) }
        : undefined,
    })),
  };
}

KIOSK_SCREENS.push(
  cloneKioskScreen(
    "templates",
    "polaroidTemplates",
    "Polaroid templates",
    "Polaroid frame picker guests see before paying or shooting.",
  ),
  cloneKioskScreen(
    "payment",
    "polaroidPayment",
    "Polaroid payment",
    "Polaroid bill / QR payment before the shoot.",
  ),
  {
    id: "polaroidChoose",
    name: "Polaroid photo pick",
    description:
      "Black Polaroid pick: shot grid, live print preview, and PRINT.",
    items: [
      {
        id: "grid",
        label: "Photo grid",
        kind: "widget",
        box: { x: 0.045, y: 0.08, w: 0.39, h: 0.84 },
      },
      {
        id: "title",
        label: "Title",
        kind: "text",
        box: { x: 0.54, y: 0.07, w: 0.40, h: 0.08 },
        text: heading("CHOOSE 2 PHOTO", 36, {
          fontFamily: 'Arial, Helvetica, "Segoe UI", sans-serif',
          color: "#ffffff",
          letterSpacing: 1.4,
        }),
      },
      {
        id: "preview",
        label: "Polaroid preview",
        kind: "widget",
        box: { x: 0.545, y: 0.17, w: 0.39, h: 0.56 },
      },
      {
        id: "printBtn",
        label: "Print button",
        kind: "button",
        box: { x: 0.675, y: 0.80, w: 0.13, h: 0.075 },
        buttonLabel: "PRINT",
        buttonVariant: "ghost",
      },
    ],
  },
  {
    id: "polaroidPrinting",
    name: "Polaroid printing",
    description:
      "The sheet moves here, develops, then slides down while it prints.",
    items: [
      {
        id: "sheet",
        label: "Polaroid sheet",
        kind: "widget",
        // Same size as the photo pick preview, centered.
        box: { x: 0.305, y: 0.22, w: 0.39, h: 0.56 },
      },
    ],
  },
  cloneKioskScreen(
    "qr",
    "polaroidQr",
    "Polaroid photo QR",
    "QR code so Polaroid guests can download their digital copies.",
  ),
  {
    id: "newspaperTemplates",
    name: "Newspaper portrait flow",
    description:
      "Portrait Newspaper screen with template preview and bottom bar (email, payment/voucher, Start).",
    items: [
      {
        id: "title",
        label: "Title",
        kind: "text",
        box: { x: 0.08, y: 0.025, w: 0.84, h: 0.075 },
        text: heading("Choose Your Template", 48),
      },
      {
        id: "carousel",
        label: "Template preview",
        kind: "widget",
        box: { x: 0.05, y: 0.105, w: 0.9, h: 0.72 },
      },
      {
        id: "dock",
        label: "Bottom navbar",
        kind: "widget",
        box: { x: 0, y: 0.84, w: 1, h: 0.16 },
      },
      {
        id: "qrFrame",
        label: "Payment QR",
        kind: "widget",
        box: { x: 0.028, y: 0.854, w: 0.17, h: 0.132 },
      },
      {
        id: "emailField",
        label: "Email input",
        kind: "widget",
        box: { x: 0.215, y: 0.846, w: 0.56, h: 0.068 },
      },
      {
        id: "paymentBar",
        label: "Instruction & voucher",
        kind: "widget",
        box: { x: 0.215, y: 0.916, w: 0.56, h: 0.072 },
      },
      {
        id: "selectBtn",
        label: "Start button",
        kind: "button",
        box: { x: 0.795, y: 0.854, w: 0.175, h: 0.132 },
        buttonLabel: "Start",
        buttonVariant: "ghost",
      },
    ],
  },
  cloneKioskScreen(
    "payment",
    "newspaperPayment",
    "Newspaper payment",
    "Newspaper bill / QR payment before the shoot.",
    null,
  ),
  cloneKioskScreen(
    "camera",
    "newspaperCamera",
    "Newspaper shooting",
    "Live viewfinder, filters, and capture button for Newspaper mode.",
    null,
  ),
  cloneKioskScreen(
    "printing",
    "newspaperPrinting",
    "Newspaper printing",
    "Printing progress screen for Newspaper mode.",
    null,
  ),
  cloneKioskScreen(
    "qr",
    "newspaperQr",
    "Newspaper photo QR",
    "QR code so Newspaper guests can download their digital copies.",
    null,
  ),
);

export function kioskScreenDef(id: KioskScreenId): KioskScreenDef {
  return KIOSK_SCREENS.find((s) => s.id === id) ?? KIOSK_SCREENS[0]!;
}

export function kioskItemDef(
  screenId: KioskScreenId,
  itemId: string,
): KioskItemDef | undefined {
  return kioskScreenDef(screenId).items.find((i) => i.id === itemId);
}

export function kioskFixedIds(screenId: KioskScreenId): string[] {
  return kioskScreenDef(screenId).items.map((i) => i.id);
}

export function isKioskFixedId(screenId: KioskScreenId, id: string): boolean {
  return kioskFixedIds(screenId).includes(id);
}

export function isKioskMovableLayer(
  screenId: KioskScreenId,
  id: string,
): boolean {
  if (screenId === "newspaperTemplates" && id === "dock") return false;
  return isKioskFixedId(screenId, id) || isAssetId(id);
}

export function isKioskLockedLayer(
  screenId: KioskScreenId,
  id: string,
): boolean {
  return id === "background" || isKioskFixedId(screenId, id);
}

function isBox(v: unknown): v is WelcomeBox {
  if (!v || typeof v !== "object") return false;
  const b = v as WelcomeBox;
  return [b.x, b.y, b.w, b.h].every((n) => typeof n === "number" && isFinite(n));
}

function parseAssets(raw: unknown): WelcomeAsset[] {
  if (!Array.isArray(raw)) return [];
  const out: WelcomeAsset[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const a = item as Partial<WelcomeAsset>;
    if (typeof a.id !== "string" || !a.id) continue;
    const kind: WelcomeAssetKind =
      a.kind === "video" ? "video" : a.kind === "text" ? "text" : "image";
    if (kind !== "text" && (typeof a.src !== "string" || !a.src)) continue;
    if (!isBox(a)) continue;
    const fallbackName =
      kind === "video" ? "Video" : kind === "text" ? "Text" : "Image";
    out.push({
      id: a.id,
      src: typeof a.src === "string" ? a.src : "",
      name:
        typeof a.name === "string" && a.name.trim() ? a.name : fallbackName,
      kind,
      ...(kind === "text" ? { text: parseTextStyle(a.text) } : {}),
      ...clampBox(a),
    });
  }
  return out;
}

function parseFill(raw: unknown): KioskBackgroundFill {
  if (raw === "color" || raw === "media" || raw === "theme") return raw;
  return "theme";
}

/**
 * First-open arrangement for an upright 1080×1920 booth. Button sizes
 * are filled in by the lock helpers; these are the positions.
 */
function portraitKioskBox(
  screenId: KioskScreenId,
  itemId: string,
): WelcomeBox | null {
  const boxes: Partial<Record<KioskScreenId, Record<string, WelcomeBox>>> = {
    templates: {
      title: { x: 0.08, y: 0.03, w: 0.84, h: 0.09 },
      dots: { x: 0.15, y: 0.125, w: 0.7, h: 0.04 },
      carousel: { x: 0.08, y: 0.18, w: 0.84, h: 0.66 },
    },
    payment: {
      logo: { x: 0.26, y: 0.04, w: 0.48, h: 0.08 },
      instruction: { x: 0.08, y: 0.14, w: 0.84, h: 0.12 },
      qrFrame: { x: 0.2, y: 0.28, w: 0.6, h: 0.32 },
      progress: { x: 0.12, y: 0.64, w: 0.76, h: 0.06 },
      emailField: { x: 0.12, y: 0.72, w: 0.76, h: 0.08 },
      voucherField: { x: 0.12, y: 0.82, w: 0.76, h: 0.06 },
    },
    camera: {
      strip: { x: 0.03, y: 0.03, w: 0.3, h: 0.78 },
      viewfinder: { x: 0.36, y: 0.03, w: 0.61, h: 0.48 },
      filters: { x: 0.36, y: 0.53, w: 0.61, h: 0.16 },
      counter: { x: 0.36, y: 0.88, w: 0.61, h: 0.05 },
    },
    polaroid: {
      logo: { x: 0.27, y: 0.032, w: 0.46, h: 0.068 },
      viewfinder: { x: 0.086, y: 0.128, w: 0.828, h: 0.62 },
      shots: { x: 0.34, y: 0.872, w: 0.32, h: 0.036 },
      countdown: { x: 0.3, y: 0.6, w: 0.4, h: 0.11 },
      holdStill: { x: 0.2, y: 0.746, w: 0.6, h: 0.04 },
    },
    printing: {
      status: { x: 0.12, y: 0.5, w: 0.76, h: 0.05 },
    },
    qr: {
      title: { x: 0.06, y: 0.1, w: 0.88, h: 0.12 },
      qrFrame: { x: 0.2, y: 0.26, w: 0.6, h: 0.34 },
      thankYou: { x: 0.08, y: 0.64, w: 0.84, h: 0.1 },
    },
    polaroidTemplates: {
      title: { x: 0.08, y: 0.03, w: 0.84, h: 0.09 },
      dots: { x: 0.15, y: 0.125, w: 0.7, h: 0.04 },
      carousel: { x: 0.08, y: 0.18, w: 0.84, h: 0.66 },
    },
    polaroidPayment: {
      logo: { x: 0.26, y: 0.04, w: 0.48, h: 0.08 },
      instruction: { x: 0.08, y: 0.14, w: 0.84, h: 0.12 },
      qrFrame: { x: 0.2, y: 0.28, w: 0.6, h: 0.32 },
      progress: { x: 0.12, y: 0.64, w: 0.76, h: 0.06 },
      emailField: { x: 0.12, y: 0.72, w: 0.76, h: 0.08 },
      voucherField: { x: 0.12, y: 0.82, w: 0.76, h: 0.06 },
    },
    polaroidChoose: {
      title: { x: 0.08, y: 0.03, w: 0.84, h: 0.07 },
      grid: { x: 0.08, y: 0.11, w: 0.84, h: 0.40 },
      preview: { x: 0.16, y: 0.54, w: 0.68, h: 0.32 },
      printBtn: { x: 0.34, y: 0.90, w: 0.32, h: 0.055 },
    },
    polaroidPrinting: {
      sheet: { x: 0.16, y: 0.34, w: 0.68, h: 0.32 },
    },
    polaroidQr: {
      title: { x: 0.06, y: 0.1, w: 0.88, h: 0.12 },
      qrFrame: { x: 0.2, y: 0.26, w: 0.6, h: 0.34 },
      thankYou: { x: 0.08, y: 0.64, w: 0.84, h: 0.1 },
    },
    newspaperTemplates: {
      title: { x: 0.08, y: 0.025, w: 0.84, h: 0.075 },
      carousel: { x: 0.05, y: 0.105, w: 0.9, h: 0.72 },
      dock: { x: 0, y: 0.84, w: 1, h: 0.16 },
      qrFrame: { x: 0.028, y: 0.854, w: 0.17, h: 0.132 },
      emailField: { x: 0.215, y: 0.846, w: 0.56, h: 0.068 },
      paymentBar: { x: 0.215, y: 0.916, w: 0.56, h: 0.072 },
      selectBtn: { x: 0.795, y: 0.854, w: 0.175, h: 0.132 },
    },
    newspaperPayment: {
      logo: { x: 0.26, y: 0.04, w: 0.48, h: 0.08 },
      instruction: { x: 0.08, y: 0.14, w: 0.84, h: 0.12 },
      qrFrame: { x: 0.2, y: 0.28, w: 0.6, h: 0.32 },
      progress: { x: 0.12, y: 0.64, w: 0.76, h: 0.06 },
      emailField: { x: 0.12, y: 0.72, w: 0.76, h: 0.08 },
      voucherField: { x: 0.12, y: 0.82, w: 0.76, h: 0.06 },
    },
    newspaperCamera: {
      strip: { x: 0.03, y: 0.03, w: 0.3, h: 0.78 },
      viewfinder: { x: 0.36, y: 0.03, w: 0.61, h: 0.48 },
      filters: { x: 0.36, y: 0.53, w: 0.61, h: 0.16 },
      counter: { x: 0.36, y: 0.88, w: 0.61, h: 0.05 },
    },
    newspaperPrinting: {
      status: { x: 0.12, y: 0.5, w: 0.76, h: 0.05 },
    },
    newspaperQr: {
      title: { x: 0.06, y: 0.1, w: 0.88, h: 0.12 },
      qrFrame: { x: 0.2, y: 0.26, w: 0.6, h: 0.34 },
      thankYou: { x: 0.08, y: 0.64, w: 0.84, h: 0.1 },
    },
  };
  return boxes[screenId]?.[itemId] ?? null;
}

function freshKioskBox(screenId: KioskScreenId, item: KioskItemDef): WelcomeBox {
  const newspaper = isNewspaperKioskScreen(screenId);
  if (screenOrientation.value === "portrait" || newspaper) {
    const placed = portraitKioskBox(screenId, item.id);
    if (placed) return { ...placed };
    if (isKioskActionButton(screenId, item.id)) {
      return kioskActionButtonBox(item.id === "selectBtn" ? "right" : "left");
    }
    if (kioskScreenFamily(screenId) === "camera" && item.id === "startBtn") {
      return kioskStartButtonBox();
    }
    if (kioskScreenFamily(screenId) === "polaroid" && item.id === "startBtn") {
      return kioskPolaroidStartButtonBox();
    }
    if (item.id === "doneBtn") {
      const { w: cw, h: ch } = newspaper ? { w: 1080, h: 1920 } : activeCanvas();
      const w = ACTION_BTN_W_PX / cw;
      const h = ACTION_BTN_H_PX / ch;
      return { x: 1 - w - 20 / cw, y: 0.02, w, h };
    }
    if (item.id === "slot") return kioskPrintSlotBox();
    if (item.id === "plaque") return kioskPrintPlaqueBox();
  } else if (screenId === "polaroidPayment") {
    const placed = POLAROID_PAYMENT_COLUMNS[item.id];
    if (placed) return { ...placed };
  }
  return { ...item.box };
}

/** Landscape Polaroid payment: details on the left, payment on the right. */
const POLAROID_PAYMENT_COLUMNS: Record<string, WelcomeBox> = {
  logo: { x: 0.13, y: 0.1, w: 0.29, h: 0.14 },
  instruction: { x: 0.07, y: 0.28, w: 0.41, h: 0.2 },
  emailField: { x: 0.07, y: 0.52, w: 0.41, h: 0.12 },
  voucherField: { x: 0.07, y: 0.68, w: 0.41, h: 0.09 },
  qrFrame: { x: 0.55, y: 0.08, w: 0.35, h: 0.67 },
  progress: { x: 0.55, y: 0.79, w: 0.35, h: 0.07 },
};

export function defaultKioskLayout(screenId: KioskScreenId): KioskLayout {
  const def = kioskScreenDef(screenId);
  const items: Record<string, WelcomeBox> = {};
  const texts: Record<string, WelcomeTextStyle> = {};
  const buttons: Record<string, KioskButtonStyle> = {};
  const order: string[] = [];
  for (const item of def.items) {
    items[item.id] = freshKioskBox(screenId, item);
    if (item.text) texts[item.id] = { ...item.text };
    if (item.kind === "button") {
      buttons[item.id] = defaultKioskButtonStyleFor(
        screenId,
        item.id,
        item.buttonLabel || item.label,
        item.buttonVariant || "wood",
      );
    }
    order.push(item.id);
  }
  return {
    items,
    texts,
    buttons,
    assets: [],
    order,
    backgroundFill: "theme",
    backgroundColor: defaultKioskBackgroundColor(screenId),
  };
}

/** Booth-era defaults that older saved Polaroid layouts may still hold. */
const BOOTH_TEXT_COLORS = ["#3d2b1f", "#2c140a"];

/**
 * A Polaroid layout on its Theme background follows the Polaroid look.
 * Only untouched booth defaults are swapped, so custom colors survive.
 */
function applyPolaroidTheme(screenId: KioskScreenId, layout: KioskLayout) {
  if (!isPolaroidKioskScreen(screenId) || layout.backgroundFill !== "theme") {
    return;
  }
  if (layout.backgroundColor.toLowerCase() === "#f4ead5") {
    layout.backgroundColor = "#000000";
  }
  for (const [id, text] of Object.entries(layout.texts)) {
    if (BOOTH_TEXT_COLORS.includes(text.color.toLowerCase())) {
      layout.texts[id] = { ...text, color: "#ffffff" };
    }
  }
  for (const item of kioskScreenDef(screenId).items) {
    const saved = layout.buttons[item.id];
    if (!saved) continue;
    const label = item.buttonLabel || item.label;
    const booth = defaultKioskButtonStyle(label, item.buttonVariant || "wood");
    const untouched = (["faceColor", "labelColor", "bezelColor"] as const).every(
      (key) => saved[key].toLowerCase() === booth[key].toLowerCase(),
    );
    if (!untouched) continue;
    layout.buttons[item.id] = {
      ...defaultPolaroidStartButtonStyle(saved.label),
      fontFamily: saved.fontFamily,
      imageSrc: saved.imageSrc,
      scale: saved.scale,
    };
  }
}

export function knownKioskIds(layout: KioskLayout, screenId: KioskScreenId): string[] {
  return [
    ...kioskFixedIds(screenId),
    ...layout.assets.map((a) => assetItemId(a.id)),
  ];
}

export function normalizeKioskLayout(
  screenId: KioskScreenId,
  layout: KioskLayout,
): KioskLayout {
  const def = kioskScreenDef(screenId);
  const items: Record<string, WelcomeBox> = {};
  const texts: Record<string, WelcomeTextStyle> = {};
  const buttons: Record<string, KioskButtonStyle> = {};
  for (const item of def.items) {
    const box = layout.items?.[item.id];
    if (screenId === "newspaperTemplates" && item.id === "dock") {
      items[item.id] = { x: 0, y: 0.84, w: 1, h: 0.16 };
    } else {
      items[item.id] = clampBox(
        box && isBox(box) ? box : freshKioskBox(screenId, item),
      );
    }
    if (item.text) {
      texts[item.id] = parseTextStyle(layout.texts?.[item.id] ?? item.text);
    }
    if (item.kind === "button") {
      const variant = item.buttonVariant || "wood";
      const label = item.buttonLabel || item.label;
      buttons[item.id] = parseKioskButtonStyle(
        layout.buttons?.[item.id],
        label,
        variant,
        defaultKioskButtonStyleFor(screenId, item.id, label, variant),
      );
    }
  }
  const next: KioskLayout = {
    items,
    texts,
    buttons,
    assets: layout.assets || [],
    order: layout.order || [],
    backgroundFill: parseFill(layout.backgroundFill),
    backgroundColor: /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(
      layout.backgroundColor || "",
    )
      ? layout.backgroundColor
      : defaultKioskBackgroundColor(screenId),
  };
  const carousel = isKioskCarouselScreen(screenId)
    ? parseKioskCarousel(layout.carousel)
    : undefined;
  if (carousel) next.carousel = carousel;
  if (screenId === "polaroid" && layout.dots) {
    next.dots = parseKioskDotStyle(layout.dots);
  }
  // Layouts saved with the earlier countdown font take the message's font.
  const { countdown, holdStill } = texts;
  if (
    screenId === "polaroid" &&
    countdown &&
    holdStill &&
    countdown.fontFamily === defaultWelcomeText().fontFamily
  ) {
    texts.countdown = {
      ...countdown,
      fontFamily: holdStill.fontFamily,
      fontWeight: holdStill.fontWeight,
    };
  }
  for (const id of Object.keys(items)) {
    const scale = buttons[id]?.scale ?? 1;
    if (isKioskActionButton(screenId, id) && items[id]) {
      items[id] = lockKioskActionButtonSize(items[id]!, scale);
    }
    if (isKioskShootStartButton(screenId, id) && items[id]) {
      items[id] = lockKioskShootStartButtonSize(screenId, items[id]!, scale);
    }
  }
  if (
    kioskScreenFamily(screenId) === "camera" ||
    kioskScreenFamily(screenId) === "printing"
  ) {
    const legacy: Record<string, WelcomeBox> =
      kioskScreenFamily(screenId) === "camera"
        ? {
            strip: { x: 0.03, y: 0.07, w: 0.22, h: 0.7 },
            viewfinder: { x: 0.27, y: 0.05, w: 0.46, h: 0.68 },
            filters: { x: 0.27, y: 0.75, w: 0.46, h: 0.1 },
            startBtn: { x: 0.76, y: 0.28, w: 0.18, h: 0.12 },
            counter: { x: 0.74, y: 0.42, w: 0.22, h: 0.08 },
          }
        : {
            slot: { x: 0.22, y: 0.12, w: 0.56, h: 0.52 },
            status: { x: 0.25, y: 0.66, w: 0.5, h: 0.07 },
            plaque: { x: 0.38, y: 0.74, w: 0.24, h: 0.2 },
          };
    for (const item of def.items) {
      const old = legacy[item.id];
      const cur = items[item.id];
      if (!old || !cur) continue;
      const near =
        Math.abs(cur.x - old.x) < 0.015 &&
        Math.abs(cur.y - old.y) < 0.015 &&
        Math.abs(cur.w - old.w) < 0.015 &&
        Math.abs(cur.h - old.h) < 0.015;
      if (near) items[item.id] = { ...item.box };
    }
  }
  if (screenId === "polaroidChoose") {
    const oldGrids =
      screenOrientation.value === "portrait"
        ? [
            { x: 0.06, y: 0.14, w: 0.88, h: 0.42 },
            { x: 0.08, y: 0.11, w: 0.84, h: 0.4 },
          ]
        : [
            { x: 0.05, y: 0.16, w: 0.52, h: 0.7 },
            { x: 0.04, y: 0.07, w: 0.4, h: 0.86 },
          ];
    const cur = items.grid;
    const onOldDefault =
      !!cur &&
      oldGrids.some(
        (oldGrid) =>
          Math.abs(cur.x - oldGrid.x) < 0.02 &&
          Math.abs(cur.y - oldGrid.y) < 0.02 &&
          Math.abs(cur.w - oldGrid.w) < 0.02 &&
          Math.abs(cur.h - oldGrid.h) < 0.02,
      );
    if (onOldDefault) {
      for (const item of def.items) {
        items[item.id] = freshKioskBox(screenId, item);
      }
      if (next.backgroundFill === "theme") {
        next.backgroundFill = "color";
        next.backgroundColor = "#000000";
      }
      const title = texts.title;
      if (title && /^CHOOSE\b/i.test(title.content.trim())) {
        texts.title = {
          ...title,
          content: "CHOOSE 2 PHOTO",
          color: "#ffffff",
          fontFamily: 'Arial, Helvetica, "Segoe UI", sans-serif',
        };
      }
      const print = buttons.printBtn;
      if (
        print &&
        (print.faceColor.toLowerCase() === "#fdc668" ||
          print.faceColor.toLowerCase() === "#fdc66c")
      ) {
        buttons.printBtn = {
          ...defaultPolaroidStartButtonStyle("PRINT"),
          imageSrc: print.imageSrc,
          scale: print.scale,
        };
      }
    }
  }
  if (screenId === "polaroid") {
    const oldView =
      screenOrientation.value === "portrait"
        ? { x: 0.017, y: 0.011, w: 0.785, h: 0.978 }
        : { x: 0.026, y: 0.036, w: 0.78, h: 0.929 };
    const cur = items.viewfinder;
    const onOldDefault =
      !!cur &&
      Math.abs(cur.x - oldView.x) < 0.02 &&
      Math.abs(cur.y - oldView.y) < 0.02 &&
      Math.abs(cur.w - oldView.w) < 0.02 &&
      Math.abs(cur.h - oldView.h) < 0.02;
    if (onOldDefault) {
      for (const item of def.items) {
        items[item.id] = freshKioskBox(screenId, item);
      }
      if (next.backgroundFill === "theme") {
        next.backgroundFill = "color";
        next.backgroundColor = "#000000";
      }
      const start = buttons.startBtn;
      if (
        start &&
        start.faceColor.toLowerCase() === "#fdc66c" &&
        start.labelColor.toLowerCase() === "#3d2b1f"
      ) {
        buttons.startBtn = {
          ...defaultPolaroidStartButtonStyle(start.label === "Start" ? "START" : start.label),
          imageSrc: start.imageSrc,
          scale: start.scale,
        };
      }
    }
  }
  if (
    screenOrientation.value !== "portrait" &&
    kioskScreenFamily(screenId) === "printing" &&
    items.slot &&
    items.slot.w > 0.28
  ) {
    items.slot = kioskPrintSlotBox();
    items.status = kioskPrintStatusBox();
    items.plaque = kioskPrintPlaqueBox();
  }
  const ids = knownKioskIds(next, screenId);
  const seen = new Set<string>();
  const order: string[] = [];
  for (const id of next.order) {
    if (ids.includes(id) && !seen.has(id)) {
      order.push(id);
      seen.add(id);
    }
  }
  for (const id of ids) {
    if (!seen.has(id)) order.push(id);
  }
  applyPolaroidTheme(screenId, next);
  return { ...next, order };
}

export function parseKioskLayout(
  screenId: KioskScreenId,
  raw: unknown,
): KioskLayout | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Partial<KioskLayout>;
  return normalizeKioskLayout(screenId, {
    items: o.items && typeof o.items === "object" ? o.items : {},
    texts: o.texts && typeof o.texts === "object" ? o.texts : {},
    buttons: o.buttons && typeof o.buttons === "object" ? o.buttons : {},
    assets: parseAssets(o.assets),
    order: Array.isArray(o.order)
      ? o.order.filter((id): id is string => typeof id === "string")
      : [],
    backgroundFill: parseFill(o.backgroundFill),
    backgroundColor:
      typeof o.backgroundColor === "string"
        ? o.backgroundColor
        : defaultKioskBackgroundColor(screenId),
    carousel: parseKioskCarousel(o.carousel),
    dots: o.dots,
  });
}

export function getKioskItemBox(
  layout: KioskLayout,
  id: string,
): WelcomeBox | null {
  if (isAssetId(id)) {
    const a = layout.assets.find((x) => x.id === assetKey(id));
    return a ? { x: a.x, y: a.y, w: a.w, h: a.h } : null;
  }
  return layout.items[id] ? { ...layout.items[id]! } : null;
}

export function allKioskItemBoxes(
  layout: KioskLayout,
  screenId: KioskScreenId,
): { id: string; box: WelcomeBox }[] {
  return [
    ...kioskFixedIds(screenId).map((id) => ({
      id,
      box: layout.items[id]!,
    })),
    ...layout.assets.map((a) => ({
      id: assetItemId(a.id),
      box: { x: a.x, y: a.y, w: a.w, h: a.h },
    })),
  ].filter((row) => row.box);
}

export function kioskLayerLabel(
  screenId: KioskScreenId,
  id: string,
  layout?: KioskLayout | null,
): string {
  if (id === "background") return "Background";
  const def = kioskItemDef(screenId, id);
  if (def) {
    if (def.kind === "text" && layout?.texts[id]?.content) {
      const line = layout.texts[id]!.content.split("\n")[0].trim();
      // A bare placeholder says nothing in the layer list.
      return (line === "{n}" ? "" : line.slice(0, 28)) || def.label;
    }
    return def.label;
  }
  if (isAssetId(id) && layout) {
    const a = layout.assets.find((x) => x.id === assetKey(id));
    if (a?.kind === "text") {
      const line = (a.text?.content || "").split("\n")[0].trim();
      return line.slice(0, 28) || a.name || "Text";
    }
    if (a?.name) return a.name;
    return a?.kind === "video" ? "Video" : "Image";
  }
  return "Layer";
}

export function kioskBoxStyle(
  box: WelcomeBox,
  order: string[],
  id: string,
): Record<string, string> {
  const i = order.indexOf(id);
  return {
    position: "absolute",
    left: `${box.x * 100}%`,
    top: `${box.y * 100}%`,
    width: `${box.w * 100}%`,
    height: `${box.h * 100}%`,
    zIndex: String(10 + (i < 0 ? 0 : i)),
  };
}

export function kioskTextCss(style: WelcomeTextStyle): Record<string, string> {
  return {
    fontFamily: style.fontFamily,
    fontSize: `${style.fontSize}px`,
    fontWeight: String(style.fontWeight),
    fontStyle: style.italic ? "italic" : "normal",
    textDecoration: style.underline ? "underline" : "none",
    color: style.color,
    textAlign: style.align,
    letterSpacing: `${style.letterSpacing}px`,
    lineHeight: String(style.lineHeight),
    opacity: String(style.opacity),
  };
}
