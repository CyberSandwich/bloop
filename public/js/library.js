// /library: the list, Up Next, quota and the panel paint from the last answer kept in sessionStorage, then the fetch
// replaces it in place. The page is library/: state.js holds what it knows, row-view.js draws it, writes.js changes it,
// nav.js reads and opens it, add.js adds files, events.js listens; the rest loads by intent (library/lazy.js).
// First load: its pointerdown records a tap's opener (Safari focuses no button) before any sheet's module loads.
import "./core/modal.js";
import { listen } from "./library/events.js";
import { need } from "./library/lazy.js";
import { load, watch } from "./library/nav.js";
import { initView, render } from "./library/row-view.js";
import { hooks, init, state } from "./library/state.js";

init();
initView();
hooks.load = load;
hooks.watch = watch;
listen();
if (state.list) render();
void load();
// The selection and its keys are the page's on a desk from the first paint, so they load at idle, not on an intent.
setTimeout(() => void need("select"), 0);
