"use strict";
const $ = (id) => document.getElementById(id);
const TABS = { review: "To review", saved: "Saved", tailored: "Resume made", applied: "Applied", hidden: "Skipped", companies: "Check yourself" };
const ROLES = { fde: "Forward deployed", "data-engineering": "Data engineering", "data-science": "Data science", "ai-ml": "AI / ML",
  analytics: "Analytics", software: "Software", platform: "DevOps / platform", solutions: "Solutions", product: "Product / program" };
const SITES = { greenhouse: "Greenhouse", ashby: "Ashby", lever: "Lever", bamboohr: "BambooHR", workday: "Workday", oracle: "Oracle",
  smartrecruiters: "SmartRecruiters", workable: "Workable", rippling: "Rippling", recruitee: "Recruitee", paylocity: "Paylocity", amazon: "Amazon", google: "Google", apple: "Apple",
  icims: "iCIMS", tesla: "Tesla", meta: "Meta", microsoft: "Microsoft", company: "Company's own site" };
// store.js LISTED: title and link only (public GitHub list)
const STATES = Object.fromEntries("Alabama AL,Alaska AK,Arizona AZ,Arkansas AR,California CA,Colorado CO,Connecticut CT,Delaware DE,District of Columbia DC,Florida FL,Georgia GA,Hawaii HI,Idaho ID,Illinois IL,Indiana IN,Iowa IA,Kansas KS,Kentucky KY,Louisiana LA,Maine ME,Maryland MD,Massachusetts MA,Michigan MI,Minnesota MN,Mississippi MS,Missouri MO,Montana MT,Nebraska NE,Nevada NV,New Hampshire NH,New Jersey NJ,New Mexico NM,New York NY,North Carolina NC,North Dakota ND,Ohio OH,Oklahoma OK,Oregon OR,Pennsylvania PA,Rhode Island RI,South Carolina SC,South Dakota SD,Tennessee TN,Texas TX,Utah UT,Vermont VT,Virginia VA,Washington WA,West Virginia WV,Wisconsin WI,Wyoming WY".split(",").map((x) => [x.slice(0, -3), x.slice(-2)]));
const unread = (j) => LISTED.includes(j.ats) || (j.ats === "workday" && !j.loading && !j.description);
let long = new Set();
let tab = "review", page = 0, jobs = [], total = 0, cur = null, poller = null;
const notes = {};   // unsent notes per job, kept while you look around

function el(tag, props = {}, ...kids) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.filter((k) => k !== null && k !== undefined && k !== ""));
  return e;
}
let toastTimer;
function toast(t) { $("toast").textContent = t; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $("toast").textContent = ""; }, 5000); }
const safe = (u) => /^https?:\/\//i.test(u || "") ? u : "";
function ago(d) {
  if (!d) return "date unknown";
  const n = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(d + "T00:00")) / 864e5);
  return n <= 0 ? "today" : n === 1 ? "yesterday" : n < 60 ? `${n} days ago` : d;
}

async function loadCounts() {
  const c = api.counts();
  $("tabs").replaceChildren(...Object.entries(TABS).map(([k, label]) => el("button", {
    className: k === tab ? "on" : "", onclick: () => { tab = k; page = 0; loadCounts(); show(); } },
    label, k in c.tabs ? el("span", { className: "n", textContent: c.tabs[k].toLocaleString() }) : "")),
    el("span", { className: "end" }, c.searched ? `Searched ${new Date(c.searched).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}${c.fresh ? `, ${c.fresh} new` : ""} · ` : "",
      el("button", { className: "plain", textContent: "Sign out", onclick: () => { localStorage.removeItem(CFG); location.reload(); } })));
  long = new Set(c.sites.filter((x) => x.long).map((x) => x.ats));
  if ($("ats").length === 1) for (const [v, t] of [["quick", "Quick forms"], ["long", "Longer forms, need an account"]])
    $("ats").append(el("optgroup", { label: t }, el("option", { value: v, textContent: `All ${t.split(",")[0].toLowerCase()}` }),
      ...c.sites.filter((x) => x.long === (v === "long")).map((x) => el("option", { value: x.ats, textContent: SITES[x.ats] || x.ats }))));
  if ($("place").length === 2) $("place").append(el("optgroup", { label: "One state" }, ...Object.entries(STATES).map(([n, k]) =>
    el("option", { value: k, textContent: n }))));
  if ($("coplace").length === 2) $("coplace").append(...Object.entries(STATES).map(([n, k]) => el("option", { value: k, textContent: n })));
  if ($("corole").length === 1) $("corole").append(...c.roles.map((r) => el("option", { value: r, textContent: ROLES[r] || r })));
  if (!$("role").querySelector("button")) { chips("role", c.roles.map((r) => [r, ROLES[r] || r])); chips("level", Object.entries(LEVELS)); }
}

