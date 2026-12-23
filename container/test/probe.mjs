// Report-only probes of the built converter image, for converter-checks.yml. Nothing here gates a push.
//   IMAGE=bloop-converter:ci OUT=probe-out node container/test/probe.mjs
// 1. iWork: every file in container/fixtures/iwork/ (Keynote, Pages, Numbers) through soffice to PDF, with pages and
//    text counts, plus the iWork import support the image ships. No sample is generated: nothing in the image writes
//    iWork, so real files are committed there by their owner.
// 2. r17 step 7: Impress SVG export of the animated decks, with what carries animation and transitions and a static
//    scan of the embedded script for what a strict CSP would refuse. Run `node container/fixtures/make.mjs` first.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const IMAGE = process.env.IMAGE ?? "bloop-converter:ci";
const OUT = resolve(process.env.OUT ?? "probe-out");
const IWORK = join(ROOT, "container/fixtures/iwork");
const GEN = join(ROOT, "container/fixtures/generated");
const DEMO = join(ROOT, "src/worker/seams/file-source/demo-files/demo-deck.pptx");
const IWORK_EXT = new Set([".key", ".pages", ".numbers"]);

const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 256 << 20 });
  return { code: r.status, out: r.stdout ?? "", err: (r.stderr ?? "").trim() };
};

/** A command in the image the way CI runs it: no network, read-only root, scratch tmpfs, the runner's own uid. */
function inImage(argv, { inDir, outDir, outWritable = false }) {
  const mounts = [];
  if (inDir) mounts.push("-v", `${inDir}:/in:ro`);
  if (outDir) mounts.push("-v", `${outDir}:/out${outWritable ? "" : ":ro"}`);
  return run("docker", [
    ...["run", "--rm", "--network", "none", "--read-only", "--tmpfs", "/tmp:rw,mode=1777"],
    ...["--workdir", "/tmp", "--user", `${process.getuid()}:${process.getgid()}`, "-e", "HOME=/tmp", ...mounts],
    ...["--entrypoint", argv[0], IMAGE, ...argv.slice(1)],
  ]);
}

/** One soffice conversion with the production profile (macro security registry) and flags. */
function soffice({ inDir, outDir }, name, format) {
  const script =
    'p=/tmp/lo; mkdir -p "$p/user" && cp /opt/bloop/lo-registry.xcu "$p/user/registrymodifications.xcu" && ' +
    "SAL_USE_VCLPLUGIN=svp timeout 120 soffice --headless --norestore --nolockcheck --nodefault --nologo " +
    '--nofirststartwizard "-env:UserInstallation=file://$p" --convert-to "$1" --outdir /out "/in/$2"';
  return inImage(["sh", "-c", script, "sh", format, name], { inDir, outDir, outWritable: true });
}

const tail = (s, n = 300) => s.replace(/\s+/g, " ").slice(-n);
const md = [];
const say = (line = "") => {
  md.push(line);
  console.log(line);
};
const table = (head, body) => {
  say(`| ${head.join(" | ")} |`);
  say(`|${head.map(() => "---").join("|")}|`);
  for (const r of body) say(`| ${r.map((c) => String(c).replaceAll("|", "\\|")).join(" | ")} |`);
  say();
};

function pdfFacts(outDir, pdf) {
  const info = inImage(["pdfinfo", `/out/${pdf}`], { outDir });
  const text = inImage(["pdftotext", `/out/${pdf}`, "-"], { outDir });
  const pages = Number(/^Pages:\s+(\d+)/m.exec(info.out)?.[1] ?? 0);
  return { pages, textChars: text.out.replace(/\s/g, "").length };
}

function iwork() {
  say("## iWork (Keynote, Pages, Numbers)");
  say();
  const files = existsSync(IWORK) ? readdirSync(IWORK).filter((f) => IWORK_EXT.has(extname(f).toLowerCase())) : [];
  const support = inImage(
    [
      "sh",
      "-c",
      "dpkg-query -W -f='${binary:Package} ${Version}\\n' | grep -iE 'etonyek|libmwaw|libwps' ; " +
        'grep -aoiE \'oor:name="[^"]*(keynote|iwork|apple_?pages|apple_?numbers)[^"]*"\' ' +
        "/usr/lib/libreoffice/share/registry/*.xcd | sort -u",
    ],
    {},
  );
  say("Import support in the image (import libraries, then registered filters):");
  say();
  say("```");
  say(support.out.trim() || "none found");
  say("```");
  say();
  const kinds = readFileSync(join(ROOT, "container/kinds.go"), "utf8");
  const accepted = ["key", "pages", "numbers"].filter((e) => new RegExp(`"${e}":`).test(kinds));
  say(`Extensions the converter's job table accepts today: ${accepted.join(", ") || "none of key, pages, numbers"}.`);
  say();
  if (files.length === 0) {
    say(
      "No sample files in `container/fixtures/iwork/`. Real Keynote, Pages and Numbers files are needed from the owner:",
    );
    say("nothing in the image writes iWork, so none can be generated here.");
    say();
    return;
  }
  const outDir = join(OUT, "iwork");
  mkdirSync(outDir, { recursive: true });
  const ctx = { inDir: IWORK, outDir };
  const body = files.map((f) => {
    const r = soffice(ctx, f, "pdf");
    const pdf = `${basename(f, extname(f))}.pdf`;
    const ok = r.code === 0 && existsSync(join(outDir, pdf));
    const facts = ok ? pdfFacts(outDir, pdf) : { pages: 0, textChars: 0 };
    return [f, statSync(join(IWORK, f)).size, ok ? "yes" : "no", facts.pages, facts.textChars, ok ? "" : tail(r.err)];
  });
  table(["file", "bytes", "pdf made", "pages", "text chars", "error"], body);
}

