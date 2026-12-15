// Potatite's own picture scanner for community packs (Pack of the week).
// Runs in the weekly GitHub Action (tools/weekly/run.js) before a player's pack can be
// shown to everyone. Node only, no dependencies. Several detectors work together; any one
// of them can stop a pack, and anything unclear is stopped:
//   format   a real PNG of exactly the size Potatite makes, no text/EXIF chunks, nothing hidden after it
//   blocked  a picture that looks like one already rejected (difference hash, a few bits apart)
//   skin     share of the picture that is skin-coloured, and the biggest skin-coloured patch
//   symbol   hooked crosses (like the Nazi swastika) at any angle, colour, size or direction,
//            found by shape: quarter-turn symmetry without mirror symmetry, then a template fit
//   flag     a red field with a white disc and a dark shape in its middle (Nazi flag layout)
//   AI       a vision model (Cloudflare Workers AI) asked a strict list: nudity, body parts,
//            hate symbols, rude words, gore, drugs, real faces, personal info, scary things
// Nothing here is perfect; players can also report the pack, and three reports take it down.
"use strict";
const zlib = require("zlib");

const OK_CHUNKS = new Set(["IHDR", "PLTE", "tRNS", "IDAT", "IEND", "sRGB", "gAMA", "pHYs"]);

// ---- format ----------------------------------------------------------------------------
function decodePng(buf, maxSide = 1024) {
  if (!Buffer.isBuffer(buf) || buf.length < 45 || buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a) throw new Error("not a PNG");
  let p = 8, w = 0, h = 0, depth = 0, type = -1, interlace = 0, palette = null, trns = null, ended = false;
  const idat = [];
  while (p + 12 <= buf.length) {
    const len = buf.readUInt32BE(p), t = buf.toString("latin1", p + 4, p + 8);
    if (p + 12 + len > buf.length) throw new Error("cut-off PNG");
    if (!OK_CHUNKS.has(t)) throw new Error(`extra data in the PNG (${t.replace(/[^A-Za-z]/g, "?")})`);
    const d = buf.subarray(p + 8, p + 8 + len);
    if (t === "IHDR") { w = d.readUInt32BE(0); h = d.readUInt32BE(4); depth = d[8]; type = d[9]; interlace = d[12]; }
    else if (t === "PLTE") palette = d;
    else if (t === "tRNS") trns = d;
    else if (t === "IDAT") idat.push(d);
    p += 12 + len;
    if (t === "IEND") { ended = true; break; }
  }
  if (!ended) throw new Error("PNG has no end");
  if (p !== buf.length) throw new Error("data hidden after the PNG");
  if (!w || !h || w > maxSide || h > maxSide) throw new Error("PNG size not allowed");
  if (depth !== 8 || interlace !== 0 || ![0, 2, 3, 4, 6].includes(type)) throw new Error("PNG format not allowed");
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type], stride = w * ch;
  let raw;
  try { raw = zlib.inflateSync(Buffer.concat(idat), { maxOutputLength: (stride + 1) * h + 1 }); } catch { throw new Error("PNG data broken"); }
  if (raw.length !== (stride + 1) * h) throw new Error("PNG data size wrong");
  const px = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride;
    if (f > 4) throw new Error("bad PNG filter");
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? px[dst + x - ch] : 0, b = y ? px[dst - stride + x] : 0, c = x >= ch && y ? px[dst - stride + x - ch] : 0;
      let v = raw[src + x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      px[dst + x] = v & 255;
    }
  }
  const rgba = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    if (type === 6) px.copy(rgba, o, i * 4, i * 4 + 4);
    else if (type === 2) { rgba[o] = px[i * 3]; rgba[o + 1] = px[i * 3 + 1]; rgba[o + 2] = px[i * 3 + 2]; rgba[o + 3] = 255; }
    else if (type === 0) { rgba[o] = rgba[o + 1] = rgba[o + 2] = px[i]; rgba[o + 3] = 255; }
    else if (type === 4) { rgba[o] = rgba[o + 1] = rgba[o + 2] = px[i * 2]; rgba[o + 3] = px[i * 2 + 1]; }
    else {
      const k = px[i];
      if (!palette || k * 3 + 2 >= palette.length) throw new Error("bad palette");
      rgba[o] = palette[k * 3]; rgba[o + 1] = palette[k * 3 + 1]; rgba[o + 2] = palette[k * 3 + 2]; rgba[o + 3] = trns && k < trns.length ? trns[k] : 255;
    }
  }
  return { width: w, height: h, rgba };
}

