// Pack gallery: lists packs/gallery.json (made by tools/make-gallery.js), this week's pack
// (packs/weekly.json) and past weeks (packs/archive.json). Picking packs builds a PT1- code,
// the same format Potatite's Share button makes; Potatite's Import reads it.
(() => {
  const KINDS = ["cursor", "sky", "font", "sound"];
  const SHORT = { cursor: "c", sky: "s", font: "f", sound: "d" };
  const DIRS = { cursor: "cursors", sky: "skies", font: "fonts", sound: "sounds" };
  const KIND_NAME = { cursor: "Cursor", sky: "Sky", font: "Font", sound: "Sounds" };
  const $ = (id) => document.getElementById(id);
  const picks = {};
  let G = null;
  let playing = null;

  // Small element helper. Text always goes in as text, never as HTML.
  function el(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
      else if (k === "text") e.textContent = v;
      else e.setAttribute(k, v === true ? "" : v);
    }
    for (const c of kids.flat()) if (c != null) e.append(c);
    return e;
  }
  const getJson = (url) => fetch(url, { cache: "no-cache" }).then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json(); });
  // Same as Node's Buffer.toString("base64url"): no padding.
  const base64url = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const weekName = (w) => { const m = /^(\d{4})-W(\d{2})$/.exec(w || ""); return m ? `${m[1]} week ${Number(m[2])}` : ""; };
  // Only pictures inside the site's own packs folder.
  const safePic = (p) => (typeof p === "string" && /^[a-z0-9-]+\/[a-z0-9._-]+\.png$/i.test(p) && !p.includes("..") ? `packs/${p}` : null);
  const nameOf = (k, id) => (id === "random" ? "Random each time" : (G[k].find((p) => p.id === id) || {}).name || id);

  function update() {
    const set = KINDS.filter((k) => picks[k]);
    for (const t of document.querySelectorAll(".g-tile[data-kind]")) {
      t.setAttribute("aria-pressed", String(picks[t.dataset.kind] === t.dataset.id));
    }
    for (const t of document.querySelectorAll(".g-tile[data-bundle]")) {
      const b = G.bundles[Number(t.dataset.bundle)];
      t.setAttribute("aria-pressed", String(KINDS.every((k) => picks[k] === b[k])));
    }
    $("picks").replaceChildren(...(set.length
      ? set.map((k) => el("span", { class: "g-pick" }, el("b", { text: `${KIND_NAME[k]}: ` }), nameOf(k, picks[k])))
      : ["Nothing picked yet. Click a pack or a bundle."]));
    const o = {};
    for (const k of set) o[SHORT[k]] = picks[k];
    $("code").value = set.length ? `PT1-${base64url(JSON.stringify(o))}` : "";
    $("copy").disabled = $("clear").disabled = !set.length;
    $("bar").classList.toggle("on", set.length > 0);
  }

  function pick(kind, id) {
    if (picks[kind] === id) delete picks[kind]; else picks[kind] = id;
    update();
  }

  function play(id, btn) {
    if (playing) { playing.audio.pause(); playing.btn.classList.remove("on"); }
    if (playing && playing.btn === btn) { playing = null; return; }
    const audio = new Audio(`packs/gallery/sounds/${id}.mp3`);
    audio.volume = 0.6;
    audio.addEventListener("ended", () => { btn.classList.remove("on"); if (playing && playing.audio === audio) playing = null; });
    audio.play().catch(() => {});
    btn.classList.add("on");
    playing = { audio, btn };
  }

  function tile(kind, p) {
    const pic = kind === "font"
      ? el("div", { class: "g-pic g-font", style: `font-family:"pf-${p.id}"`, text: "Aa Bb" })
      : el("div", { class: `g-pic g-${kind}` }, el("img", { src: `packs/gallery/${DIRS[kind]}/${p.id}.png`, alt: "", loading: "lazy" }));
    const extra = [];
    if (kind === "sound") {
      const b = el("button", { class: "g-play", type: "button", "aria-label": `Play ${p.name}`, title: "Play the jump sound",
        onclick: (e) => { e.stopPropagation(); play(p.id, b); } },
      el("span", { class: "g-tri" }));
      extra.push(b);
    }
    const lic = kind === "font"
      ? el("div", { class: "g-small" }, el("a", { class: "g-lic", href: `packs/gallery/fonts/${p.id}/${p.licenseFile}`, target: "_blank", rel: "noopener", onclick: (e) => e.stopPropagation(), text: `${p.license} license` }))
      : null;
    return el("div", { class: "g-tile", role: "button", tabindex: "0", "data-kind": kind, "data-id": p.id, "aria-pressed": "false", title: p.name,
      onclick: () => pick(kind, p.id), onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(kind, p.id); } } },
    pic, el("div", { class: "g-name" }, el("span", { text: p.name }), ...extra), lic);
  }

  function bundleTile(b, i) {
    const random = b.sky === "random";
    const pic = random
      ? el("div", { class: "g-pic g-sky g-dice" }, diceIcon())
      : el("div", { class: "g-pic g-sky" }, el("img", { src: `packs/gallery/skies/${b.sky}.png`, alt: "", loading: "lazy" }));
    const sub = random ? "A different cursor, sky, font and sounds every time you play" : KINDS.map((k) => nameOf(k, b[k])).join(" · ");
    const choose = () => {
      const on = KINDS.every((k) => picks[k] === b[k]);
      for (const k of KINDS) { if (on) delete picks[k]; else picks[k] = b[k]; }
      update();
    };
    return el("div", { class: "g-tile", role: "button", tabindex: "0", "data-bundle": String(i), "aria-pressed": "false",
      onclick: choose, onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); choose(); } } },
    pic, el("div", { class: "g-name" }, el("span", { text: b.name })), el("div", { class: "g-small", text: sub }));
  }

  function diceIcon() {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const r = document.createElementNS(ns, "rect");
    for (const [k, v] of Object.entries({ x: 3, y: 3, width: 18, height: 18, rx: 4, fill: "none", stroke: "currentColor", "stroke-width": 2 })) r.setAttribute(k, v);
    svg.append(r);
    for (const [x, y] of [[8, 8], [16, 8], [12, 12], [8, 16], [16, 16]]) {
      const c = document.createElementNS(ns, "circle");
      c.setAttribute("cx", x); c.setAttribute("cy", y); c.setAttribute("r", 1.6); c.setAttribute("fill", "currentColor");
      svg.append(c);
    }
    return svg;
  }

  function weeklyCard(w, now) {
    const pic = safePic((w.files || []).find((f) => f.name === "preview.png")?.path);
    const kind = w.kind === "sky" ? "sky" : "cursor";
    return el("div", { class: `g-week${now ? " now" : ""}` },
      el("div", { class: `g-pic g-${kind}` }, pic ? el("img", { src: pic, alt: "", loading: "lazy" }) : null),
      el("div", { class: "g-week-text" },
        el("div", { class: "g-when", text: now ? `This week · ${weekName(w.week)}` : weekName(w.week) }),
        el("div", { class: "g-week-name", text: `${String(w.name || "").slice(0, 60)} (${kind})` }),
        el("div", { class: "g-small", text: w.about ? String(w.about).slice(0, 200) : "Made by a Potatite player." })));
  }

  async function loadWeekly() {
    const [now, past] = await Promise.all([getJson("packs/weekly.json").catch(() => null), getJson("packs/archive.json").catch(() => [])]);
    // players' packs only (they carry a pack id); built-in packs are never Pack of the week
    const player = (w) => w && /^\d{4}-W\d{2}$/.test(w.week || "") && /^p[0-9a-f]{20}$/.test(w.pack || "");
    if (!player(now)) return;
    $("weekly-now").replaceChildren(weeklyCard(now, true));
    const list = (Array.isArray(past) ? past : []).filter((w) => player(w) && w.week !== now.week);
    $("past").replaceChildren(...list.map((w) => weeklyCard(w, false)));
    $("past-head").hidden = $("past-sub").hidden = !list.length;
    $("weekly").hidden = false;
  }

  async function load() {
    try { G = await getJson("packs/gallery.json"); } catch { $("err").hidden = false; return; }
    // Each font only downloads when its tile is drawn.
    const css = G.font.map((f) => `@font-face{font-family:"pf-${f.id}";src:url("packs/gallery/fonts/${f.id}/${f.file}");font-display:swap}`).join("");
    document.head.append(el("style", { text: css }));
    $("bundles").replaceChildren(...G.bundles.map(bundleTile));
    for (const k of KINDS) $(k).replaceChildren(...G[k].map((p) => tile(k, p)));
    update();
  }

  $("copy").addEventListener("click", async () => {
    const v = $("code").value;
    if (!v) return;
    try { await navigator.clipboard.writeText(v); } catch { $("code").select(); document.execCommand("copy"); }
    $("copy").textContent = "Copied";
    setTimeout(() => { $("copy").textContent = "Copy code"; }, 1600);
  });
  $("clear").addEventListener("click", () => { for (const k of KINDS) delete picks[k]; update(); });
  $("code").addEventListener("focus", (e) => e.target.select());

  load();
  loadWeekly();
})();
