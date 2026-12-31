import { registerLocationStore } from "./locations/store.js";
import "./locations/picker.js";

Hooks.once("init", () => {
  registerLocationStore();
});