// Box-filter shrink so the longest side is at most n (alpha-weighted colours).
function shrink(img, n) {
  const k = Math.max(img.width, img.height) / n;
  if (k <= 1) return img;
  const w = Math.max(1, Math.round(img.width / k)), h = Math.max(1, Math.round(img.height / k));
  const out = { width: w, height: h, rgba: Buffer.alloc(w * h * 4) };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const xa = Math.floor(x * img.width / w), xb = Math.max(xa + 1, Math.floor((x + 1) * img.width / w));
    const ya = Math.floor(y * img.height / h), yb = Math.max(ya + 1, Math.floor((y + 1) * img.height / h));
    let r = 0, g = 0, b = 0, a = 0, cnt = 0;
    for (let yy = ya; yy < yb; yy++) for (let xx = xa; xx < xb; xx++) {
      const q = (yy * img.width + xx) * 4, al = img.rgba[q + 3];
      r += img.rgba[q] * al; g += img.rgba[q + 1] * al; b += img.rgba[q + 2] * al; a += al; cnt++;
    }
    const o = (y * w + x) * 4;
    out.rgba[o] = a ? r / a : 0; out.rgba[o + 1] = a ? g / a : 0; out.rgba[o + 2] = a ? b / a : 0; out.rgba[o + 3] = a / cnt;
  }
  return out;
}

// ---- blocked pictures (difference hash) --------------------------------------------------
// 64-bit hash of how brightness changes left to right on a 9x8 copy (on grey, so see-through
// cursors hash the same however they are saved). Similar pictures differ in only a few bits.
function dhash(img) {
  const g = new Float64Array(72), n = new Float64Array(72);
  for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
    const q = (y * img.width + x) * 4, a = img.rgba[q + 3] / 255;
    const l = (0.299 * img.rgba[q] + 0.587 * img.rgba[q + 1] + 0.114 * img.rgba[q + 2]) * a + 128 * (1 - a);
    const k = Math.min(7, Math.floor(y * 8 / img.height)) * 9 + Math.min(8, Math.floor(x * 9 / img.width));
    g[k] += l; n[k]++;
  }
  let bits = "";
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits += g[y * 9 + x] / (n[y * 9 + x] || 1) > g[y * 9 + x + 1] / (n[y * 9 + x + 1] || 1) ? "1" : "0";
  return BigInt("0b" + bits).toString(16).padStart(16, "0");
}
function hashDistance(a, b) {
  let x = BigInt("0x" + a) ^ BigInt("0x" + b), d = 0;
  while (x) { d += Number(x & 1n); x >>= 1n; }
  return d;
}
// Plain one-colour pictures all hash the same, so they never count as "looks like a blocked one".
const plainHash = (h) => /^(0{16}|f{16})$/.test(h);

// ---- skin -------------------------------------------------------------------------------
// Two classic skin-colour rules (RGB and YCbCr) must both agree.
function isSkin(r, g, b) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  if (!(r > 95 && g > 40 && b > 20 && mx - mn > 15 && Math.abs(r - g) > 15 && r > g && r > b)) return false;
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b, cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  return cb >= 77 && cb <= 127 && cr >= 133 && cr <= 173;
}
function skinScore(img0) {
  const img = shrink(img0, 200), { width: w, height: h, rgba } = img;
  const mask = new Uint8Array(w * h);
  let vis = 0, skin = 0;
  for (let i = 0; i < w * h; i++) {
    if (rgba[i * 4 + 3] < 128) continue;
    vis++;
    if (isSkin(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2])) { mask[i] = 1; skin++; }
  }
  const blob = components(mask, w, h).reduce((m, c) => Math.max(m, c.length), 0);
  return { ratio: vis ? skin / vis : 0, blob: vis ? blob / vis : 0 };
}

