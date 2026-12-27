"use strict";
// Everything the page knows comes from a private GitHub repo, read with a token kept in this browser only.
// This file holds no data. It answers the same calls the page makes (api) from that repo:
//   branch job-data      jobs, descriptions, companies to check by hand (written by the search workflow)
//   issues "tailor"      one per resume; the bot answers in comments
//   issue "dashboard-state"   saved / applied / skipped jobs and checked companies, so every device agrees
const CFG = "dashboard.cfg", DATA = "job-data", STATE = "dashboard-state";
const LISTED = ["icims", "tesla", "meta", "microsoft", "company"];
let cfg = null; try { cfg = JSON.parse(localStorage.getItem(CFG)); } catch (_) { /* first visit */ }
let info = {}, all = [], byId = new Map(), companies = null, state = { marks: {}, co: {}, fav: {} }, stateIssue = 0;
const texts = {};

class NeedsToken extends Error {}
async function gh(path, { method = "GET", body, raw = false } = {}) {
  const r = await fetch(`https://api.github.com/repos/${cfg.repo}${path}`, { method, cache: "no-store", referrerPolicy: "no-referrer",
    headers: { Authorization: `Bearer ${cfg.token}`, "X-GitHub-Api-Version": "2022-11-28",
      Accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json" },
    body: body === undefined ? undefined : JSON.stringify(body) });
  if (r.status === 401) throw new NeedsToken("GitHub didn't accept the token. It may have expired.");
  if (!r.ok) {
    const m = (await r.json().catch(() => ({}))).message || "";
    if (r.status === 404 && method === "GET") throw new Error("GitHub can't find that. Check the repo name, and that the token covers it.");
    if (r.status === 403 && /rate limit/i.test(m)) throw new Error("GitHub asks to slow down. Try again in a few minutes.");
    if (r.status === 403) throw new Error("The token isn't allowed to do this. It needs Issues: read and write, Contents: read-only.");
    throw new Error(`GitHub: ${m || r.status}`);
  }
  return raw ? r : r.status === 204 ? null : r.json();
}
async function unzip(name) {
  const r = await gh(`/contents/${name}?ref=${DATA}`, { raw: true });
  return new Response((await r.blob()).stream().pipeThrough(new DecompressionStream("gzip"))).json();
}

// ---- small encodings shared with the extension and the app
const b64e = (o) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(o)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64d = (s) => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))));
const TRACK = /<!-- track:([A-Za-z0-9_-]+) -->/;
const track = (body) => { try { return b64d(TRACK.exec(body || "")[1]); } catch (_) { return null; } };
const today = () => new Date().toLocaleDateString("en-CA");
function urlKey(url) {           // same posting, whatever is added behind it
  try {
    const u = new URL(url), gid = u.searchParams.get("gh_jid");
    return gid ? "id:" + gid : (u.host + u.pathname.replace(/\/+$/, "")).replace(/\/(application|apply)$/, "").toLowerCase();
  } catch (_) { return ""; }
}

// ---- loading
async function loadAll() {
  const [d] = await Promise.all([unzip("jobs.json.gz"), loadState()]);
  ({ jobs: all, ...info } = d);
  for (const j of all) j.role ||= j.family;
  byId = new Map(all.map((j) => [j.id, j]));
  await linkIssues();
}
async function loadState() {
  const [i] = await gh(`/issues?labels=${STATE}&state=all&per_page=1`);
  if (!i) return;
  stateIssue = i.number; state = readState(i.body);
}
function readState(body) {
  const m = /```json\s*(\{[\s\S]*?\})\s*```/.exec(body || "");
  let s = {}; if (m) s = JSON.parse(m[1]);         // broken text must stop us here, not be overwritten with nothing
  return { marks: s.marks || {}, co: s.co || {}, fav: s.fav || {} };
}
// One change at a time: read what is on GitHub now, change it, write it back (another device may have written since)
let saving = Promise.resolve();
function saveState(change) {
  change(state);
  const run = async () => {
    if (!stateIssue) {
      const made = await gh("/issues", { method: "POST", body: { title: "Dashboard: saved, applied and skipped jobs", labels: [STATE], body: stateBody(state) } });
      stateIssue = made.number; return;
    }
    const s = readState((await gh(`/issues/${stateIssue}`)).body);
    change(s);
    if (stateBody(s).length > 60000) for (const [k, v] of Object.entries(s.marks)) if (v === "h" && !byId.has(k)) delete s.marks[k];
    await gh(`/issues/${stateIssue}`, { method: "PATCH", body: { body: stateBody(s) } });
    state = s;
  };
  saving = saving.catch(() => {}).then(run);
  return saving;
}
const stateBody = (s) => "Written by the dashboard. Don't edit.\n\n```json\n" + JSON.stringify(s) + "\n```\n";

