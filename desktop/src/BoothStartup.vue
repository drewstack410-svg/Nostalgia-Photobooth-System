<script setup lang="ts">
import { onMounted, ref } from "vue";
import App from "./App.vue";
import GlobalOnScreenKeyboard from "@/components/GlobalOnScreenKeyboard.vue";
import { applyBoothConfig, saveBoothConfig } from "@/lib/boothConfig";
import {
  boothNameRequired, confirmRegistrationName, initializeBoothCloud, needsBoothName,
} from "@/services/boothCloud";

const phase = ref<"loading" | "setup" | "ready">("loading");
const name = ref("");
const saving = ref(false);
const error = ref("");
let kioskId = "";

onMounted(async () => {
  const settings = await applyBoothConfig();
  kioskId = settings.kioskId;
  if (settings.firebaseBoothId &&
      !needsBoothName(settings.boothName, kioskId)) {
    if (kioskId || await saveBoothConfig({ kioskId: crypto.randomUUID() })) {
      await initializeBoothCloud();
      phase.value = "ready";
      return;
    }
  }
  phase.value = "setup";
});

async function save() {
  const boothName = name.value.trim();
  if (!boothName || saving.value) return;
  saving.value = true;
  error.value = "";
  try {
    if (await saveBoothConfig({ kioskId: kioskId || crypto.randomUUID(), boothName })) {
      confirmRegistrationName(boothName);
      name.value = "";
      phase.value = "ready";
      return;
    }
  } catch (cause) {
    console.error("Booth setup failed", cause);
  } finally {
    saving.value = false;
  }
  error.value = "Could not save the booth name. Please try again.";
}
</script>

<template>
  <App v-if="phase === 'ready' && !boothNameRequired" />
  <template v-else-if="phase === 'setup' || boothNameRequired">
    <main class="setup">
      <form role="dialog" aria-modal="true" aria-labelledby="setup-title" @submit.prevent="save">
        <h1 id="setup-title">Name this booth</h1>
        <input id="kiosk-name" aria-label="Booth name" placeholder="Booth name" v-model="name" type="text" maxlength="80" required autocomplete="off" />
        <p v-if="error" role="alert">{{ error }}</p>
        <button :disabled="saving || !name.trim()">{{ saving ? "Saving…" : "Save and continue" }}</button>
      </form>
    </main>
    <GlobalOnScreenKeyboard />
  </template>
  <main v-else class="setup"><p role="status" style="margin: auto; color: white">Checking booth registration…</p></main>
</template>

<style scoped>
.setup {
  position: fixed; inset: 0; display: flex; overflow: auto;
  padding: 5vh 4vw; background: #3d2b1f; color: #3d2b1f;
}
form {
  margin: auto; width: min(100%, 460px); padding: clamp(20px, 4vw, 36px);
  border-radius: 20px; background: #fff8ea; font: 18px/1.45 "Segoe UI", sans-serif;
}
h1 { margin: 0; font: bold 32px Georgia, serif; }
p { margin: 12px 0 22px; }
label { font-weight: 600; }
input, button {
  display: block; width: 100%; box-sizing: border-box; padding: 14px;
  border: 1px solid #8b7355; border-radius: 10px; font: inherit; color: inherit;
}
input { margin-top: 6px; background: white; user-select: text; }
button { margin-top: 22px; background: #dbb84d; font-weight: bold; cursor: pointer; }
button:hover:enabled { background: #e8c872; }
button:disabled { opacity: .55; cursor: default; }
[role="alert"] { color: #9b3a2f; }
@media (max-height: 420px) {
  .setup { padding: 8px; }
  form { padding: 12px 20px; font-size: 16px; }
  h1 { font-size: 24px; }
  p { margin: 4px 0 8px; }
  input, button { padding: 9px; }
  button { margin-top: 12px; }
}
</style>
