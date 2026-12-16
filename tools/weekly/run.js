// Pack of the week, picked from players' packs. Run once a day by the GitHub Action in
// .github/workflows/weekly-pack.yml (free on a public repo):
//   1. If this week's community pack got 3+ reports, or its maker deleted it, take it off
//      the website (and block pictures that look like it, if it was reported).
//   2. If there's no pack for this week yet, ask the pack server for a few random packs,
//      scan each with scan.js (own detectors + AI), and publish the first one that passes
//      as packs/weekly.json + packs/<week>/. Failed ones are rejected on the server.
//   3. Keep packs/archive.json (the last 26 weeks) for the app and the website gallery.
// Usage: node tools/weekly/run.js <site folder>
// Env: POTATITE_API (https://…workers.dev/v1/), POTATITE_ADMIN_KEY, CF_ACCOUNT_ID, CF_AI_TOKEN
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const scan = require("./scan");

let PACKS = path.join(path.resolve(process.argv[2] || "."), "packs");
const KEEP_WEEKS = 26;
const REPORTS_TO_REMOVE = 3;
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");

function isoWeek(d = new Date()) {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - dayNum);
  const y = t.getUTCFullYear(), w = Math.ceil(((t - Date.UTC(y, 0, 1)) / 864e5 + 1) / 7);
  return `${y}-W${String(w).padStart(2, "0")}`;
}
const readJson = (f, fb) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return fb; } };
const writeJson = (f, o) => fs.writeFileSync(f, JSON.stringify(o, null, 2) + "\n");
const folderOf = (e) => (e.files?.[0]?.path || "").split("/")[0];

function makeApi({ base, key, fetchFn = fetch }) {
  const call = async (p, opts = {}) => {
    const r = await fetchFn(new URL(p, base), { ...opts, headers: { authorization: `Bearer ${key}`, ...(opts.body ? { "content-type": "application/json" } : {}) } });
    if (!r.ok) throw new Error(`pack server ${p.split("?")[0]}: HTTP ${r.status}`);
    return r;
  };
  return {
    candidates: async (n) => (await call(`admin/candidates?n=${n}`)).json(),
    file: async (id, f) => Buffer.from(await (await call(`admin/file/${id}/${f}`)).arrayBuffer()),
    blocked: async () => (await call("admin/blocked")).json(),
    status: async (week, id) => (await call(`admin/status?week=${encodeURIComponent(week)}&id=${encodeURIComponent(id)}`)).json(),
    verdict: async (o) => call("admin/verdict", { method: "POST", body: JSON.stringify(o) }),
    takedown: async (id) => call("admin/takedown", { method: "POST", body: JSON.stringify({ id }) }),
  };
}

// Removes a community week from the website files (weekly.json and/or the archive).
function unpublish(week, log) {
  const weekly = readJson(path.join(PACKS, "weekly.json"), null);
  if (weekly?.week === week && weekly.pack) {
    fs.rmSync(path.join(PACKS, "weekly.json"), { force: true });
    if (/^\d{4}-w\d{2}$/.test(folderOf(weekly))) fs.rmSync(path.join(PACKS, folderOf(weekly)), { recursive: true, force: true });
    log(`removed ${week} from weekly.json`);
  }
  const archive = readJson(path.join(PACKS, "archive.json"), []);
  const e = archive.find((x) => x.week === week && x.pack);
  if (e) {
    const dir = folderOf(e);
    if (/^\d{4}-w\d{2}$/.test(dir)) fs.rmSync(path.join(PACKS, dir), { recursive: true, force: true });
    writeJson(path.join(PACKS, "archive.json"), archive.filter((x) => x !== e));
    log(`removed ${week} from the archive`);
  }
}