async function linkIssues() {
  const keys = new Map();
  for (const j of all) { keys.set(urlKey(j.url), j); if (j.ats === "greenhouse") keys.set("id:" + j.external_id, j); }
  keys.delete("");
  let page = 1, batch;
  do {
    batch = await gh(`/issues?labels=tailor&state=all&per_page=100&page=${page}`);
    for (const i of batch) {
      const j = byId.get(/<!-- job:([0-9a-f]{10}) -->/.exec(i.body || "")?.[1])
        || keys.get(urlKey(/### Job posting URL\s+(https?:\/\/\S+)/.exec(i.body || "")?.[1] || ""));
      if (!j || j.issue > i.number) continue;             // several resumes for one job: the newest counts
      j.issue = i.number;
      j.tracked = track(i.body)?.s || "";
      j.tailor_state = Date.now() - new Date(i.updated_at) < 40 * 6e4 ? "working" : "ready";      // recent ones are looked up below
    }
  } while (batch.length === 100 && page++ < 10);
  await Promise.all(all.filter((j) => j.tailor_state === "working").map((j) => lookUp(j).catch(() => {})));
}
const markOf = (j) => ({ s: "saved", a: "applied", h: "hidden" })[state.marks[j.id]] || (j.tracked && j.tracked !== "tailored" ? "applied" : null);

// The bot's comments tell how far a resume is; the last word counts
async function lookUp(j) {
  let page = 1, batch, st = "working", at = 0;
  do {
    batch = await gh(`/issues/${j.issue}/comments?per_page=100&page=${page}`);
    for (const c of batch) {
      const b = c.body || "", pdfs = [...b.matchAll(/\/blob\/[^/]+\/(applications\/[^)\s]+?\.pdf)\)/g)].map((m) => decodeURIComponent(m[1]));
      if (/^### (Resume|Cover letter) ready/.test(b)) {
        st = "ready";
        j.resume = pdfs.find((p) => !/_cl\.pdf$/i.test(p)) || j.resume;
        j.cover = pdfs.find((p) => /_cl\.pdf$/i.test(p)) || j.cover;
      } else if (/^Tailoring failed/.test(b)) st = "failed";
      else if (/^(\/(tailor|edit|add|remove|coverletter)\b|Tailoring your|Editing your|Writing a cover)/.test(b)) st = "working";
      else continue;
      at = new Date(c.created_at).getTime();
    }
  } while (batch.length === 100 && page++ < 5);
  if (st === "working" && at && Date.now() - at > 40 * 6e4) st = j.resume ? "ready" : "failed";      // no answer: give up
  j.tailor_state = st; j.looked = true;
}

// ---- filters
const TAB_OF = (j) => { const m = markOf(j); return m === "applied" ? "applied" : m === "hidden" ? "hidden" : null; };
const inTab = {
  review: (j) => !markOf(j) && !j.issue, saved: (j) => markOf(j) === "saved", tailored: (j) => j.issue && !TAB_OF(j),
  applied: (j) => TAB_OF(j) === "applied", hidden: (j) => TAB_OF(j) === "hidden" };