// ---- filters: kept in this browser, so the page opens the way you left it
const LEVELS = { entry: "Entry", mid: "Mid", senior: "Senior" };
const PICKS = ["fit", "sort", "place", "pay", "years", "days", "ats", "h1b", "spon"], CHECKS = ["nopay", "newco", "once", "orremote"], CHIPS = ["role", "level"];
const START = { sort: "newest", nopay: true };
function chips(id, items) {
  $(id).append(...items.map(([v, t]) => { const b = el("button", { type: "button", textContent: t, value: v, ariaPressed: "false",
    onclick: () => { b.ariaPressed = b.ariaPressed === "true" ? "false" : "true"; changed(); } }); return b; }));
}
const picked = (id) => [...$(id).querySelectorAll("button[aria-pressed=true]")].map((b) => b.value).join(",");
const readFilters = () => ({ q: $("q").value, ...Object.fromEntries([...PICKS.map((k) => [k, $(k).value]),
  ...CHECKS.map((k) => [k, $(k).checked]), ...CHIPS.map((k) => [k, picked(k)])]) });
function setFilters(f) {
  $("q").value = f.q || "";
  for (const k of PICKS) { $(k).value = f[k] || START[k] || ""; if ($(k).selectedIndex < 0) $(k).value = START[k] || ""; }
  for (const k of CHECKS) $(k).checked = f[k] ?? !!START[k];
  for (const k of CHIPS) for (const b of $(k).querySelectorAll("button")) b.ariaPressed = String((f[k] || "").split(",").includes(b.value));
}
function showCount() {      // how many filters inside the panel are on, so none is forgotten while it is closed
  const f = readFilters(), n = ["place", "pay", "years", "days", "ats", "h1b", "spon", "newco", "once", "role", "level"].filter((k) => f[k]).length;
  $("more").textContent = !$("panel").hidden ? "Done" : n ? `Filters (${n})` : "Filters";
  $("clear").hidden = !(n || f.q || f.fit);
}
function changed(pick = true) {
  page = 0; showCount();
  try { localStorage.setItem("dashboard.filters", JSON.stringify(readFilters())); } catch (_) { /* private window */ }
  loadList(pick);
}

async function loadList(pickFirst = false) {
  const d = api.list(tab, page, readFilters());
  jobs = d.jobs; total = d.total;
  drawList(d.size);
  $("list").scrollTop = 0;
  if (pickFirst) { if (jobs.length && innerWidth > 800) open(jobs[0].id); else if (!jobs.length) { cur = null; $("job").replaceChildren(); } }
}