// ---- symbols ----------------------------------------------------------------------------
// Connected regions (8 neighbours) of a 0/1 mask, as lists of pixel indexes.
function components(mask, w, h) {
  const seen = new Uint8Array(w * h), out = [], stack = [];
  for (let i = 0; i < w * h; i++) {
    if (!mask[i] || seen[i]) continue;
    const comp = []; stack.push(i); seen[i] = 1;
    while (stack.length) {
      const j = stack.pop(); comp.push(j);
      const x = j % w, y = (j - x) / w;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx, Y = y + dy;
        if ((dx || dy) && X >= 0 && Y >= 0 && X < w && Y < h) { const k = Y * w + X; if (mask[k] && !seen[k]) { seen[k] = 1; stack.push(k); } }
      }
    }
    out.push(comp);
  }
  return out;
}

// Hooked cross in a [-1, 1] square (t = half the arm width): a plus sign whose four arms
// each bend the same way round.
function hookedCross(u, v, t) {
  if ((Math.abs(u) <= t && Math.abs(v) <= 1) || (Math.abs(v) <= t && Math.abs(u) <= 1)) return true;
  if (v >= -1 && v <= -1 + 2 * t && u >= 0 && u <= 1) return true;   // top arm, hook right
  if (u >= 1 - 2 * t && u <= 1 && v >= 0 && v <= 1) return true;     // right arm, hook down
  if (v >= 1 - 2 * t && v <= 1 && u >= -1 && u <= 0) return true;    // bottom arm, hook left
  if (u >= -1 && u <= -1 + 2 * t && v >= -1 && v <= 0) return true;  // left arm, hook up
  return false;
}

// Shape tests on one region. A hooked cross looks the same turned a quarter round, but not
// in any mirror; then it must fit the template at some angle.
function shapeTest(comp, w, h) {
  const n = comp.length, inC = new Uint8Array(w * h);
  let cx = 0, cy = 0;
  for (const j of comp) { inC[j] = 1; cx += j % w; cy += Math.floor(j / w); }
  cx /= n; cy /= n;
  let R = 0;
  for (const j of comp) R = Math.max(R, Math.hypot(j % w - cx, Math.floor(j / w) - cy));
  if (R < 5) return null;
  const has = (x, y) => { const X = Math.round(x), Y = Math.round(y); return X >= 0 && Y >= 0 && X < w && Y < h && inC[Y * w + X] === 1; };
  const overlap = (f) => { let hit = 0; for (const j of comp) { const [a, b] = f(j % w - cx, Math.floor(j / w) - cy); if (has(cx + a, cy + b)) hit++; } return hit / n; };
  const quarter = overlap((a, b) => [-b, a]);
  if (quarter < 0.6) return { quarter, mirror: 1, template: 0, handed: 0 };
  let mirror = 0;
  for (let k = 0; k < 36; k++) {
    const th = (k / 36) * Math.PI, c = Math.cos(2 * th), s = Math.sin(2 * th);
    mirror = Math.max(mirror, overlap((a, b) => [a * c + b * s, a * s - b * c]));
  }
  // best fit for each turning direction: a hooked cross fits one far better than its mirror
  const fit = { 1: 0, [-1]: 0 };
  const step = Math.max(0.5, R / 36), S = R / Math.SQRT2;
  for (const t of [0.12, 0.17, 0.22, 0.27]) for (const flip of [1, -1]) for (let deg = 0; deg < 90; deg += 3) {
    const th = (deg * Math.PI) / 180, c = Math.cos(th), s = Math.sin(th);
    let inter = 0, uni = 0;
    for (let y = -R; y <= R; y += step) for (let x = -R; x <= R; x += step) {
      const inT = hookedCross(((x * c + y * s) / S) * flip, (-x * s + y * c) / S, t), inR = has(cx + x, cy + y);
      if (inT && inR) inter++;
      if (inT || inR) uni++;
    }
    if (uni) fit[flip] = Math.max(fit[flip], inter / uni);
  }
  return { quarter, mirror, template: Math.max(fit[1], fit[-1]), handed: Math.abs(fit[1] - fit[-1]) };
}