const isLong = (j) => (info.long || []).includes(j.ats);
const isRemote = (j) => j.remote || /remote/i.test(j.location || "");
const filed = (x, kind) => !!x.h1b && (kind !== "ours" || x.h1b[1] > 0);       // h1b: [filings, in my fields, for new hires]
const pct = (j) => (j.score == null ? null : Math.round(j.score * 100));
const SORT = {
  newest: (a, b) => (b.posted || "").localeCompare(a.posted || ""), oldest: (a, b) => (a.posted || "9").localeCompare(b.posted || "9"),
  score: (a, b) => (b.score ?? -1) - (a.score ?? -1) || (b.guess || 0) - (a.guess || 0) || SORT.newest(a, b), pay: (a, b) => (b.pay_max || 0) - (a.pay_max || 0) || SORT.score(a, b),
  company: (a, b) => a.company.localeCompare(b.company) || SORT.newest(a, b) };
function wanted(f, tab) {
  const words = [...(f.q || "").matchAll(/(-?)(?:"([^"]+)"|(\S+))/g)].map((m) => [m[1], (m[2] || m[3]).toLowerCase()]).filter((w) => w[1].replace(/["-]/g, ""));
  const roles = f.role && f.role.split(","), levels = f.level && f.level.split(",");
  const applied = f.newco && new Set(all.filter((j) => markOf(j) === "applied").map((j) => j.company.toLowerCase()));
  const since = f.days && Date.now() - f.days * 864e5;
  let list = all.filter((j) => {
    if (!inTab[tab](j)) return false;
    const text = `${j.title} ${j.company} ${j.location || ""}`.toLowerCase();
    if (!words.every(([no, w]) => text.includes(w) !== !!no)) return false;
    if (roles && !roles.includes(j.role)) return false;
    if (levels && !levels.includes(j.level)) return false;
    if (f.ats === "quick" ? isLong(j) : f.ats === "long" ? !isLong(j) : f.ats && j.ats !== f.ats) return false;
    if (since && !(j.posted && new Date(j.posted) > since)) return false;
    if (f.fit === "none" ? j.score != null : f.fit && !(pct(j) >= +f.fit)) return false;
    if (f.place === "remote" ? !isRemote(j) : f.place && !((j.states || []).includes(f.place) || (f.orremote && isRemote(j)))) return false;
    if (f.pay && !(j.pay_max ? j.pay_max >= f.pay * 1000 : f.nopay)) return false;
    if (f.years && (j.years || 0) > +f.years) return false;
    if (f.spon && !!j.nospon !== (f.spon === "only")) return false;
    if (f.h1b && ((j.nospon && f.spon !== "only") || !filed(j, f.h1b))) return false;
    return !(applied && applied.has(j.company.toLowerCase()));
  }).sort(SORT[f.sort] || SORT.newest);
  if (["tailored", "applied"].includes(tab) && (f.sort || "newest") === "newest") list.sort((a, b) => (b.issue || 0) - (a.issue || 0));
  if (f.once) { const seen = new Set(); list = list.filter((j) => { const k = `${j.company}|${j.title}`.toLowerCase(); return !seen.has(k) && seen.add(k); }); }
  return list;
}
const PAGE = 100;
const row = (j) => ({ ...j, mark: markOf(j), posted: (j.posted || "").slice(0, 10) });

