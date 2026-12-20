import { mountNewPressApp } from "./runtime/new-press-app";

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => mountNewPressApp(), { once: true });
} else {
  mountNewPressApp();
}