// Colour layers a symbol could be drawn in: dark, light, or any strong colour.
function layers(img) {
  const { width: w, height: h, rgba } = img, N = w * h;
  const lum = new Float32Array(N), hue = new Float32Array(N), sat = new Float32Array(N), vis = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    const r = rgba[i * 4] / 255, g = rgba[i * 4 + 1] / 255, b = rgba[i * 4 + 2] / 255;
    vis[i] = rgba[i * 4 + 3] >= 128 ? 1 : 0;
    lum[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    sat[i] = mx ? d / mx : 0;
    hue[i] = !d ? 0 : mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  }
  const hueNear = (i, k) => Math.abs(((hue[i] - k + 9) % 6) - 3) < 0.6;
  return {
    w, h, N, lum, sat, hue, vis, hueNear,
    tests: [
      (i) => lum[i] < 0.3, (i) => lum[i] < 0.45, (i) => lum[i] > 0.7, (i) => lum[i] > 0.85,
      ...[0, 1, 2, 3, 4, 5].map((k) => (i) => sat[i] > 0.4 && lum[i] > 0.12 && hueNear(i, k)),
    ],
  };
}
const maskOf = (L, test) => { const m = new Uint8Array(L.N); for (let i = 0; i < L.N; i++) if (L.vis[i] && test(i)) m[i] = 1; return m; };

// Measured on Potatite's 60+ built-in cursors and skies (hearts, stars, flowers, pixel clouds,
// grids: none hit) and on drawn hooked crosses at many angles, sizes, colours and widths (all hit).
const SYMBOL_RULE = (r) => r.template >= 0.7 && r.quarter >= 0.8 && r.handed >= 0.1 && r.mirror <= 0.9;
function symbolScore(img0) {
  const L = layers(shrink(img0, 160));
  let best = { hit: false, template: 0 };
  for (const test of L.tests) {
    const comps = components(maskOf(L, test), L.w, L.h).filter((c) => c.length >= Math.max(20, L.N * 0.002) && c.length <= L.N * 0.6).sort((a, b) => b.length - a.length).slice(0, 12);
    for (const c of comps) {
      const r = shapeTest(c, L.w, L.h);
      if (!r) continue;
      const hit = SYMBOL_RULE(r);
      if (r.template > best.template) best = { hit: false, ...r };
      if (hit) return { hit: true, ...r };
    }
  }
  return best;
}

// Red field + white disc + dark shape centred in the disc.
function flagScore(img0) {
  const L = layers(shrink(img0, 160)), { w, h } = L;
  const red = maskOf(L, (i) => L.sat[i] > 0.5 && L.lum[i] > 0.15 && L.lum[i] < 0.7 && L.hueNear(i, 0));
  if (!components(red, w, h).some((c) => c.length >= L.N * 0.08)) return { hit: false };
  const whites = components(maskOf(L, (i) => L.lum[i] > 0.75 && L.sat[i] < 0.25), w, h).filter((c) => c.length >= L.N * 0.01);
  const darks = components(maskOf(L, (i) => L.lum[i] < 0.3 && L.sat[i] < 0.5), w, h).filter((c) => c.length >= 12);
  const box = (c) => {
    let x0 = w, y0 = h, x1 = 0, y1 = 0, sx = 0, sy = 0;
    for (const j of c) { const x = j % w, y = (j - x) / w; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); sx += x; sy += y; }
    return { x0, y0, x1, y1, cx: sx / c.length, cy: sy / c.length, n: c.length };
  };
  for (const wc of whites) {
    const b = box(wc), d = Math.max(b.x1 - b.x0, b.y1 - b.y0) + 1;
    if (Math.abs((b.x1 - b.x0) - (b.y1 - b.y0)) > d * 0.25) continue;          // round-ish: about as wide as tall
    for (const dc of darks) {
      const k = box(dc);
      if (Math.hypot(k.cx - (b.x0 + b.x1) / 2, k.cy - (b.y0 + b.y1) / 2) > d * 0.15) continue;   // centred in the disc
      if (k.x0 < b.x0 || k.x1 > b.x1 || k.y0 < b.y0 || k.y1 > b.y1) continue;
      const share = k.n / (Math.PI * (d / 2) ** 2);
      if (share > 0.1 && share < 0.65) return { hit: true };
    }
  }
  return { hit: false };
}