// ---- the calls the page makes
async function setTracker(j, status) {
  const i = await gh(`/issues/${j.issue}`), t = track(i.body) || {};
  t.s = status; (t.d ||= {})[status] = today();
  const mark = `<!-- track:${b64e(t)} -->`;
  await gh(`/issues/${j.issue}`, { method: "PATCH", body: { body: TRACK.test(i.body || "") ? i.body.replace(TRACK, () => mark) : `${(i.body || "").trimEnd()}\n\n${mark}\n` } });
  j.tracked = status;
}
const api = {
  counts() {
    const sites = {};
    for (const j of all) sites[j.ats] = (sites[j.ats] || 0) + 1;
    return { tabs: Object.fromEntries(Object.entries(inTab).map(([k, f]) => [k, all.filter(f).length])), roles: info.roles || [],
      sites: Object.entries(sites).sort((a, b) => b[1] - a[1]).map(([ats]) => ({ ats, long: (info.long || []).includes(ats) })), searched: info.searched, fresh: info.new };
  },
  list(tab, page, f) { const l = wanted(f, tab); return { total: l.length, size: PAGE, jobs: l.slice(page * PAGE, (page + 1) * PAGE).map(row) }; },
  async job(id) {
    const j = byId.get(id);
    const n = j.t || (parseInt(id, 16) % 32).toString().padStart(2, "0");
    const [t] = await Promise.all([LISTED.includes(j.ats) ? {} : texts[n] ||= unzip(`texts/${n}.json.gz`).catch((e) => { delete texts[n]; throw e; }),
      j.issue && !j.looked ? lookUp(j) : null]);
    j.description = t[id] || "";
    return { ...row(j), repo: cfg.repo, others: all.filter((x) => x !== j && x.company === j.company && markOf(x) === "applied").slice(0, 5).map((x) => ({ title: x.title })) };
  },
  async mark(id, m) {
    const j = byId.get(id), c = { saved: "s", applied: "a", hidden: "h" }[m];
    await saveState((s) => { if (c) s.marks[id] = c; else delete s.marks[id]; });
    if (!j.issue) return {};
    try {                                                  // the same tracker the extension and the app show
      if (m === "applied" && j.tracked !== "applied") await setTracker(j, "applied");
      if (m === null && j.tracked && j.tracked !== "tailored") await setTracker(j, "tailored");
      return {};
    } catch (e) { return { warn: "Saved here, but the resume's own tracker wasn't updated: " + e.message }; }
  },
  async tailor(id, note, cover) {
    const j = byId.get(id);
    if (j.issue || j.asking) throw new Error("This job already has a resume.");
    if ((j.description || "").trim().length < 200) throw new Error("There's no job description to work from. Open the posting to check it's still open.");
    j.asking = true;                                       // a double click must not start two runs
    try {
      const jd = `${j.title} at ${j.company}\nLocation: ${j.location || "-"}\n${j.salary ? "Salary: " + j.salary : ""}\n\n${j.description}`.trim().slice(0, 55000);
      let body = `### Job posting URL\n\n${j.url || "_No response_"}\n\n### Job description\n\n${jd}\n`;
      if (note.trim()) body += `\n### Note for the resume\n\n${note.trim().slice(0, 3000)}\n`;
      if (cover) body += "\n### Cover letter\n\n- [x] Also write a cover letter\n";
      body += `\n<!-- job:${id} -->\n<!-- track:${b64e({ s: "tailored", d: { tailored: today() } })} -->\n`;
      const i = await gh("/issues", { method: "POST", body: { title: `${j.company} - ${j.title}`, body, labels: ["tailor"] } });
      Object.assign(j, { issue: i.number, tracked: "tailored", tailor_state: "working", looked: true });
    } finally { j.asking = false; }
  },
  async edit(id, text) {
    const j = byId.get(id), t = text.trim().replace(/^\/+/, ""), m = /^(add|remove|edit)\b/i.exec(t);
    await gh(`/issues/${j.issue}/comments`, { method: "POST", body: { body: (m ? `/${m[1].toLowerCase()}${t.slice(m[0].length)}` : `/edit ${t}`).slice(0, 3000) } });
    j.tailor_state = "working";
  },
  async working() {
    const l = all.filter((j) => j.tailor_state === "working");
    await Promise.all(l.map((j) => lookUp(j).catch(() => {})));
    return l.map((j) => ({ id: j.id, tailor_state: j.tailor_state }));
  },
  async pdf(id, cover) {
    const j = byId.get(id), path = cover ? j.cover : j.resume;
    const r = await gh(`/contents/${path.split("/").map(encodeURIComponent).join("/")}`, { raw: true });
    return { name: path.split("/").pop(), url: URL.createObjectURL(new Blob([await r.arrayBuffer()], { type: "application/pdf" })) };
  },
  async companies() { return companies ||= await unzip("manual.json.gz"); },
  filed, h1bPeriod: () => info.h1b || "",
  checked: (name) => state.co[name],
  async check(name, on) { await saveState((s) => { if (on) s.co[name] = today(); else delete s.co[name]; }); },
  followed: (name) => !!state.fav[name],
  async follow(name, on) { await saveState((s) => { if (on) s.fav[name] = 1; else delete s.fav[name]; }); },
};
