import { registerPersonaStore } from "./personas/store.js";
import "./personas/picker.js";

Hooks.once("init", () => {
  registerPersonaStore();
});
