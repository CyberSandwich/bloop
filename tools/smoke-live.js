// @ts-nocheck: a pasted page script that loads the page's own build at run time, so no type of it is known here.
// Live smoke test of a member's library, run by hand: paste this file into the console (or a javascript tool) of a
// signed-in bloop tab and read the result, `{failed, rows}`; `failed: 0` is a pass. Browser only, no dependencies.
// It makes one folder "Smoke Test <HH.MM.SS>", uploads six small files into it through the page's own upload engine,
// checks each (converted, thumbnail, preview, download), then renames, moves, trashes, undoes, restores and Delete
// Nows, touching only ids it made inside that folder. It runs on the page's session: no credential is read or kept.
// Modules load from the page's own build folder (/v/<build>/), so the engine is the one the page runs.

/** One CRC-32 of `bytes`. */
function crc32(bytes) {
  let crc = ~0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

/** A zip of `parts` ([name, text]) with every entry stored, which OOXML readers take as they take a deflated one. */
function zipOf(parts) {
  const text = new TextEncoder();
  const chunks = [];
  const central = [];
  let at = 0;
  const put = (size, write) => {
    const view = new DataView(new ArrayBuffer(size));
    write(view);
    chunks.push(new Uint8Array(view.buffer));
    at += size;
    return view;
  };
  for (const [name, body] of parts) {
    const [n, data] = [text.encode(name), text.encode(body)];
    const head = (view, offset) => {
      view.setUint16(offset, 20, true);
      view.setUint16(offset + 6, 0x0021, true);
      view.setUint32(offset + 10, crc32(data), true);
      view.setUint32(offset + 14, data.length, true);
      view.setUint32(offset + 18, data.length, true);
      view.setUint16(offset + 22, n.length, true);
    };
    central.push({ n, data, offset: at, head });
    put(30, (v) => {
      v.setUint32(0, 0x04034b50, true);
      head(v, 4);
    });
    chunks.push(n, data);
    at += n.length + data.length;
  }
  const start = at;
  for (const { n, offset, head } of central) {
    put(46, (v) => {
      v.setUint32(0, 0x02014b50, true);
      v.setUint16(4, 20, true);
      head(v, 6);
      v.setUint32(42, offset, true);
    });
    chunks.push(n);
    at += n.length;
  }
  put(22, (v) => {
    v.setUint32(0, 0x06054b50, true);
    v.setUint16(8, central.length, true);
    v.setUint16(10, central.length, true);
    v.setUint32(12, at - start, true);
    v.setUint32(16, start, true);
  });
  return new Blob(chunks);
}

/** What every OOXML package needs: the XML prolog, a relationships part and a content types part. */
function ooxml() {
  const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const rels = (...list) =>
    `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list
      .map(([id, kind, target]) => `<Relationship Id="${id}" Type="${REL}/${kind}" Target="${target}"/>`)
      .join("")}</Relationships>`;
  const types = (...list) =>
    `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${list
      .map(
        ([part, type]) =>
          `<Override PartName="${part}" ContentType="application/vnd.openxmlformats-officedocument.${type}+xml"/>`,
      )
      .join("")}</Types>`;
  return { XML, REL, rels, types };
}

function docxFile() {
  const { XML, rels, types } = ooxml();
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  return zipOf([
    ["[Content_Types].xml", types(["/word/document.xml", "wordprocessingml.document.main"])],
    ["_rels/.rels", rels(["rId1", "officeDocument", "word/document.xml"])],
    [
      "word/document.xml",
      `${XML}<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>bloop smoke test</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`,
    ],
  ]);
}

/** The slides pptxFile() holds (one slide part, one sldId). */
const PPTX_SLIDES = 1;

function pptxFile() {
  const { XML, REL, rels, types } = ooxml();
  const ns = `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${REL}" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;
  const tree = `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>`;
  const fills = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'.repeat(3);
  const lines = '<a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>'.repeat(3);
  const colors = [
    "dk1",
    "lt1",
    "dk2",
    "lt2",
    "accent1",
    "accent2",
    "accent3",
    "accent4",
    "accent5",
    "accent6",
    "hlink",
    "folHlink",
  ]
    .map((n, i) => `<a:${n}><a:srgbClr val="${i % 2 ? "FFFFFF" : "222222"}"/></a:${n}>`)
    .join("");
  const theme = `${XML}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="t"><a:themeElements><a:clrScheme name="c">${colors}</a:clrScheme><a:fontScheme name="f"><a:majorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="m"><a:fillStyleLst>${fills}</a:fillStyleLst><a:lnStyleLst>${lines}</a:lnStyleLst><a:effectStyleLst>${"<a:effectStyle><a:effectLst/></a:effectStyle>".repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${fills}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
  const slide = `${XML}<p:sld ${ns}>${tree}<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="7315200" cy="1371600"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:rPr lang="en-US" sz="4400"/><a:t>bloop smoke test</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
  const master = `${XML}<p:sldMaster ${ns}>${tree}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`;
  const layout = `${XML}<p:sldLayout ${ns} type="blank">${tree}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;
  const deck = `${XML}<p:presentation ${ns}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`;
  return zipOf([
    [
      "[Content_Types].xml",
      types(
        ["/ppt/presentation.xml", "presentationml.presentation.main"],
        ["/ppt/slideMasters/slideMaster1.xml", "presentationml.slideMaster"],
        ["/ppt/slideLayouts/slideLayout1.xml", "presentationml.slideLayout"],
        ["/ppt/slides/slide1.xml", "presentationml.slide"],
        ["/ppt/theme/theme1.xml", "theme"],
      ),
    ],
    ["_rels/.rels", rels(["rId1", "officeDocument", "ppt/presentation.xml"])],
    ["ppt/presentation.xml", deck],
    [
      "ppt/_rels/presentation.xml.rels",
      rels(["rId1", "slideMaster", "slideMasters/slideMaster1.xml"], ["rId2", "slide", "slides/slide1.xml"]),
    ],
    ["ppt/slideMasters/slideMaster1.xml", master],
    [
      "ppt/slideMasters/_rels/slideMaster1.xml.rels",
      rels(["rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"], ["rId2", "theme", "../theme/theme1.xml"]),
    ],
    ["ppt/slideLayouts/slideLayout1.xml", layout],
    ["ppt/slideLayouts/_rels/slideLayout1.xml.rels", rels(["rId1", "slideMaster", "../slideMasters/slideMaster1.xml"])],
    ["ppt/slides/slide1.xml", slide],
    ["ppt/slides/_rels/slide1.xml.rels", rels(["rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"])],
    ["ppt/theme/theme1.xml", theme],
  ]);
}

/** A one-page PDF whose cross-reference table is exact. */
function pdfFile() {
  const stream = "BT /F1 18 Tf 20 100 Td (bloop smoke test) Tj ET";
  const objects = [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
    `<</Length ${stream.length}>>\nstream\n${stream}\nendstream`,
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
  ];
  let out = "%PDF-1.4\n";
  const at = objects.map((body, i) => {
    const here = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return here;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
  return new Blob([out], { type: "application/pdf" });
}

/** A 96 px picture as PNG or JPEG. */
function pictureFile(type) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 96;
  const ctx = canvas.getContext("2d");
  const fill = ctx.createLinearGradient(0, 0, 96, 96);
  fill.addColorStop(0, "#3355ff");
  fill.addColorStop(1, "#ffcc33");
  ctx.fillStyle = fill;
  ctx.fillRect(0, 0, 96, 96);
  return new Promise((ok) => canvas.toBlob(ok, type));
}

/** One second of moving canvas, recorded as MP4 where the browser can, else WebM; null when it can record neither. */
async function clipFile() {
  const found = ["video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm"].find((t) =>
    globalThis.MediaRecorder?.isTypeSupported(t),
  );
  if (!found) return null;
  const canvas = document.createElement("canvas");
  canvas.width = 160;
  canvas.height = 120;
  const ctx = canvas.getContext("2d");
  const rec = new MediaRecorder(canvas.captureStream(15), { mimeType: found });
  const parts = [];
  rec.ondataavailable = (e) => e.data.size && parts.push(e.data);
  const stopped = new Promise((ok) => {
    rec.onstop = ok;
  });
  let frame = 0;
  const draw = setInterval(() => {
    ctx.fillStyle = `hsl(${(frame++ * 24) % 360} 70% 50%)`;
    ctx.fillRect(0, 0, 160, 120);
    ctx.fillStyle = "#fff";
    ctx.fillRect(10 + frame * 6, 50, 20, 20);
  }, 66);
  rec.start();
  await new Promise((ok) => setTimeout(ok, 1100));
  clearInterval(draw);
  rec.stop();
  await stopped;
  const ext = found.startsWith("video/mp4") ? "mp4" : "webm";
  return { blob: new Blob(parts, { type: `video/${ext}` }), ext };
}

function sleep(ms) {
  return new Promise((ok) => setTimeout(ok, ms));
}

async function smoke() {
  const rows = [];
  const row = (step, format, ok, detail = "") => rows.push({ step, format, ok: !!ok, detail: String(detail) });
  const step = async (name, format, run) => {
    try {
      row(name, format, true, (await run()) ?? "");
    } catch (e) {
      row(name, format, false, e?.message ?? e);
    }
  };
  const finish = () => {
    console.table(rows);
    const result = { failed: rows.filter((r) => !r.ok).length, rows };
    globalThis.__smokeResult = result;
    return result;
  };

  // The page's build folder: every script of it is named /v/<build>/js/..., and the engine must be that build's.
  const build = [...document.querySelectorAll("script[src], link[href]")]
    .map((n) => n.src || n.href)
    .map((u) => /^(https?:\/\/[^/]+\/v\/[0-9a-f]+\/)js\//.exec(u)?.[1])
    .find(Boolean);
  if (!build) {
    row("setup", "-", false, "no /v/<build>/js/ script on this page: open /library signed in, then run again");
    return finish();
  }
  const load = (path) => import(`${build}js/${path}`);
  const [{ createApi }, { createUploader }, { build: treeOf }, { sourceOf }] = await Promise.all([
    load("core/api.js"),
    load("core/upload.js"),
    load("library/tree.js"),
    load("library/source.js"),
  ]);
  const api = createApi();

  const send = async (method, path, body) => {
    const reply = await api.call(method, path, { body, headers: { "Idempotency-Key": crypto.randomUUID() } });
    if (!reply.ok)
      throw new Error(
        `${method} ${path.replace(/[0-9a-f-]{20,}/g, ":id")}: ${reply.status ?? reply.error} ${reply.code ?? ""}`,
      );
    if (reply.value?.refused?.length) throw new Error(`${path}: refused ${JSON.stringify(reply.value.refused)}`);
    return reply.value;
  };
  const read = async () => {
    const reply = await api.call("GET", "/api/library/tree", { timeout: 20_000 });
    if (!reply.ok) throw new Error(`read: ${reply.status ?? reply.error}`);
    return reply.value;
  };
  const find = (a, id) => {
    for (const [where, files, folders] of [
      ["live", a.files, a.folders],
      ["trash", a.trash.files, a.trash.folders],
    ]) {
      const file = files.find((f) => f.id === id);
      if (file) return { where, file: true, row: file, parent: file.folderId ?? null };
      const folder = folders.find((f) => f.id === id);
      if (folder) return { where, file: false, row: folder, parent: folder.parentId ?? null };
    }
    return null;
  };
  const inside = (a, id, root) => {
    for (let at = id, hops = 0; at && hops < 40; hops++) {
      if (at === root) return true;
      at = find(a, at)?.parent ?? null;
    }
    return false;
  };
  const must = (cond, what) => {
    if (!cond) throw new Error(what);
  };
  // A file origin link: no cookie, no referrer. The body is dropped unless asked for.
  const fetchLink = async (url, keep) => {
    const res = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store" });
    if (!keep || !res.ok) await res.body?.cancel();
    return res;
  };
  const mint = async (id, asset) => {
    const v = await send("POST", `/api/library/${id}/preview`, { asset });
    return String(v.base);
  };
  // The first of a source's links that answers 200: what the page, and a screen's Present, read of a file.
  const shown = async (id, source, keep) => {
    const base = await mint(id, source.asset);
    const rels = source.show === "pages" ? ["slides.json"] : source.rels;
    const seen = [];
    for (const rel of rels) {
      const res = await fetchLink(rel ? `${base}/${rel}` : base, keep);
      seen.push(`${rel || "original"} ${res.status}`);
      if (res.status === 200) return { res, rel, seen };
    }
    throw new Error(`${source.show}: ${seen.join(", ")}`);
  };

  const first = await read();
  if (first.switches?.uploads !== "on") {
    row("setup", "-", false, "uploads are switched off");
    return finish();
  }

  // 1. The folder and the fixtures.
  // A name takes no ":" (shared/file-name.js nameRefusal), so the time is HH.MM.SS.
  const name = `Smoke Test ${new Date().toTimeString().slice(0, 8).replaceAll(":", ".")}`;
  let smokeId = "";
  await step("folder", "-", async () => {
    smokeId = (await send("POST", "/api/library/folders", { name, parentId: null })).id;
    must(find(await read(), smokeId)?.row.name === name, "folder not listed");
    return name;
  });
  if (!smokeId) return finish();

  const clip = await clipFile().catch(() => null);
  const made = [
    ["png", await pictureFile("image/png")],
    ["jpg", await pictureFile("image/jpeg")],
    ["pdf", pdfFile()],
    ["docx", docxFile()],
    ["pptx", pptxFile()],
    ...(clip ? [[clip.ext, clip.blob]] : []),
  ];
  const files = made.map(([ext, blob]) => new File([blob], `smoke.${ext}`, { type: blob.type }));
  if (clip) row("fixture", clip.ext, true, `MediaRecorder ${clip.blob.type}, ${clip.blob.size} bytes`);
  else row("fixture", "mp4", false, "this browser records neither mp4 nor webm");

  // 2. Upload through the page's engine.
  const byExt = new Map();
  let over = () => {};
  const settled = new Promise((ok) => {
    over = ok;
  });
  const up = createUploader({
    onChange(batch) {
      for (const f of batch.files) byExt.set(f.name.split(".").pop(), f);
      if (!batch.active) over();
    },
  });
  up.add(files, smokeId);
  const timeout = sleep(180_000).then(() => "timeout");
  const raced = await Promise.race([settled, timeout]);
  if (raced === "timeout") for (const f of byExt.values()) up.cancel(f.id);
  const ids = new Map();
  for (const file of files) {
    const ext = file.name.split(".").pop();
    const f = byExt.get(ext);
    const saved = f?.state === "saved" || f?.state === "unsettled";
    row("uploaded", ext, saved && f.fileId, `${f?.state ?? "never started"}${f?.error ? ` ${f.error}` : ""}`);
    if (saved && f.fileId) ids.set(ext, f.fileId);
  }

  // 3. Converted, then thumbnail, preview and download of each.
  // A user's conversions run a few at a time and a full queue shows as "preparing", so a file waits behind those
  // uploaded before it: its time to settle grows with its place, and the state it ends in is reported.
  const t0 = Date.now();
  const due = new Map([...ids.keys()].map((ext, place) => [ext, t0 + 90_000 + 60_000 * place]));
  const settledAt = new Map();
  for (;;) {
    const a = await read();
    for (const [ext, id] of ids) {
      if (["ready", "failed"].includes(find(a, id)?.row.derived?.state)) settledAt.set(ext, Date.now() - t0);
    }
    if ([...ids.keys()].every((ext) => settledAt.has(ext) || Date.now() > due.get(ext))) break;
    await sleep(3000);
  }
  const answer = await read();
  const items = treeOf(answer, Date.now());
  for (const [ext, id] of ids) {
    const wire = find(answer, id)?.row;
    const state = wire?.derived?.state;
    const waited = `${Math.round((settledAt.get(ext) ?? Date.now() - t0) / 1000)}s`;
    row(
      "converted",
      ext,
      state === "ready",
      state === "failed" ? `failed ${wire.derived.code ?? ""} after ${waited}` : `${state ?? "gone"} after ${waited}`,
    );
    const item = items.byId.get(id);
    const source = item && sourceOf(item);
    await step("thumbnail", ext, async () => {
      must(wire?.thumb, "the library gave no thumbnail link");
      const res = await fetchLink(wire.thumb);
      const type = res.headers.get("Content-Type") ?? "";
      must(res.status === 200 && type.startsWith("image/"), `${res.status} ${type}`);
      return `${res.status} ${type}`;
    });
    await step("preview", ext, async () => {
      must(source && source.show !== "none", "the page offers no preview of this file");
      return `${source.show}: ${(await shown(id, source)).seen.at(-1)}`;
    });
    // What a screen's Present loads of a library photo or film: the rendition its view link serves (seam: file source).
    if (["jpg", "mp4", "webm"].includes(ext)) {
      await step("present", ext, async () => {
        must(["image", "video"].includes(source?.show), `the page shows it as ${source?.show}`);
        const { res, rel } = await shown(id, source, true);
        const type = res.headers.get("Content-Type") ?? "";
        const bytes = (await res.arrayBuffer()).byteLength;
        const want = rel.endsWith(".jpg") ? "image/jpeg" : rel.endsWith(".mp4") ? "video/mp4" : `${source.show}/`;
        must(type.startsWith(want) && bytes > 0, `${type}, ${bytes} bytes`);
        return `${rel || "original"}: ${type}, ${bytes} bytes`;
      });
    }
    if (ext === "pptx") {
      await step("slides", ext, async () => {
        must(source?.show === "pages", `the page shows it as ${source?.show}`);
        const meta = await (await shown(id, source, true)).res.json();
        const counts = [meta.total, meta.rendered, meta.pages?.length];
        must(
          counts.every((n) => n === PPTX_SLIDES),
          `slides.json counts ${counts} for ${PPTX_SLIDES} slide`,
        );
        return `${PPTX_SLIDES} page`;
      });
    }
    await step("download", ext, async () => {
      const res = await fetchLink(await mint(id, "original"), true);
      must(res.status === 200, `status ${res.status}`);
      const got = (await res.arrayBuffer()).byteLength;
      const sent = files.find((f) => f.name.endsWith(`.${ext}`)).size;
      must(got === sent, `original is ${got} bytes, uploaded ${sent}`);
      return `original, ${got} bytes, equal to the upload`;
    });
  }

  // 4. Writes, each checked in a fresh read.
  const at = async (id) => find(await read(), id);
  const png = ids.get("png");
  const jpg = ids.get("jpg");
  const pdf = ids.get("pdf");
  let subId = "";
  if (pdf) {
    await step("rename", "pdf", async () => {
      await send("PATCH", `/api/library/${pdf}`, { name: "smoke-renamed" });
      const now = (await at(pdf))?.row.name;
      must(now === "smoke-renamed.pdf", `named ${now}`);
      return now;
    });
    await step("move", "pdf", async () => {
      subId = (await send("POST", "/api/library/folders", { name: "Sub", parentId: smokeId })).id;
      await send("POST", "/api/library/move", { files: [pdf], folders: [], to: subId, onClash: "keep_both" });
      must((await at(pdf))?.parent === subId, "not in the subfolder");
    });
    await step("undo move", "pdf", async () => {
      await send("POST", "/api/library/move", { files: [pdf], folders: [], to: smokeId, onClash: "keep_both" });
      must((await at(pdf))?.parent === smokeId, "not back in the smoke folder");
    });
  }
  for (const [label, id, ext] of [
    ["undo", png, "png"],
    ["restore", jpg, "jpg"],
  ]) {
    if (!id) continue;
    await step("trash", ext, async () => {
      await send("POST", "/api/library/trash", { files: [id], folders: [] });
      must((await at(id))?.where === "trash", "not in the trash");
    });
    await step(label, ext, async () => {
      await send("POST", "/api/library/restore", { files: [id], folders: [] });
      const now = await at(id);
      must(now?.where === "live" && now.parent === smokeId, `${now?.where} in ${now?.parent}`);
    });
  }

  // 5. Delete Now: only ids this run made, each checked to sit inside the smoke folder.
  await step("delete now", "-", async () => {
    await send("POST", "/api/library/trash", { files: [], folders: [smokeId] });
    const a = await read();
    must(find(a, smokeId)?.where === "trash", "the smoke folder did not reach the trash");
    const mine = [...ids.values()];
    const body = {
      ids: mine.filter((id) => find(a, id)?.where === "trash"),
      folders: [subId, smokeId].filter((id) => id && find(a, id)?.where === "trash"),
    };
    const every = [...body.ids, ...body.folders];
    must(a.trash.folders.find((f) => f.id === smokeId)?.name.startsWith("Smoke Test "), "not a smoke folder");
    must(every.includes(smokeId), "the smoke folder is not in the request");
    for (const id of every) must(inside(a, id, smokeId), `${id} is not inside the smoke folder: refused`);
    console.log(`bloop smoke: Delete Now of "${name}", ${every.length} items`);
    const out = await send("POST", "/api/library/trash/delete", body);
    must(out.done?.includes(smokeId), "the server did not take the smoke folder");
    const left = find(await read(), smokeId);
    return left ? "taken, purge pending" : "gone";
  });

  return finish();
}

smoke();
