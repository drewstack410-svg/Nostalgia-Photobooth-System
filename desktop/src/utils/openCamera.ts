/**
 * Shared webcam open path used by the shooting screen and the
 * Settings → Filters live preview. One high-res getUserMedia often
 * fails on Windows (NotFound / NotReadable); walk the same fallbacks
 * CameraView already uses.
 */

export function webcamErrorMessage(err: unknown): string {
  const name = err instanceof DOMException ? err.name : "";
  const msg = err instanceof Error ? err.message : String(err);
  if (name === "NotReadableError" || /could not start video source/i.test(msg)) {
    return "Could not start this computer's camera. Close other apps using it (Camera, Teams, Zoom, Chrome), then retry. On Windows: Settings → Privacy & security → Camera → allow desktop apps.";
  }
  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return "Camera permission was denied. Allow camera access for this app and retry.";
  }
  if (
    name === "NotFoundError" ||
    name === "DevicesNotFoundError" ||
    /device not found/i.test(msg)
  ) {
    return "No camera was found on this computer.";
  }
  if (name === "OverconstrainedError") {
    return "This camera does not support the requested resolution. Retry to try a simpler mode.";
  }
  return msg || "Failed to start the camera.";
}

export function stopWebcamTracks(media?: MediaStream | null) {
  media?.getTracks().forEach((track) => track.stop());
}

/** Same key the photobooth store writes from Settings → Webcam. */
export const WEBCAM_DEVICE_STORAGE_KEY = "nostalgia-webcam-device";

export function readSavedWebcamDevice(): { id: string; label: string } {
  try {
    const raw = localStorage.getItem(WEBCAM_DEVICE_STORAGE_KEY);
    if (!raw) return { id: "", label: "" };
    const parsed = JSON.parse(raw) as { id?: string; label?: string };
    return { id: parsed.id || "", label: parsed.label || "" };
  } catch {
    return { id: "", label: "" };
  }
}

export function writeSavedWebcamDevice(id: string, label = "") {
  if (!id) {
    localStorage.removeItem(WEBCAM_DEVICE_STORAGE_KEY);
    return;
  }
  localStorage.setItem(
    WEBCAM_DEVICE_STORAGE_KEY,
    JSON.stringify({ id, label }),
  );
}

/** Labels stay blank until the page has been granted camera permission. */
export async function listVideoInputs(): Promise<MediaDeviceInfo[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  let devices = await navigator.mediaDevices.enumerateDevices();
  let cams = devices.filter((d) => d.kind === "videoinput");
  const unlabeled = cams.length === 0 || cams.some((c) => !c.label);
  if (unlabeled && navigator.mediaDevices.getUserMedia) {
    try {
      const probe = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: true,
      });
      stopWebcamTracks(probe);
      devices = await navigator.mediaDevices.enumerateDevices();
      cams = devices.filter((d) => d.kind === "videoinput");
    } catch {
      /* permission denied — return whatever enumerateDevices already gave */
    }
  }
  return cams;
}

export async function openVideoStream(
  previous?: MediaStream | null,
  deviceId?: string,
  fallback = true,
): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("Camera access is not available in this environment.");
  }

  stopWebcamTracks(previous);

  const preferred =
    deviceId === undefined ? readSavedWebcamDevice().id : deviceId;

  const generic: MediaStreamConstraints[] = [
    { audio: false, video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 120, max: 120 } } },
    { audio: false, video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 60 } } },
    { audio: false, video: { width: { ideal: 1920 }, height: { ideal: 1080 } } },
    { audio: false, video: { facingMode: "user" } },
    { audio: false, video: true },
  ];

  const attempts: MediaStreamConstraints[] = preferred
    ? [
        {
          audio: false,
          video: {
            deviceId: { exact: preferred },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
            frameRate: { ideal: 60 },
          },
        },
        {
          audio: false,
          video: {
            deviceId: { exact: preferred },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
        },
        { audio: false, video: { deviceId: { exact: preferred } } },
        ...(fallback ? generic : []),
      ]
    : generic;

  let lastError: unknown;
  for (const constraints of attempts) {
    const exactDevice = Boolean(
      preferred &&
        constraints.video &&
        typeof constraints.video === "object" &&
        "deviceId" in constraints.video,
    );
    const tries = exactDevice ? 3 : 1;
    for (let attempt = 0; attempt < tries; attempt++) {
      try {
        console.log("[Camera] getUserMedia", JSON.stringify(constraints));
        const media = await navigator.mediaDevices.getUserMedia(constraints);
        const label = media.getVideoTracks()[0]?.label || "(unnamed)";
        console.log("[Camera] Webcam started:", label);
        return media;
      } catch (err) {
        lastError = err;
        console.warn(
          "[Camera] getUserMedia failed:",
          err instanceof Error ? `${err.name}: ${err.message}` : err,
        );
        const busy =
          err instanceof DOMException && err.name === "NotReadableError";
        if (busy && attempt < tries - 1) {
          await new Promise((resolve) => setTimeout(resolve, 300));
          continue;
        }
        break;
      }
    }
  }

  if (!fallback) {
    throw new Error(webcamErrorMessage(lastError));
  }

  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const cams = devices.filter((d) => d.kind === "videoinput");
    console.log(
      "[Camera] Video devices:",
      cams.map((c) => c.label || c.deviceId.slice(0, 8)),
    );
    for (const cam of cams) {
      try {
        const media = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { deviceId: { exact: cam.deviceId } },
        });
        console.log("[Camera] Webcam started on", cam.label || cam.deviceId);
        return media;
      } catch (err) {
        lastError = err;
        console.warn(
          "[Camera] Device failed:",
          cam.label || cam.deviceId,
          err instanceof Error ? err.message : err,
        );
      }
    }
  } catch (err) {
    lastError = err;
  }

  throw new Error(webcamErrorMessage(lastError));
}
