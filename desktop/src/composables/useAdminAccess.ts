/**
 * Shared admin PIN gate. The title-screen 3-tap gesture and the X
 * keyboard shortcut both open the same password dialog.
 */
import { ref } from "vue";

const showPinModal = ref(false);

export function useAdminAccess() {
  function openAdminPinDialog() {
    showPinModal.value = true;
  }

  function closeAdminPinDialog() {
    showPinModal.value = false;
  }

  return {
    showPinModal,
    openAdminPinDialog,
    closeAdminPinDialog,
  };
}