const pay = (j) => !j.pay_max ? "" : j.pay_min === j.pay_max ? `$${Math.round(j.pay_max / 1e3)}K` : `$${Math.round(j.pay_min / 1e3)}-${Math.round(j.pay_max / 1e3)}K`;
function badge(j) {
  if (j.mark === "applied") return ["Applied", "good"];
  if (j.tailor_state === "working") return ["Making resume…", ""];
  if (j.tailor_state === "ready") return ["Resume ready", "good"];
  if (j.tailor_state === "failed") return ["Resume failed", "bad"];
  return null;
}
function drawList(size = 100) {
  const ul = el("ul", {}, ...jobs.map((j) => {
    const s = badge(j);
    return el("li", { className: cur?.id === j.id ? "on" : "", onclick: () => open(j.id) },
      el("div", { className: "t", textContent: j.title }),
      el("div", { textContent: j.company }),
      el("div", { className: "sub", textContent: [j.location, ago(j.posted), j.score != null ? `fit ${Math.round(j.score * 100)}%` : "no fit score"].filter(Boolean).join(" · ") }),
      el("div", { className: "sub", textContent: [SITES[j.ats] || j.ats, long.has(j.ats) ? "longer form" : "quick form", pay(j), j.years ? `${j.years}+ years` : "", j.nospon ? "no sponsorship" : j.h1b ? "files H-1B" : ""].filter(Boolean).join(" · ") }),
      s ? el("div", { className: "tag " + s[1], textContent: s[0] }) : "",
      j.warn ? el("div", { className: "tag bad", textContent: j.warn }) : "");
  }));
  const pages = Math.ceil(total / size);
  $("list").replaceChildren(jobs.length ? el("div", { className: "sub foot", textContent: `${total.toLocaleString()} ${total === 1 ? "job" : "jobs"}` }) : "", jobs.length ? ul : el("p", { className: "muted pad", textContent:
    tab === "review" ? "No jobs match these filters." : "Nothing here yet." }),
    pages > 1 ? el("div", { className: "pager" },
      el("button", { textContent: "Previous", disabled: page === 0, onclick: () => { page--; loadList(true); } }),
      el("span", { className: "muted", textContent: `Page ${page + 1} of ${pages.toLocaleString()}` }),
      el("button", { textContent: "Next", disabled: page >= pages - 1, onclick: () => { page++; loadList(true); } })) : "");
}

async function open(id) {
  document.body.classList.add("open");
  const j = jobs.find((x) => x.id === id);
  if (j) { cur = { ...j, loading: true }; drawJob(); drawList(); $("job").scrollTop = 0; }
  document.querySelector("#list li.on")?.scrollIntoView({ block: "nearest" });
  try {
    const d = await api.job(id);
    if (cur?.id !== id) return;
    cur = d; drawJob(true);
  } catch (e) { toast(e.message); }
  watch();
}

