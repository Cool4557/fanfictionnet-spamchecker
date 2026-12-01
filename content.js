const RECENT_MS = 3 * 60 * 1000;
const TIMEOUT_MS = 6000;
const EXTRA_PAGES = 2;
const MAX_DEPTH = 100;

let token = 0;
let userScan = false;
let syncingBlocks = false;

window.addEventListener("error", (e) => {
  if ((e?.error?.message || e?.message || "").includes("Extension context invalidated")) e.preventDefault();
});

window.addEventListener("unhandledrejection", (e) => {
  if (String(e?.reason?.message || e?.reason || "").includes("Extension context invalidated")) e.preventDefault();
});

const ok = () => {
  try {
    return Boolean(chrome?.runtime?.id && chrome?.storage?.local);
  } catch (_e) {
    return false;
  }
};

async function get(k) {
  if (!ok()) return {};
  try {
    return await chrome.storage.local.get(k);
  } catch (_e) {
    return {};
  }
}

async function set(v) {
  if (!ok()) return false;
  try {
    await chrome.storage.local.set(v);
    return true;
  } catch (_e) {
    return false;
  }
}

async function del(k) {
  if (!ok()) return false;
  try {
    await chrome.storage.local.remove(k);
    return true;
  } catch (_e) {
    return false;
  }
}

function msgOut(m) {
  if (!ok()) return;
  try {
    chrome.runtime.sendMessage(m, () => void chrome.runtime.lastError);
  } catch (_e) {}
}

const stopped = (t, url) => !ok() || t !== token || window.location.href !== url;

async function quitScan() {
  token++;
  userScan = false;
  if (!ok()) return;
  await set({
    isScanning: false,
    scanStartedAt: null,
    scanState: { isScanning: false },
    scanProgress: "Scan stopped"
  });
}

function wait(ms, t, url) {
  return new Promise((res) => {
    const id = setTimeout(() => res(!stopped(t, url)), ms);
    if (stopped(t, url)) {
      clearTimeout(id);
      res(false);
    }
  });
}

function cleanText(s) {
  return s
    .toLowerCase()
    .replace(/\b([a-z0-9])(?:[.\-_*]+(?=[a-z0-9]\b))+/g, (m) => m.replace(/[.\-_*]+/g, ""))
    .replace(/0/g, "o")
    .replace(/[1!|]/g, "i")
    .replace(/3/g, "e")
    .replace(/@/g, "a")
    .replace(/\$/g, "s")
    .replace(/7/g, "t");
}

const RULES = [
  { re: /\bg\s*m\s*a\s*[il1]{1,2}\b/i, w: 2, norm: true, instant: true },
  { re: /\bdis+c[o0]rd\b/i, w: 2, norm: true, instant: true },
  { re: /\binst[a]?gram\b/i, w: 2, norm: true, instant: true },
  { re: /\bcom+is+on[s]?\b/i, w: 2, norm: true, instant: true },
  { re: /\bweb\s*t[o0]{1,2}n[s]?\b/i, w: 2, norm: true, instant: true },
  { re: /\bcom[i1]c[sx]?\b/i, w: 1.5, norm: true, instant: true },
  { re: /(?:^|\s)hey!/i, w: 1, norm: false },
  { re: /\bsom[e]?\s*wher[e]?\s*els[e]?\b/i, w: 1, norm: true },
  { re: /\b(?:one|1)\s*th[i1]ng\s*onl?y\b/i, w: 1.5, norm: true },
  { re: /\bcon+ect\s*w[i1]th?\s*me\b/i, w: 1.5, norm: true },
  { re: /\btranslat[e|ed|es|ing]*\s*beaut[i1]ful+y\b/i, w: 2, norm: true },
  { re: /\bil+ustrat(?:e|ed|es|ing|ion|or)\b/i, w: 1.5, norm: true },
  { re: /\bbring\s+your\s+stor(?:y|ies)\s+to\s+lif[e]?\b/i, w: 2, norm: true },
  { re: /\bcover\s*art\b/i, w: 1.5, norm: true },
  { re: /\b(?:add|reach\s*out\s*to)\s*me\b/i, w: 1, norm: true },
  { re: /\bcol+ab[o]?rat(?:e|ion|ing)\b/i, w: 1, norm: true },
  { re: /\bvisuali[sz](?:e|ed|es|ing)\s+your\b/i, w: 1.5, norm: true }
];