async function run({ api, ai, site, now = new Date(), log = console.log }) {
  if (site) PACKS = path.join(path.resolve(site), "packs");
  fs.mkdirSync(PACKS, { recursive: true });
  const week = isoWeek(now);
  let changed = false;

  // 1. reports and deleted packs (this week and the archive)
  const weekly = readJson(path.join(PACKS, "weekly.json"), null);
  const live = [weekly, ...readJson(path.join(PACKS, "archive.json"), [])].filter((e) => e?.pack);
  for (const e of new Map(live.map((x) => [x.week, x])).values()) {
    const st = await api.status(e.week, e.pack);
    if (st.reports >= REPORTS_TO_REMOVE) { await api.takedown(e.pack); log(`${e.week}: ${st.reports} reports, taken down`); unpublish(e.week, log); changed = true; }
    else if (["pulled", "removed", "gone"].includes(st.state)) { unpublish(e.week, log); changed = true; }
  }

  // 2. this week's pick
  const current = readJson(path.join(PACKS, "weekly.json"), null);
  if (current?.week !== week) {
    const blocked = await api.blocked();
    let picked = null;
    for (let round = 0; round < 3 && !picked; round++) {
      const list = await api.candidates(5);
      if (!list.length) break;
      for (const c of list) {
        const files = {};
        for (const f of Object.keys(scan.PACK_FILES[c.kind] || {})) files[f] = await api.file(c.id, f);
        const r = await scan.scanPack(c.kind, files, { name: c.name, blocked, ai });
        await api.verdict({ id: c.id, ok: r.ok, why: r.why, hashes: r.hashes, week });
        log(`${c.id} (${c.kind}): ${r.ok ? "passed" : "rejected: " + r.why.join("; ")}`);
        if (r.ok) { picked = { c, files }; break; }
      }
    }
    if (picked) {
      // the old pack goes into the archive first
      const archive = readJson(path.join(PACKS, "archive.json"), []);
      // (players' packs only: an old built-in pack without a pack id never goes in)
      if (current?.week && current.pack && !archive.some((x) => x.week === current.week)) archive.unshift(current);
      const dir = week.toLowerCase();
      fs.mkdirSync(path.join(PACKS, dir), { recursive: true });
      const files = Object.entries(picked.files).map(([name, b]) => {
        const file = name.toLowerCase();       // website paths are lowercase
        fs.writeFileSync(path.join(PACKS, dir, file), b);
        return { name, path: `${dir}/${file}`, size: b.length, sha256: sha(b) };
      });
      const entry = {
        week, kind: picked.c.kind, name: picked.c.name,
        about: "Made by a Potatite player and checked for unsafe pictures",
        files, pack: picked.c.id,
        // lets the maker's Potatite know it's theirs, without saying who made it
        owner: sha(`${week}:${picked.c.owner}`),
      };
      writeJson(path.join(PACKS, "weekly.json"), entry);
      // keep the archive short; old community folders are deleted from the website
      const keep = archive.slice(0, KEEP_WEEKS), drop = archive.slice(KEEP_WEEKS);
      for (const e of drop) if (e.pack && /^\d{4}-w\d{2}$/.test(folderOf(e))) fs.rmSync(path.join(PACKS, folderOf(e)), { recursive: true, force: true });
      writeJson(path.join(PACKS, "archive.json"), keep);
      log(`${week}: picked ${picked.c.id}`);
      changed = true;
    } else log(`${week}: no pack passed, the last one stays`);
    // once a week the site changes, which also keeps GitHub's schedule switched on
    writeJson(path.join(PACKS, "checked.json"), { week });
  }
  return { week, changed };
}

module.exports = { run, makeApi, isoWeek, unpublish };

if (require.main === module) {
  const need = ["POTATITE_API", "POTATITE_ADMIN_KEY", "CF_ACCOUNT_ID", "CF_AI_TOKEN"].filter((k) => !process.env[k]);
  if (need.length) { console.error(`Missing secrets: ${need.join(", ")} (see the pack server's DEPLOY.md)`); process.exit(1); }
  const api = makeApi({ base: process.env.POTATITE_API.replace(/\/?$/, "/"), key: process.env.POTATITE_ADMIN_KEY });
  run({ api, ai: { accountId: process.env.CF_ACCOUNT_ID, token: process.env.CF_AI_TOKEN } })
    .catch((e) => { console.error(e.message); process.exit(1); });
}