// j = the open job. Rebuilding keeps the note you are typing.
function drawJob(keepFocus = false) {
  const j = cur, typing = keepFocus && document.activeElement?.tagName === "TEXTAREA";
  const pos = typing ? document.activeElement.selectionStart : 0;
  const posting = safe(j.url), form = safe(j.apply_url) || posting;
  const step = (n, done, ...kids) => el("div", { className: "step" + (done ? " done" : "") }, el("div", { className: "num", textContent: done ? "✓" : n }), el("div", {}, ...kids));
  const area = (key, ph) => el("textarea", { rows: 2, placeholder: ph, value: notes[key] || "", ariaLabel: ph, oninput: (e) => { notes[key] = e.target.value; } });

  let one;
  if (!j.issue && unread(j)) {
    one = step(1, false, el("div", {}, "This site can't be read from here. Open the posting and tailor from the extension there; the resume will then show up on this job."));
  } else if (!j.issue) {
    const cover = el("input", { type: "checkbox", id: "cover" });
    one = step(1, false,
      area(j.id, "Note for the resume (optional), e.g. lead with my dashboard work. Empty = the bot decides."),
      el("div", { className: "row" },
        el("button", { className: "main", textContent: "Tailor resume", onclick: (e) => act(e, async () => {
          await api.tailor(j.id, notes[j.id] || "", cover.checked);
          delete notes[j.id]; toast("Making your resume - about 1½ minutes. You can keep browsing.");
        }) }),
        el("label", {}, cover, " Cover letter too")));
  } else {
    const issue = el("a", { href: `https://github.com/${j.repo}/issues/${j.issue}`, target: "_blank", rel: "noopener noreferrer", textContent: `issue #${j.issue}` });
    const kids = [];
    if (j.tailor_state === "working") kids.push(el("div", {}, "Working on your resume… ", issue));
    if (j.tailor_state === "failed") kids.push(el("div", { className: "bad" }, "This didn't work. Check ", issue));
    if (j.resume) kids.push(el("div", { className: "row gap" },
      el("button", { className: "main", textContent: "Download resume", onclick: (e) => file(e, j.id) }),
      el("button", { textContent: "View", onclick: (e) => file(e, j.id, false, true) }),
      j.cover ? el("button", { textContent: "Cover letter", onclick: (e) => file(e, j.id, true) }) : "",
      el("span", { className: "muted" }, issue)));
    if (j.resume && j.tailor_state !== "working") kids.push(area("e" + j.id, "Change something, e.g. remove Tableau, or: add that I built Looker dashboards"),
      el("button", { textContent: "Change resume", onclick: (e) => act(e, async () => {
        if (!(notes["e" + j.id] || "").trim()) throw new Error("Write what to change first.");
        await api.edit(j.id, notes["e" + j.id]);
        delete notes["e" + j.id]; toast("Changing it - under a minute.");
      }) }));
    one = step(1, j.tailor_state === "ready", ...kids);
  }

  const setMark = (m, msg) => (e) => act(e, async () => {
    const r = await api.mark(j.id, m);
    toast(r.warn || msg);
    if (m === "applied" || m === "hidden") return next();
  });
  $("job").replaceChildren(
    el("button", { id: "back", textContent: "← All jobs", onclick: () => document.body.classList.remove("open") }),
    el("h1", { textContent: j.title }),
    el("div", {}, j.company),
    el("div", { className: "sub", textContent: [j.location, j.salary || pay(j), j.years ? `asks for ${j.years}+ years` : "", j.gone ? "no longer open" : `posted ${ago(j.posted)}`, SITES[j.ats], ROLES[j.role]].filter(Boolean).join(" · ") }),
    j.h1b || j.nospon ? el("p", { className: "sub" }, el("b", { textContent: "Sponsorship: " }), [j.nospon ? "this posting says it doesn't sponsor" : "", h1bText(j) && `${h1bText(j)}, ${api.h1bPeriod()}`].filter(Boolean).join(". ") + ".") : "",
    j.score != null ? el("p", { className: "sub" }, el("b", { textContent: `Fit ${Math.round(j.score * 100)}%. ` }), j.score_note || "") : "",
    j.warn ? el("p", { className: "bad", textContent: `This posting ${j.warn}.` }) : "",
    j.others?.length ? el("p", { className: "bad", textContent: `You already applied here: ${j.others.map((o) => o.title).join(", ")}` }) : "",
    el("div", { className: "steps" }, one,
      step(2, false, el("div", { className: "row" },
        form ? el("a", { className: "btn" + (j.resume ? " main" : ""), href: form, target: "_blank", rel: "noopener noreferrer", textContent: "Open application ↗" }) : el("span", { textContent: "No link was stored for this job." }),
        posting && posting !== form ? el("a", { className: "btn", href: posting, target: "_blank", rel: "noopener noreferrer", textContent: "Job posting ↗" }) : "",
        el("span", { className: "muted", textContent: long.has(j.ats) ? "Longer form: it usually asks you to sign in first. Then use Autofill on each page." : "Then use Autofill in the extension." }))),
      step(3, j.mark === "applied", el("div", { className: "row" },
        j.mark === "applied" ? el("button", { textContent: "Not applied yet", onclick: setMark(null, "Moved back") })
          : el("button", { textContent: "I applied, next job", onclick: setMark("applied", "Marked as applied") }),
        j.mark === "saved" ? el("button", { textContent: "Unsave", onclick: setMark(null, "Removed from saved") })
          : j.mark !== "applied" && j.mark !== "hidden" ? el("button", { textContent: "Save for later", onclick: setMark("saved", "Saved") }) : "",
        j.mark === "hidden" ? el("button", { textContent: "Bring back", onclick: setMark(null, "Moved back") })
          : j.mark !== "applied" ? el("button", { textContent: "Skip", onclick: setMark("hidden", "Skipped") }) : ""))),
    j.loading ? el("p", { className: "muted", textContent: "Loading the description…" })
      : j.description ? el("div", { id: "text", textContent: j.description })
      : unread(j) ? el("p", { className: "muted", textContent: "No fit score: this site doesn't let the search read the description. Read it on the posting." })
      : el("p", { className: "bad", textContent: "The description couldn't be loaded, so this job may be closed. Open the posting to check." }));
  if (typing) { const t = $("job").querySelector("textarea"); t?.focus(); t?.setSelectionRange(pos, pos); }
}

async function act(e, fn) {
  const b = e?.currentTarget; if (b) b.disabled = true;
  const id = cur.id;
  try { await fn(); loadCounts(); if (cur?.id === id) await reload(id); } catch (err) { toast(err.message); if (b) b.disabled = false; }
}
async function reload(id) {
  const d = await api.job(id);
  const i = jobs.findIndex((x) => x.id === id);
  if (i >= 0) jobs[i] = { ...jobs[i], ...d };
  if (cur?.id === id) { cur = d; drawJob(true); }
  drawList(); watch();
}
async function next() {
  const i = jobs.findIndex((x) => x.id === cur.id);
  jobs.splice(i, 1); total--;
  if (!jobs.length) return loadList(true);
  await open(jobs[Math.min(i, jobs.length - 1)].id);
}