function isSpam(txt) {
  if (!txt) return false;
  const norm = cleanText(txt);
  let pts = 0;
  for (const r of RULES) {
    if (r.re.test(r.norm ? norm : txt)) {
      if (r.instant) return true;
      pts += r.w;
      if (pts >= 2) return true;
    }
  }
  return false;
}

const getUid = (href) => href?.match(/\/u\/(\d+)\//)?.[1] ?? null;

function isReview(row, doc = document) {
  if (!row || row.tagName !== "TR") return false;
  const tbl = row.closest("#gui_table1");
  if (!tbl || !row.closest("tbody") || row.closest("thead, tfoot")) return false;
  if (row.querySelector("th") || !row.querySelector("td")) return false;
  return Boolean(
    tbl.querySelector("thead a[href*='/s/']") ||
    row.querySelector("a[href*='rwid='], a[href*='report_review.php']") ||
    window.location.pathname.startsWith("/r/") ||
    (doc !== document && doc.querySelector("#gui_table1 thead a[href*='/s/']"))
  );
}

function cleanStrays() {
  for (const b of document.querySelectorAll(".ffn-scam-badge")) {
    if (!isReview(b.closest("tr"), document)) b.remove();
  }
  for (const el of document.querySelectorAll("[data-ffn-flagged='true'], [data-ffn-review-row='true']")) {
    if (isReview(el, document)) continue;
    delete el.dataset.ffnFlagged;
    delete el.dataset.ffnReviewRow;
    el.hidden = false;
    for (const p of ["background-color", "border", "border-top", "border-bottom", "border-radius", "padding", "display"]) {
      el.style.removeProperty(p);
    }
    for (const ch of el.children) {
      for (const p of ["background-color", "border-top", "border-bottom"]) ch.style.removeProperty(p);
    }
  }
}

function hideRow(row, omit, doc = document) {
  if (!isReview(row, doc)) return;
  row.hidden = omit;
  if (omit) row.style.setProperty("display", "none", "important");
  else row.style.removeProperty("display");
}

function flagRow(row, uid, blocked, omit = false, doc = document) {
  if (!isReview(row, doc)) return;
  if (row.dataset.ffnFlagged === "true") return hideRow(row, omit, doc);

  row.dataset.ffnFlagged = "true";
  const badge = document.createElement("span");
  badge.className = "ffn-scam-badge";
  badge.textContent = `Warning: Possible spam${uid ? ` (ID: ${uid} - ${blocked ? "Auto-Blocked" : "Flagged Only"})` : ""}`;
  badge.style.cssText = "background:#d35400;color:#fff;font-weight:bold;font-size:11px;padding:2px 6px;display:inline-block;margin:0 6px 4px 0;";

  const cells = Array.from(row.children).filter((c) => c.tagName === "TD");
  for (const c of cells) {
    c.style.backgroundColor = "#FFE5B4";
    c.style.borderTop = "1px solid #FFA500";
    c.style.borderBottom = "1px solid #FFA500";
  }
  const cell = cells[cells.length - 1] || cells[0];
  if (cell) cell.prepend(badge);
  hideRow(row, omit, doc);
}

function syncHidden(omit) {
  for (const r of document.querySelectorAll("#gui_table1 tbody tr[data-ffn-review-row='true'][data-ffn-flagged='true']")) {
    hideRow(r, omit, document);
  }
}

async function highlightBlocked() {
  if (!ok()) return;
  cleanStrays();
  const s = await get(["autoBlock", "omitSpam", "blockedIds"]);
  if (!ok()) return;

  const autoBlock = s.autoBlock !== undefined ? s.autoBlock : true;
  const omit = Boolean(s.omitSpam);
  const blocked = new Set(Array.isArray(s.blockedIds) ? s.blockedIds : []);

  if (blocked.size) {
    for (const r of getRows(document)) {
      const uid = getUid(r.querySelector("a[href*='/u/']")?.getAttribute("href"));
      if (uid && blocked.has(uid)) flagRow(r, uid, autoBlock, omit, document);
    }
  }
  syncHidden(omit);
}

function findBlockForm(doc) {
  const forms = Array.from(doc.querySelectorAll("form")).filter((f) => {
    const a = (f.getAttribute("action") || "").toLowerCase();
    const id = (f.getAttribute("id") || "").toLowerCase();
    const h = (f.innerHTML || "").toLowerCase();
    return !a.includes("search") && !id.includes("search") && (a.includes("block") || h.includes("userid") || h.includes("block"));
  });
  for (const f of forms) {
    const input = f.querySelector("input[name='userid'], input[name='userids'], input[name='block_id'], textarea[name='userid'], input[type='text']");
    if (input) return { input, submit: f.querySelector("button[type='submit'], input[type='submit']") };
  }
  return null;
}

async function syncBlocks() {
  if (!window.location.pathname.includes("/account/blocks.php") || !ok() || syncingBlocks) return;
  syncingBlocks = true;
  try {
    const s = await get(["pendingBlockIds", "autoBlock", "autoBlockSessionUntil"]);
    if ((s.autoBlock !== undefined ? s.autoBlock : true) === false) return;

    const pending = Array.isArray(s.pendingBlockIds) ? [...s.pendingBlockIds] : [];
    const sess = typeof s.autoBlockSessionUntil === "number" && s.autoBlockSessionUntil > Date.now();

    if (!pending.length) {
      if (sess) {
        await del("autoBlockSessionUntil");
        if (document.visibilityState === "hidden") msgOut({ type: "FFN_CLOSE_BLOCK_TAB" });
      }
      return;
    }

    const ctrl = findBlockForm(document);
    if (!ctrl?.submit) return;

    const id = pending.shift();
    await set({ pendingBlockIds: pending, autoBlockSessionUntil: Date.now() + 30000 });
    ctrl.input.focus();
    ctrl.input.value = id;
    ctrl.input.dispatchEvent(new Event("input", { bubbles: true }));
    ctrl.input.dispatchEvent(new Event("change", { bubbles: true }));
    ctrl.input.style.backgroundColor = "#FFE5B4";
    await new Promise((r) => setTimeout(r, 300));
    if (ok()) ctrl.submit.click();
  } finally {
    syncingBlocks = false;
  }
}

async function blockUser(rawId) {
  const id = String(rawId || "").trim();
  if (!id || !ok()) return;
  const d = await get(["blockedIds", "pendingBlockIds"]);
  const blocked = new Set(Array.isArray(d.blockedIds) ? d.blockedIds : []);
  const pending = new Set(Array.isArray(d.pendingBlockIds) ? d.pendingBlockIds : []);
  if (blocked.has(id)) return;
  blocked.add(id);
  pending.add(id);
  await set({ blockedIds: Array.from(blocked), pendingBlockIds: Array.from(pending) });
  msgOut({ type: "FFN_QUEUE_BLOCK_IDS", userIds: [id] });
}

async function setProg(txt, scanning = null, track = true) {
  if (!ok()) return;
  const p = { scanProgress: txt };
  if (typeof scanning === "boolean" && track) {
    p.isScanning = scanning;
    p.scanStartedAt = scanning ? Date.now() : null;
  }
  await set(p);
}

async function fetchPage(url) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { credentials: "include", signal: ac.signal });
    return res.ok ? await res.text() : null;
  } catch (_e) {
    return null;
  } finally {
    clearTimeout(t);
  }
}