/** What the pptx itself declares, from its slide XML. */
function declared(pptx) {
  const xml = run("unzip", ["-p", pptx, "ppt/slides/slide*.xml"]).out;
  const count = (re) => (xml.match(re) ?? []).length;
  const by = (re) => {
    const m = {};
    for (const x of xml.matchAll(re)) m[x[1]] = (m[x[1]] ?? 0) + 1;
    return JSON.stringify(m);
  };
  return {
    slides: Number(
      run("unzip", ["-Z1", pptx])
        .out.split("\n")
        .filter((l) => /^ppt\/slides\/slide\d+\.xml$/.test(l)).length,
    ),
    transitions: by(/<p:transition[^>]*>\s*<p:(\w+)/g),
    clickEffects: count(/nodeType="clickEffect"/g),
    byClass: by(/presetClass="(\w+)"/g),
    motionPaths: count(/<p:animMotion/g),
  };
}

/** What the SVG carries, counted outside the embedded script; and what that script would trip a strict CSP on. */
function svgFacts(svg) {
  // Split on the script elements, their code captured: even parts are the drawing, odd parts the code.
  const parts = svg.split(/<script\b[^>]*>([\s\S]*?)<\/script\b[^>]*>/i);
  const scripts = parts.filter((_, i) => i % 2 === 1);
  const body = parts.filter((_, i) => i % 2 === 0).join("");
  const code = scripts.join("\n");
  const n = (re, s = body) => (s.match(re) ?? []).length;
  return {
    bytes: svg.length,
    slides: n(/class="Slide"/g),
    scriptBlocks: scripts.length,
    scriptBytes: code.length,
    anim: {
      par: n(/<anim:par\b/g),
      seq: n(/<anim:seq\b/g),
      transitionFilter: n(/<anim:transitionFilter\b/g),
      animate: n(/<anim:animate\b/g),
      animateMotion: n(/<anim:animateMotion\b/g),
      animateTransform: n(/<anim:animateTransform\b/g),
      set: n(/<anim:set\b/g),
    },
    nodeTypes: Object.fromEntries(
      ["on-click", "with-previous", "after-previous"].map((t) => [t, n(new RegExp(`node-type="${t}"`, "g"))]),
    ),
    presetClasses: Object.fromEntries(
      ["entrance", "exit", "emphasis", "motion-path"].map((c) => [c, n(new RegExp(`preset-class="${c}"`, "g"))]),
    ),
    hasTransition: n(/has-transition|transition-type|transitionFilter/g),
    csp: {
      evalCalls: n(/\beval\s*\(/g, code),
      newFunction: n(/\bnew\s+Function\s*\(|\bFunction\s*\(/g, code),
      stringTimers: n(/set(Timeout|Interval)\s*\(\s*["'`]/g, code),
      documentWrite: n(/document\.write/g, code),
      inlineHandlers: n(/\son[a-z]+\s*=\s*"/g),
      externalRefs: n(/(href|src)\s*=\s*"https?:/g),
    },
  };
}

function step7() {
  say("## r17 step 7: LibreOffice SVG export");
  say();
  const decks = [...["anim-ladder.pptx", "animated.pptx"].map((f) => join(GEN, f)), DEMO].filter((f) => existsSync(f));
  if (decks.length === 0) return say("No decks found: run `node container/fixtures/make.mjs` first.");
  const outDir = join(OUT, "svg");
  mkdirSync(outDir, { recursive: true });
  const results = [];
  for (const deck of decks) {
    const name = basename(deck);
    const dir = resolve(deck, "..");
    const d = declared(deck);
    const exports = [
      ["svg", "svg"],
      ["impress_svg_Export", "svg:impress_svg_Export"],
    ].map(([label, format]) => {
      const sub = join(outDir, label);
      mkdirSync(sub, { recursive: true });
      const r = soffice({ inDir: dir, outDir: sub }, name, format);
      const file = join(sub, `${basename(name, ".pptx")}.svg`);
      if (r.code !== 0 || !existsSync(file)) return { label, ok: false, err: tail(r.err) };
      return { label, ok: true, ...svgFacts(readFileSync(file, "utf8")) };
    });
    results.push({ deck: name, declared: d, exports });
  }
  writeFileSync(join(OUT, "step7.json"), `${JSON.stringify(results, null, 2)}\n`);

  say("Declared by the deck, then carried by each export (counted outside the embedded script):");
  say();
  for (const r of results) {
    say(`### ${r.deck}`);
    say();
    say(`Declared: ${JSON.stringify(r.declared)}`);
    say();
    table(
      [
        "export",
        "ok",
        "KB",
        "slides",
        "has-transition",
        "anim par/seq",
        "on-click",
        "classes (entr/exit/emph/path)",
        "motion elems",
      ],
      r.exports.map((e) =>
        e.ok
          ? [
              e.label,
              "yes",
              (e.bytes / 1024).toFixed(0),
              e.slides,
              e.hasTransition,
              `${e.anim.par}/${e.anim.seq}`,
              e.nodeTypes["on-click"],
              Object.values(e.presetClasses).join("/"),
              e.anim.animateMotion + e.anim.animateTransform,
            ]
          : [e.label, "no", "", "", "", "", "", "", e.err],
      ),
    );
    const first = r.exports.find((e) => e.ok);
    if (first)
      say(
        `Script: ${first.scriptBlocks} block(s), ${(first.scriptBytes / 1024).toFixed(0)} KB; CSP scan ${JSON.stringify(first.csp)}`,
      );
    say();
  }
}

mkdirSync(OUT, { recursive: true });
iwork();
step7();
writeFileSync(join(OUT, "summary.md"), `${md.join("\n")}\n`);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md.join("\n")}\n`);
