import { reactive } from "vue";

export interface ConfirmDeleteOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

export const confirmDialogState = reactive({
  open: false,
  title: "",
  message: "",
  confirmLabel: "Delete",
  cancelLabel: "Cancel",
});

let pending: ((confirmed: boolean) => void) | null = null;

/** Ask before a delete or remove. Resolves true only when the operator confirms. */
export function confirmDelete(options: ConfirmDeleteOptions): Promise<boolean> {
  if (confirmDialogState.open) return Promise.resolve(false);
  confirmDialogState.title = options.title;
  confirmDialogState.message = options.message;
  confirmDialogState.confirmLabel = options.confirmLabel ?? "Delete";
  confirmDialogState.cancelLabel = options.cancelLabel ?? "Cancel";
  confirmDialogState.open = true;
  return new Promise((resolve) => {
    pending = resolve;
  });
}

export function settleConfirmDialog(confirmed: boolean) {
  if (!confirmDialogState.open) return;
  confirmDialogState.open = false;
  const resolve = pending;
  pending = null;
  resolve?.(confirmed);
}