async function getRecent() {
  const d = await get(["recentCheckedStories"]);
  const raw = d.recentCheckedStories && typeof d.recentCheckedStories === "object" ? d.recentCheckedStories : {};
  const now = Date.now();
  const active = {};
  let changed = false;
  for (const [k, ts] of Object.entries(raw)) {
    if (typeof ts === "number" && now - ts < RECENT_MS) active[k] = ts;
    else changed = true;
  }
  if (changed) await set({ recentCheckedStories: active });
  return active;
}

async function markRecent(id) {
  if (!id || !ok()) return;
  const r = await getRecent();
  r[id] = Date.now();
  await set({ recentCheckedStories: r });
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function getRows(doc) {
  const tbody = doc.querySelector("#gui_table1 tbody");
  if (!tbody) return [];
  const seen = new Set();
  return Array.from(tbody.querySelectorAll("tr")).filter((r) => {
    if (seen.has(r) || !isReview(r, doc) || !(r.textContent || "").trim()) return false;
    seen.add(r);
    r.dataset.ffnReviewRow = "true";
    return true;
  });
}

async function scanDoc(doc = document, live = true) {
  if (!ok()) return 0;
  if (live) cleanStrays();

  const s = await get(["autoBlock", "omitSpam", "blockedIds"]);
  if (!ok()) return 0;

  const autoBlock = s.autoBlock !== undefined ? s.autoBlock : true;
  const omit = Boolean(s.omitSpam);
  const blocked = new Set(Array.isArray(s.blockedIds) ? s.blockedIds : []);

  for (const r of getRows(doc)) {
    const uid = getUid(r.querySelector("a[href*='/u/']")?.getAttribute("href"));
    if (isSpam(r.textContent || "") || (uid && blocked.has(uid))) {
      if (live) flagRow(r, uid, autoBlock, omit, doc);
      if (uid && autoBlock) {
        blocked.add(uid);
        await blockUser(uid);
      }
    }
  }

  if (live) syncHidden(omit);
  return blocked.size;
}

function getStories(doc) {
  const scope = doc.querySelector("#content_wrapper_inner");
  if (!scope) return [];
  const map = new Map();
  for (const a of scope.querySelectorAll(".z-list a[href*='/r/']")) {
    const m = a.getAttribute("href")?.match(/\/r\/(\d+)(?:\/|$)/);
    if (m && !map.has(m[1])) {
      map.set(m[1], { id: m[1], url: new URL(`/r/${m[1]}/`, window.location.origin).href });
    }
  }
  return Array.from(map.values());
}

function getReviewMeta() {
  const p = window.location.pathname.split("/").filter(Boolean);
  if (p[0] !== "r" || !p[1]) return null;
  const start = p[3] ? parseInt(p[3], 10) : 1;
  if (Number.isNaN(start)) return null;
  return {
    id: p[1],
    base: `${window.location.origin}/r/${p[1]}/${p[2] || "0"}/`,
    start
  };
}

function getMorePages(doc, id, max = EXTRA_PAGES) {
  if (!doc || !id || max <= 0) return [];
  const urls = new Set();
  for (const a of doc.querySelectorAll(`a[href*='/r/${id}/']`)) {
    const href = a.getAttribute("href");
    if (!href) continue;
    try {
      const u = new URL(href, window.location.origin);
      const p = u.pathname.split("/").filter(Boolean);
      const pg = p[3] ? parseInt(p[3], 10) : NaN;
      if (p[0] === "r" && p[1] === String(id) && !Number.isNaN(pg) && pg > 1) urls.add(u.href);
    } catch (_e) {}
  }
  return Array.from(urls).slice(0, max);
}

async function crawl(maxDepth, t, url, lite = false) {
  const parser = new DOMParser();
  const meta = getReviewMeta();

  if (meta) {
    await markRecent(meta.id);
    let pages = 0;
    const seen = new Set([window.location.href]);
    const targets = getMorePages(document, meta.id, Math.max(0, maxDepth - 1));
    for (let i = 1; i < maxDepth; i++) targets.push(`${meta.base}${meta.start + i}/`);

    for (const target of targets) {
      if (stopped(t, url) || pages >= maxDepth - 1) break;
      if (seen.has(target)) continue;
      seen.add(target);

      if (!(await wait(600, t, url))) break;
      const html = await fetchPage(target);
      if (stopped(t, url) || !html) continue;

      const vdoc = parser.parseFromString(html, "text/html");
      if (!getRows(vdoc).length) continue;

      await scanDoc(vdoc, true);
      pages++;
      if (!stopped(t, url)) await setProg(`${pages} ${pages === 1 ? "page" : "pages"} checked`, true);
    }
    return { kind: "pages", count: pages, skipped: 0, found: 0 };
  }

  const all = getStories(document);
  const recent = await getRecent();
  const fresh = all.filter((x) => !recent[x.id]);
  const skipped = all.length - fresh.length;
  const picks = shuffle(fresh).slice(0, maxDepth);
  let checked = 0;

  for (const st of picks) {
    if (stopped(t, url)) break;
    if (!(await wait(600, t, url))) break;

    const html = await fetchPage(st.url);
    if (stopped(t, url)) break;
    if (!html) {
      await markRecent(st.id);
      continue;
    }

    const vdoc = parser.parseFromString(html, "text/html");
    await scanDoc(vdoc, false);

    if (!lite) {
      for (const extra of getMorePages(vdoc, st.id)) {
        if (stopped(t, url) || !(await wait(500, t, url))) break;
        const eHtml = await fetchPage(extra);
        if (stopped(t, url) || !eHtml) continue;
        await scanDoc(parser.parseFromString(eHtml, "text/html"), false);
      }
    }

    await markRecent(st.id);
    checked++;
    if (!stopped(t, url)) await setProg(`${checked} ${checked === 1 ? "story" : "stories"} checked`, true);
  }

  return { kind: "stories", count: checked, skipped, found: all.length };
}

async function runScan(mode, depth, byUser = false, liteOverride = null) {
  if (!ok()) return null;
  const d = Math.min(MAX_DEPTH, Math.max(1, Number(depth) || 10));
  const t = ++token;
  userScan = byUser;
  const url = window.location.href;

  const s = await get(["liteDepthMode"]);
  const lite = typeof liteOverride === "boolean" ? liteOverride : Boolean(s.liteDepthMode);

  try {
    if (byUser) await setProg(mode === "depth" ? "0 stories checked..." : "Scanning current page...", true, true);
    const count = await scanDoc(document, true);
    if (stopped(t, url)) return null;

    const res = mode === "depth" ? await crawl(d, t, url, lite) : { kind: "none", count: 0, skipped: 0, found: 0 };
    if (stopped(t, url)) return null;

    let msg = "Done: current page scanned";
    if (mode === "depth") {
      if (res.kind === "stories") {
        if (!res.found) msg = "Done: no story review links found";
        else if (!res.count && res.skipped > 0) msg = `Done: 0 new (${res.skipped} checked in last 3m)`;
        else {
          const lbl = res.count === 1 ? "story" : "stories";
          msg = res.skipped > 0 ? `Done: ${res.count} ${lbl} checked (${res.skipped} skipped)` : `Done: ${res.count} ${lbl} checked`;
        }
      } else {
        const lbl = res.count === 1 ? "page" : "pages";
        msg = `Done: ${res.count} deeper ${lbl} checked`;
      }
    }

    await setProg(msg, false, byUser);
    const latest = await get(["blockedIds"]);
    return { blockedCount: Array.isArray(latest.blockedIds) ? latest.blockedIds.length : count, message: msg };
  } catch (_e) {
    if (!stopped(t, url)) await setProg("Done: scan finished with warnings", false, byUser);
    return { blockedCount: 0, message: "Done: scan finished with warnings" };
  } finally {
    if (t === token && byUser && ok()) {
      userScan = false;
      await set({ isScanning: false, scanStartedAt: null, scanState: { isScanning: false } });
    }
  }
}

window.addEventListener("pagehide", () => {
  token++;
  if (userScan) {
    userScan = false;
    set({ isScanning: false, scanStartedAt: null, scanState: { isScanning: false } });
  }
});

if (ok()) {
  chrome.storage.onChanged.addListener((ch, area) => {
    if (!ok() || area !== "local") return;
    if (ch.blockedIds) void highlightBlocked();
    if (ch.omitSpam) {
      const omit = Boolean(ch.omitSpam.newValue);
      syncHidden(omit);
      if (omit) void highlightBlocked();
    }
    if (ch.pendingBlockIds && window.location.pathname.includes("/account/blocks.php")) {
      if (Array.isArray(ch.pendingBlockIds.newValue) && ch.pendingBlockIds.newValue.length > 0) {
        void syncBlocks();
      }
    }
  });

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (!ok()) return false;
    const act = msg?.type || msg?.action;

    if (act === "FFN_QUIT_SCAN" || act === "QUIT_SCAN" || act === "STOP_SCAN") {
      void quitScan().then(() => ok() && reply({ stopped: true, message: "Scan stopped" }));
      return true;
    }

    if (act === "FFN_START_SCAN" || act === "SCAN_CURRENT_ONLY" || act === "RUN_DEPTH_SCAN") {
      const mode = msg?.mode || (act === "SCAN_CURRENT_ONLY" ? "current" : "depth");
      const d = Math.min(MAX_DEPTH, Math.max(1, Number(msg?.depth) || 10));
      const lite = typeof msg?.liteDepthMode === "boolean" ? msg.liteDepthMode : null;
      void runScan(mode, d, true, lite).then((r) => ok() && reply(r || { blockedCount: 0, message: "Scan stopped" }));
      return true;
    }
    return false;
  });
}

async function init() {
  if (!ok()) return;
  cleanStrays();
  if (window.location.pathname.includes("/account/blocks.php")) return syncBlocks();
  await highlightBlocked();
  const s = await get(["autoRun"]);
  if (ok() && (s.autoRun !== undefined ? s.autoRun : true)) {
    await runScan("current", 1, false);
  }
}

void init();