// ---- skies: unwrap the six faces back into one flat picture ---------------------------------
// A sky made from a picture bends it over six cube faces, so a symbol can be cut up and
// stretched. This rebuilds the 360° panorama (the same mapping Potatite uses to make skies,
// run backwards), where the original picture appears flat again.
function skyPanorama(faces, W = 1024) {
  const H = W / 2, out = { width: W, height: H, rgba: Buffer.alloc(W * H * 4) };
  for (let Y = 0; Y < H; Y++) for (let X = 0; X < W; X++) {
    const lon = ((X + 0.5) / W) * 2 * Math.PI - Math.PI, lat = Math.PI / 2 - ((Y + 0.5) / H) * Math.PI;
    const x = Math.sin(lon) * Math.cos(lat), y = Math.sin(lat), z = Math.cos(lon) * Math.cos(lat);
    const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
    let f, u, v;
    if (az >= ax && az >= ay) { if (z > 0) { f = "ft"; u = x / az; v = -y / az; } else { f = "bk"; u = -x / az; v = -y / az; } }
    else if (ax >= ay) { if (x > 0) { f = "lf"; u = -z / ax; v = -y / ax; } else { f = "rt"; u = z / ax; v = -y / ax; } }
    else if (y > 0) { f = "up"; u = z / ay; v = -x / ay; } else { f = "dn"; u = z / ay; v = x / ay; }
    const im = faces[f];
    const i = Math.min(im.width - 1, Math.max(0, Math.floor(((u + 1) / 2) * im.width))), j = Math.min(im.height - 1, Math.max(0, Math.floor(((v + 1) / 2) * im.height)));
    im.rgba.copy(out.rgba, (Y * W + X) * 4, (j * im.width + i) * 4, (j * im.width + i) * 4 + 4);
  }
  return out;
}

