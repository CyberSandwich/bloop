// The state gallery (dev only, served under DEV_LOCAL): `?state=<id>` opens the real page of that state with the same
// `?state=` on it, and the Worker adds stage.js there. With no state it lists them all.
import { STATES } from "./fixtures.js";

const wanted = new URLSearchParams(location.search).get("state");
const state = STATES.find((s) => s.id === wanted);
const PATH = {
  s: "/s",
  a: "/a",
  code: "/code",
  library: "/library",
  signin: "/signin",
  invite: "/invite",
  restricted: "/restricted",
  admin: "/admin",
  account: "/account",
  report: "/report",
};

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

/** A state whose port is not built yet (`missing`) answers with this note, so a parity run lists what is left. */
function missing() {
  document.getElementById("index")?.append(
    Object.assign(document.createElement("p"), {
      id: "missing",
      textContent: `${state?.id}: missing (not ported yet).`,
    }),
  );
}

if (state && "missing" in state && state.missing) missing();
else if (state) {
  // `&proto=<name>` rides along to the real page, where the Worker adds public/proto/<name>.{css,js}.
  const proto = new URLSearchParams(location.search).get("proto");
  const extra = `${state.search ? `&${state.search}` : ""}${proto ? `&proto=${encodeURIComponent(proto)}` : ""}`;
  location.replace(`${PATH[state.surface]}?state=${state.id}${extra}`);
} else list();