// while resumes are being made, look for them every 8 s
function watch() {
  if (poller || !(jobs.some((j) => j.tailor_state === "working") || cur?.tailor_state === "working")) return;
  poller = setInterval(async () => {
    let list; try { list = await api.working(); } catch (_) { return; }
    for (const s of list) {
      if (s.tailor_state === "working") continue;
      if (cur?.id === s.id || jobs.some((j) => j.id === s.id)) await reload(s.id);
      const j = jobs.find((x) => x.id === s.id) || cur;
      toast(s.tailor_state === "ready" ? `Resume ready: ${j?.company || ""}` : `Resume failed: ${j?.company || ""}`);
      loadCounts();
    }
    if (!list.some((s) => s.tailor_state === "working")) { clearInterval(poller); poller = null; }
  }, 8000);
}

let typingTimer;
$("q").oninput = () => { clearTimeout(typingTimer); typingTimer = setTimeout(() => changed(false), 250); };
for (const k of [...PICKS, ...CHECKS]) $(k).onchange = () => changed();
$("more").onclick = () => { $("panel").hidden = !$("panel").hidden; $("more").ariaExpanded = String(!$("panel").hidden); showCount(); };
$("clear").onclick = () => { setFilters({ sort: $("sort").value }); changed(); };
document.addEventListener("keydown", (e) => {
  if (tab === "companies" || e.target.matches("input, textarea, select") || e.ctrlKey || e.metaKey || e.altKey) return;
  const d = { ArrowDown: 1, j: 1, ArrowUp: -1, k: -1 }[e.key];
  if (!d || !jobs.length) return;
  e.preventDefault();
  const i = jobs.findIndex((x) => x.id === cur?.id);
  open(jobs[Math.max(0, Math.min(jobs.length - 1, i + d))].id);
});

// a PDF from the private repo: fetched with the token, then handed to the browser
async function file(e, id, cover = false, view = false) {
  const b = e.currentTarget, w = view ? open_("about:blank") : null; b.disabled = true;      // open the tab during the click, or it counts as a pop-up
  try {
    const f = await api.pdf(id, cover);
    if (w) w.location = f.url; else { const a = el("a", { href: f.url, download: f.name }); document.body.append(a); a.click(); a.remove(); }
    setTimeout(() => URL.revokeObjectURL(f.url), 6e5);
  } catch (err) { w?.close(); toast(err.message); }
  b.disabled = false;
}
const open_ = (u) => window.open(u, "_blank");

// ---- companies the search can't read
const HOW = { workday: "Workday", icims: "iCIMS", taleo: "Taleo", ukg: "UKG", eightfold: "Eightfold", jobvite: "Jobvite", paylocity: "Paylocity",
  dayforce: "Dayforce", adp: "ADP", avature: "Avature", successfactors: "SuccessFactors", own: "Company's own site" };
