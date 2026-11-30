// The state gallery (dev only, served under DEV_LOCAL): `?state=<id>` marks the tab and opens the real page of that state;
// the page stubs its own network through stage.js. With no state it lists them all.
// The page's CSP (no connect-src, no frames, no Trusted Types policy) rules out fetching or framing it from here.
import { STATES } from "./fixtures.js";
import { MARK } from "./stubs.js";

const wanted = new URLSearchParams(location.search).get("state");
const state = STATES.find((s) => s.id === wanted);
const PATH = { s: "/s", a: "/a", library: "/library" };

function list() {
  const main = document.getElementById("index");
  if (!main) return;
  if (wanted)
    main.append(
      Object.assign(document.createElement("p"), {
        textContent: `No state named ${wanted}.`,
      }),
    );
  for (const group of [...new Set(STATES.map((s) => s.group))]) {
    const ul = document.createElement("ul");
    for (const s of STATES.filter((x) => x.group === group)) {
      const li = document.createElement("li");
      const a = Object.assign(document.createElement("a"), {
        href: `?state=${s.id}`,
        textContent: s.title,
      });
      li.append(a, ` (${s.id})`);
      ul.append(li);
    }
    main.append(Object.assign(document.createElement("h2"), { textContent: group }), ul);
  }
}

if (state) {
  sessionStorage.setItem(MARK, state.id);
  location.replace(`${PATH[state.surface]}${state.search ? `?${state.search}` : ""}`);
} else {
  sessionStorage.removeItem(MARK);
  list();
}