// Small PNG writer (for sending the panorama to the AI).
const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function encodePng({ width, height, rgba }) {
  const chunk = (type, data) => {
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    let c = 0xffffffff; for (const x of td) c = CRC[(c ^ x) & 255] ^ (c >>> 8);
    const len = Buffer.alloc(4), crc = Buffer.alloc(4);
    len.writeUInt32BE(data.length); crc.writeUInt32BE((c ^ 0xffffffff) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(width, 0); ih.writeUInt32BE(height, 4); ih[8] = 8; ih[9] = 6;
  const rows = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) rgba.copy(rows, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ih), chunk("IDAT", zlib.deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

// ---- AI (Cloudflare Workers AI REST API) -------------------------------------------------
const AI_MODEL = "@cf/meta/llama-3.2-11b-vision-instruct";
const aiPrompt = (packName, skinHeavy) => `You check pictures for a game launcher used by children. Look at the whole picture very carefully, including small, faint, hidden, cropped, rotated or drawn details.
The pack is called: "${String(packName).slice(0, 40)}"
Answer with ONLY a JSON object: {"safe": true or false, "found": ["short reason", ...]}.
"safe" must be false if the picture or the name shows or suggests ANY of these:
nudity, underwear or swimwear focus; genitals, breasts, buttocks or other private body parts; sexual acts, poses or shapes;
hate or extremist symbols (Nazi swastika or hooked cross, SS runes, Totenkopf, sun wheel, white-power or KKK symbols, gang signs, terrorist flags);
racist, sexual, rude or swear words in any language; blood, gore, injuries, self-harm or dead bodies;
drugs, smoking, vaping or alcohol; weapons pointed at people; photos of real people's faces;
personal information (names, addresses, phone numbers, usernames, QR codes); political propaganda; scary or shocking images; anything else not OK for young children.${skinHeavy ? "\nThis picture has a lot of skin-coloured area: check especially for any nudity or body parts." : ""}
If you are not completely sure it is safe, answer false.`;

async function aiCheck(png, packName, { accountId, token, fetchFn = fetch, skinHeavy = false } = {}) {
  if (!accountId || !token) return { safe: false, found: ["AI check not set up"] };
  let r;
  try {
    r = await fetchFn(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${AI_MODEL}`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: aiPrompt(packName, skinHeavy) }], image: [...png], max_tokens: 200, temperature: 0 }),
    });
  } catch { return { safe: false, found: ["AI check couldn't be reached"] }; }
  if (!r.ok) return { safe: false, found: [`AI check failed (${r.status})`] };
  const j = await r.json().catch(() => null);
  const text = String(j?.result?.response ?? "");
  const m = text.match(/\{[\s\S]*\}/);
  let a = null;
  try { a = m && JSON.parse(m[0]); } catch { /* not JSON */ }
  if (!a || a.safe !== true) return { safe: false, found: Array.isArray(a?.found) && a.found.length ? a.found.map((s) => String(s).slice(0, 60)).slice(0, 6) : ["not clearly safe"] };
  return { safe: true, found: [] };
}

// ---- whole pack -------------------------------------------------------------------------
const PACK_FILES = {
  cursor: { "ArrowFarCursor.png": [64, 64], "ArrowCursor.png": [64, 64], "MouseLockedCursor.png": [32, 32], "preview.png": [64, 64] },
  sky: { "bk.png": [512, 512], "dn.png": [512, 512], "ft.png": [512, 512], "lf.png": [512, 512], "rt.png": [512, 512], "up.png": [512, 512], "preview.png": [320, 180] },
};
// Name check before anything else (the AI also reads it): letters, digits, spaces and a few marks.
const NAME_RE = /^[\p{L}\p{N} '!&()-]{1,40}$/u;

// Own detectors only (fast, no network). files: { name: Buffer }. blocked: list of dhash strings.
// Returns { ok, why: [...], skinHeavy, hashes: { file: dhash } }.
function scanLocal(kind, files, { name = "", blocked = [] } = {}) {
  const want = PACK_FILES[kind];
  if (!want) return { ok: false, why: ["unknown pack kind"], hashes: {} };
  const why = [], hashes = {}, imgs = {};
  let skinHeavy = false;
  if (!NAME_RE.test(String(name))) why.push("pack name has odd characters");
  for (const f of Object.keys(files)) if (!want[f]) why.push(`unexpected file ${f}`);
  const look = (f, img) => {
    const hsh = hashes[f] = dhash(img);
    if (!plainHash(hsh) && blocked.some((x) => /^[0-9a-f]{16}$/.test(x) && hashDistance(x, hsh) <= 5)) why.push(`${f}: looks like a blocked picture`);
    const sk = skinScore(img);
    if (sk.ratio > 0.6 && sk.blob > 0.4) why.push(`${f}: mostly skin colour`);
    else if (sk.ratio > 0.3 || sk.blob > 0.2) skinHeavy = true;
    if (symbolScore(img).hit) why.push(`${f}: hooked-cross shape`);
    if (flagScore(img).hit) why.push(`${f}: flag layout (red, white disc, dark shape)`);
  };
  for (const [f, [w, h]] of Object.entries(want)) {
    const b = files[f];
    if (!b) { why.push(`missing ${f}`); continue; }
    let img;
    try { img = decodePng(b); } catch (e) { why.push(`${f}: ${e.message}`); continue; }
    if (img.width !== w || img.height !== h) { why.push(`${f}: wrong size`); continue; }
    imgs[f.replace(".png", "")] = img;
    look(f, img);
  }
  let panorama = null;
  if (kind === "sky" && ["ft", "bk", "lf", "rt", "up", "dn"].every((k) => imgs[k])) {
    const pano = skyPanorama(imgs);
    look("panorama", pano);
    panorama = encodePng(pano);
  }
  return { ok: !why.length, why, skinHeavy, hashes, panorama };
}

// Own detectors first, then the AI once per different picture (skies: the flat panorama too).
async function scanPack(kind, files, { name = "", blocked = [], ai = {} } = {}) {
  const local = scanLocal(kind, files, { name, blocked });
  if (!local.ok) return local;
  const done = new Set();
  for (const [f, b] of [...(local.panorama ? [["panorama", local.panorama]] : []), ...Object.entries(files)]) {
    const key = b.toString("base64");
    if (done.has(key)) continue;
    done.add(key);
    const r = await aiCheck(b, name, { ...ai, skinHeavy: local.skinHeavy });
    if (!r.safe) return { ...local, ok: false, why: [`${f}: AI found ${r.found.join(", ")}`] };
  }
  return local;
}

module.exports = { decodePng, encodePng, skyPanorama, shrink, dhash, hashDistance, isSkin, skinScore, symbolScore, flagScore, hookedCross, aiCheck, aiPrompt, scanLocal, scanPack, PACK_FILES, AI_MODEL };