async function show() {
  const co = tab === "companies";
  $("filters").hidden = co; document.querySelector("main").hidden = co; $("cofilters").hidden = !co; $("companies").hidden = !co;
  if (co) { document.body.classList.remove("open"); try { drawCompanies(await api.companies()); } catch (e) { toast(e.message); } } else loadList(true);
}
const h1bText = (x) => x.h1b ? `${x.h1b[0].toLocaleString()} H-1B filing${x.h1b[0] === 1 ? "" : "s"}, ${x.h1b[1].toLocaleString()} in your fields` : "";
let shown = 100;
const unfolded = new Set();      // companies whose whole list of jobs is open
const CO = ["conew", "cosort", "corole", "coplace", "cohow", "coh1b", "codone"], COCHECK = ["cofav", "codef"];
const COSTART = { conew: "30", cosort: "newest", codone: "new", codef: true };
const coRead = () => Object.fromEntries([...CO.map((k) => [k, $(k).value]), ...COCHECK.map((k) => [k, $(k).checked])]);
function coSet(f) {
  for (const k of CO) { $(k).value = f[k] ?? COSTART[k] ?? ""; if ($(k).selectedIndex < 0) $(k).value = COSTART[k] ?? ""; }
  for (const k of COCHECK) $(k).checked = f[k] ?? !!COSTART[k];
}
function coCount() {
  const f = coRead(), n = ["corole", "coplace", "cohow", "coh1b", "cofav"].filter((k) => f[k]).length + (f.codone !== COSTART.codone) + (f.codef !== COSTART.codef);
  $("comore").textContent = !$("copanel").hidden ? "Done" : n ? `Filters (${n})` : "Filters";
  $("coclear").hidden = !(n || $("coq").value || f.conew !== COSTART.conew);
}
const remote = (o) => /remote/i.test(o.p || "") || /\bremote\b/i.test(o.t);
const day = (n) => new Date(Date.now() - n * 864e5).toLocaleDateString("en-CA");
const COSORT = { newest: (a, b) => (b.jobs[0]?.d || "").localeCompare(a.jobs[0]?.d || "") || COSORT.open(a, b), open: (a, b) => b.jobs.length - a.jobs.length || COSORT.year(a, b),
  year: (a, b) => b.r.roles - a.r.roles || COSORT.name(a, b), h1b: (a, b) => (b.r.h1b?.[1] || 0) - (a.r.h1b?.[1] || 0) || COSORT.year(a, b), name: (a, b) => a.r.name.localeCompare(b.r.name) };
function pickCompanies(rows, f, q) {
  return rows.map((r) => {
    const done = api.checked(r.name), jobs = (r.open || []).filter((o) => (!f.conew || o.d >= day(+f.conew)) && (!f.corole || o.f === f.corole)
      && (!f.coplace || (f.coplace === "remote" ? remote(o) : (o.s || []).includes(f.coplace))));
    return { r, done, jobs };
  }).filter(({ r, done, jobs }) => (!q || r.name.toLowerCase().includes(q) || jobs.some((o) => o.t.toLowerCase().includes(q)))
    && (jobs.length || (r.big && !f.coplace) || !(f.conew || f.corole || f.coplace)) && (!f.cohow || r.how === f.cohow) && (!f.coh1b || api.filed(r, f.coh1b))
    && (!f.cofav || api.followed(r.name)) && !(f.codef && r.defense)
    && !(done && (f.codone === "week" ? done >= day(6) : f.codone === "new" && !jobs.some((o) => o.d > done)))
  ).sort(COSORT[f.cosort] || COSORT.newest);
}
// the site's own search opens for the field picked above
const WORDS = { fde: "forward deployed", "data-engineering": "data engineer", "data-science": "data scientist", "ai-ml": "machine learning", analytics: "analyst",
  software: "software engineer", platform: "devops", solutions: "solutions", product: "product manager" };
const siteSearch = (url, role) => role ? url.replace(/([?&](?:q|query|keyword|searchKeyword)=)[^&]*/, (_, k) => k + encodeURIComponent(WORDS[role] || "data")) : url;
function drawCompanies(rows) {
  if ($("cohow").length === 1) $("cohow").append(...Object.entries(HOW).map(([v, t]) => el("option", { value: v, textContent: `${t} (${rows.filter((r) => r.how === v).length})` })));
  const f = coRead(), list = pickCompanies(rows, f, $("coq").value.trim().toLowerCase());
  coCount();
  const link = (url, text, main) => el("a", { className: "btn" + (main ? " main" : ""), href: safe(url), target: "_blank", rel: "noopener noreferrer", textContent: text + " ↗" });
  const act = (b, run) => { b.onclick = async () => { b.disabled = true; try { await run(); } catch (err) { toast(err.message); } drawCompanies(rows); }; return b; };
  $("companies").replaceChildren(
    el("p", { className: "sub" }, `${list.length.toLocaleString()} ${list.length === 1 ? "company" : "companies"}${list.some((x) => x.jobs.length) ? `, ${list.reduce((n, x) => n + x.jobs.length, 0).toLocaleString()} open jobs` : ""}. The search can't read these sites, so jobs come from a public list that leans entry-level; a company can have more on its own page. Open a job and tailor from the extension there.${api.h1bPeriod() ? ` H-1B filings: US Department of Labor, ${api.h1bPeriod()}.` : ""}`),
    ...list.slice(0, shown).map(({ r, done, jobs }) => {
      const all = unfolded.has(r.name), fav = api.followed(r.name);
      return el("div", { className: "co" },
        el("div", {}, el("div", { className: "t" }, act(el("button", { className: "star", textContent: fav ? "★" : "☆", title: fav ? "Stop following" : "Follow", ariaLabel: `Follow ${r.name}`, ariaPressed: String(fav) }), () => api.follow(r.name, !fav)), r.name),
          el("div", { className: "sub", textContent: HOW[r.how] })),
        el("div", { className: "sub", textContent: `${r.roles ? `${r.roles} job${r.roles === 1 ? "" : "s"} in your fields this year` : r.big ? "large employer: its openings are only on its own site" : "none in your fields this year"}${r.h1b ? ". " + h1bText(r) : ""}` }),
        el("div", { className: "row" }, r.search ? link(siteSearch(r.search, f.corole), f.corole ? "Search its site" : "Data jobs", !jobs.length) : "",
          link(r.page, /google\.com\/search/.test(r.page) ? "Find career page" : "Career page", !r.search && !jobs.length),
          act(el("button", { textContent: done ? `Checked ${ago(done)}` : "Mark checked", ariaPressed: String(!!done) }), () => api.check(r.name, !done))),
        jobs.length ? el("ul", {}, ...jobs.slice(0, all ? jobs.length : 3).map((o) => el("li", {},
          el("a", { href: safe(o.u), target: "_blank", rel: "noopener noreferrer", textContent: o.t }),
          el("span", { className: "sub", textContent: ` · ${[o.p.length > 60 ? o.p.slice(0, 57) + "…" : o.p, ago(o.d)].filter(Boolean).join(" · ")}` }),
          done && o.d > done ? el("span", { className: "tag good", textContent: " new since you checked" }) : "")),
          jobs.length > 3 ? el("li", {}, el("button", { className: "tag", textContent: all ? "Show fewer" : `${jobs.length - 3} more`, onclick: () => { if (all) unfolded.delete(r.name); else unfolded.add(r.name); drawCompanies(rows); } })) : "") : "");
    }),
    list.length > shown ? el("p", {}, el("button", { textContent: "Show more", onclick: () => { shown += 100; drawCompanies(rows); } })) : "",
    list.length ? "" : el("p", { className: "muted", textContent: f.cofav ? "No followed company matches. Tap the star next to a company to follow it, or widen the filters." : "No company matches. Try a longer time or fewer filters." }));
}
async function coChanged() {
  shown = 100; $("companies").scrollTop = 0;
  try { localStorage.setItem("dashboard.companies", JSON.stringify(coRead())); } catch (_) { /* private window */ }
  drawCompanies(await api.companies());
}
for (const k of ["coq", ...CO, ...COCHECK]) $(k).oninput = coChanged;
$("comore").onclick = () => { $("copanel").hidden = !$("copanel").hidden; $("comore").ariaExpanded = String(!$("copanel").hidden); coCount(); };
$("coclear").onclick = () => { $("coq").value = ""; coSet({ cosort: $("cosort").value }); coChanged(); };

// ---- start: ask for the token once per browser
async function start() {
  if (!cfg?.token) { $("setup").hidden = false; return; }
  toast("Loading your jobs…");
  try { await loadAll(); } catch (e) {
    $("setup").hidden = false; $("app").hidden = true; $("repo").value = cfg.repo || ""; $("setuperr").textContent = e.message; $("toast").textContent = ""; return;
  }
  $("setup").hidden = true; $("app").hidden = false; $("toast").textContent = "";
  loadCounts();
  try { setFilters(JSON.parse(localStorage.getItem("dashboard.filters")) || {}); } catch (_) { setFilters({}); }
  try { coSet(JSON.parse(localStorage.getItem("dashboard.companies")) || {}); } catch (_) { coSet({}); }
  showCount(); show();
}
$("setup").onsubmit = (e) => {
  e.preventDefault(); $("setuperr").textContent = "";
  cfg = { repo: $("repo").value.trim(), token: $("token").value.trim() };
  start().then(() => { if (!$("app").hidden) { localStorage.setItem(CFG, JSON.stringify(cfg)); $("token").value = ""; } });
};
start();
