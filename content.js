window.addEventListener("error", (event) => {
  if (
    event?.error?.message?.includes("Extension context invalidated") ||
    event?.message?.includes("Extension context invalidated")
  ) {
    event.preventDefault();
  }
});

window.addEventListener("unhandledrejection", (event) => {
  const reason = event?.reason?.message || String(event?.reason || "");
  if (reason.includes("Extension context invalidated")) {
    event.preventDefault();
  }
});

const RECENT_STORY_TTL_MS = 3 * 60 * 1000;
const FETCH_TIMEOUT_MS = 6000;
const MAX_PAGES_PER_STORY_IN_LISTING_CRAWL = 3;
const MAX_SCAN_DEPTH = 100;

let activeScanToken = 0;
let activeScanIsUserInitiated = false;

function isExtensionContextValid() {
  try {
    return Boolean(chrome?.runtime?.id && chrome?.storage?.local);
  } catch (_err) {
    return false;
  }
}

async function safeStorageGet(keys) {
  if (!isExtensionContextValid()) return {};
  try {
    return await chrome.storage.local.get(keys);
  } catch (_err) {
    return {};
  }
}

async function safeStorageSet(obj) {
  if (!isExtensionContextValid()) return false;
  try {
    await chrome.storage.local.set(obj);
    return true;
  } catch (_err) {
    return false;
  }
}

async function safeStorageRemove(keys) {
  if (!isExtensionContextValid()) return false;
  try {
    await chrome.storage.local.remove(keys);
    return true;
  } catch (_err) {
    return false;
  }
}

function safeSendMessage(message) {
  if (!isExtensionContextValid()) return;
  try {
    chrome.runtime.sendMessage(message, () => {
      void chrome.runtime.lastError;
    });
  } catch (_err) {
    // Ignore if extension context was invalidated
  }
}

function isScanCancelled(token, originUrl) {
  return !isExtensionContextValid() || token !== activeScanToken || window.location.href !== originUrl;
}

async function quitActiveScan() {
  activeScanToken++;
  activeScanIsUserInitiated = false;
  if (!isExtensionContextValid()) return;
  await safeStorageSet({
    isScanning: false,
    scanStartedAt: null,
    scanState: { isScanning: false },
    scanProgress: "Scan stopped"
  });
}

function cancellableSleep(ms, token, originUrl) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      resolve(!isScanCancelled(token, originUrl) && isExtensionContextValid());
    }, ms);
    if (!isExtensionContextValid() || isScanCancelled(token, originUrl)) {
      clearTimeout(timer);
      resolve(false);
    }
  });
}

function normalizeText(text) {
  return text
    .toLowerCase()
    .replace(/\b([a-z0-9])(?:[.\-_*]+(?=[a-z0-9]\b))+/g, (match) =>
      match.replace(/[.\-_*]+/g, "")
    )
    .replace(/0/g, "o")
    .replace(/[1!|]/g, "i")
    .replace(/3/g, "e")
    .replace(/@/g, "a")
    .replace(/\$/g, "s")
    .replace(/7/g, "t");
}

const SPAM_RULES = [
  { pattern: /\bg\s*m\s*a\s*[il1]{1,2}\b/i, weight: 2, checkNormalized: true, instantFlag: true },
  { pattern: /\bdis+c[o0]rd\b/i, weight: 2, checkNormalized: true, instantFlag: true },
  { pattern: /\binst[a]?gram\b/i, weight: 2, checkNormalized: true, instantFlag: true },
  { pattern: /\bcom+is+on[s]?\b/i, weight: 2, checkNormalized: true, instantFlag: true },
  { pattern: /\bweb\s*t[o0]{1,2}n[s]?\b/i, weight: 2, checkNormalized: true, instantFlag: true },
  { pattern: /\bcom[i1]c[sx]?\b/i, weight: 1.5, checkNormalized: true, instantFlag: true },

  { pattern: /(?:^|\s)hey!/i, weight: 1, checkNormalized: false },
  { pattern: /\bsom[e]?\s*wher[e]?\s*els[e]?\b/i, weight: 1, checkNormalized: true },
  { pattern: /\b(?:one|1)\s*th[i1]ng\s*onl?y\b/i, weight: 1.5, checkNormalized: true },
  { pattern: /\bcon+ect\s*w[i1]th?\s*me\b/i, weight: 1.5, checkNormalized: true },
  { pattern: /\btranslat[e|ed|es|ing]*\s*beaut[i1]ful+y\b/i, weight: 2, checkNormalized: true },
  { pattern: /\bil+ustrat(?:e|ed|es|ing|ion|or)\b/i, weight: 1.5, checkNormalized: true },
  { pattern: /\bbring\s+your\s+stor(?:y|ies)\s+to\s+lif[e]?\b/i, weight: 2, checkNormalized: true },
  { pattern: /\bcover\s*art\b/i, weight: 1.5, checkNormalized: true },
  { pattern: /\b(?:add|reach\s*out\s*to)\s*me\b/i, weight: 1, checkNormalized: true },
  { pattern: /\bcol+ab[o]?rat(?:e|ion|ing)\b/i, weight: 1, checkNormalized: true },
  { pattern: /\bvisuali[sz](?:e|ed|es|ing)\s+your\b/i, weight: 1.5, checkNormalized: true }
];

function evaluateSpam(text) {
  if (!text) return { isSpam: false, score: 0, instant: false };

  const cleaned = normalizeText(text);
  let score = 0;
  let instant = false;

  for (const rule of SPAM_RULES) {
    const target = rule.checkNormalized ? cleaned : text;
    if (rule.pattern.test(target)) {
      score += rule.weight;
      if (rule.instantFlag) {
        instant = true;
      }
    }
  }

  return {
    isSpam: instant || score >= 2,
    score,
    instant
  };
}

function isLikelySpam(text) {
  return evaluateSpam(text).isSpam;
}

function extractUserId(href) {
  if (!href) return null;
  const match = href.match(/\/u\/(\d+)\//);
  return match ? match[1] : null;
}

function isActualReviewRow(row, doc = document) {
  if (!row || row.tagName !== "TR") return false;
  const table = row.closest("#gui_table1");
  if (!table || !row.closest("tbody")) return false;
  if (row.closest("thead, tfoot")) return false;
  if (row.querySelector("th")) return false;
  if (!row.querySelector("td")) return false;

  const hasReviewHeader = Boolean(table.querySelector("thead a[href*='/s/']"));
  const hasReviewAction = Boolean(
    row.querySelector("a[href*='rwid='], a[href*='report_review.php']")
  );
  const isReviewPath = window.location.pathname.startsWith("/r/");
  const isVirtualReviewDoc = Boolean(doc !== document && doc.querySelector("#gui_table1 thead a[href*='/s/']"));

  return Boolean(hasReviewHeader || hasReviewAction || isReviewPath || isVirtualReviewDoc);
}

function cleanNonReviewElements() {
  for (const badge of document.querySelectorAll(".ffn-scam-badge")) {
    const row = badge.closest("tr");
    if (!isActualReviewRow(row, document)) {
      badge.remove();
    }
  }

  for (const el of document.querySelectorAll("[data-ffn-flagged='true'], [data-ffn-review-row='true']")) {
    if (!isActualReviewRow(el, document)) {
      delete el.dataset.ffnFlagged;
      delete el.dataset.ffnReviewRow;
      el.hidden = false;
      el.style.removeProperty("background-color");
      el.style.removeProperty("border");
      el.style.removeProperty("border-top");
      el.style.removeProperty("border-bottom");
      el.style.removeProperty("border-radius");
      el.style.removeProperty("padding");
      el.style.removeProperty("display");
      for (const child of el.children) {
        child.style.removeProperty("background-color");
        child.style.removeProperty("border-top");
        child.style.removeProperty("border-bottom");
      }
    }
  }
}

function createWarningBadge(userId, isBlocked) {
  const badge = document.createElement("span");
  const statusTag = isBlocked ? "Auto-Blocked" : "Flagged Only";
  badge.className = "ffn-scam-badge";
  badge.textContent = `Warning: Possible spam${userId ? ` (ID: ${userId} - ${statusTag})` : ""}`;
  badge.style.cssText = `
    background-color: #d35400;
    color: #ffffff;
    font-weight: bold;
    font-size: 11px;
    padding: 2px 6px;
    border-radius: 0;
    display: inline-block;
    margin-bottom: 4px;
  `;
  return badge;
}

function applyOmitStateToReviewRow(row, omitSpam, doc = document) {
  if (!isActualReviewRow(row, doc)) return;
  if (omitSpam) {
    row.hidden = true;
    row.style.setProperty("display", "none", "important");
  } else {
    row.hidden = false;
    row.style.removeProperty("display");
  }
}

function flagReviewRowAsSpam(row, userId, isBlocked, omitSpam = false, doc = document) {
  if (!isActualReviewRow(row, doc)) return;

  if (row.dataset.ffnFlagged === "true") {
    applyOmitStateToReviewRow(row, omitSpam, doc);
    return;
  }

  row.dataset.ffnFlagged = "true";

  const badge = createWarningBadge(userId, isBlocked);
  const cells = Array.from(row.children).filter((el) => el.tagName === "TD");

  for (const cell of cells) {
    cell.style.backgroundColor = "#FFE5B4";
    cell.style.borderTop = "1px solid #FFA500";
    cell.style.borderBottom = "1px solid #FFA500";
  }

  const targetCell = cells[cells.length - 1] || cells[0];
  if (targetCell) {
    badge.style.marginRight = "6px";
    targetCell.prepend(badge);
  }

  applyOmitStateToReviewRow(row, omitSpam, doc);
}

function updateAllFlaggedReviewVisibility(omitSpam) {
  const flaggedReviewRows = document.querySelectorAll(
    "#gui_table1 tbody tr[data-ffn-review-row='true'][data-ffn-flagged='true']"
  );
  for (const row of flaggedReviewRows) {
    applyOmitStateToReviewRow(row, omitSpam, document);
  }
}

async function highlightKnownBlockedRows() {
  if (!isExtensionContextValid()) return;
  cleanNonReviewElements();

  const settings = await safeStorageGet(["autoBlock", "omitSpam", "blockedIds"]);
  if (!isExtensionContextValid()) return;

  const shouldAutoBlock = settings.autoBlock !== undefined ? settings.autoBlock : true;
  const shouldOmitSpam = settings.omitSpam !== undefined ? Boolean(settings.omitSpam) : false;
  const knownBlocked = new Set(Array.isArray(settings.blockedIds) ? settings.blockedIds : []);

  if (knownBlocked.size === 0) {
    updateAllFlaggedReviewVisibility(shouldOmitSpam);
    return;
  }

  const reviewRows = getReviewRows(document);
  for (const row of reviewRows) {
    const userLink = row.querySelector("a[href*='/u/']");
    const userId = userLink ? extractUserId(userLink.getAttribute("href")) : null;
    if (userId && knownBlocked.has(userId)) {
      flagReviewRowAsSpam(row, userId, shouldAutoBlock, shouldOmitSpam, document);
    }
  }

  updateAllFlaggedReviewVisibility(shouldOmitSpam);
}

function findBlockFormControls(doc) {
  const forms = Array.from(doc.querySelectorAll("form")).filter((form) => {
    const action = (form.getAttribute("action") || "").toLowerCase();
    const id = (form.getAttribute("id") || "").toLowerCase();
    const html = (form.innerHTML || "").toLowerCase();
    if (action.includes("search") || id.includes("search")) return false;
    return action.includes("block") || html.includes("userid") || html.includes("block");
  });

  for (const form of forms) {
    const input = form.querySelector(
      "input[name='userid'], input[name='userids'], input[name='block_id'], textarea[name='userid'], input[type='text']"
    );
    if (input) {
      const submit = form.querySelector("button[type='submit'], input[type='submit']");
      return { form, input, submit };
    }
  }

  return null;
}

let isSyncingBlockPage = false;

async function syncWithNativeBlockPage() {
  if (!window.location.pathname.includes("/account/blocks.php")) return;
  if (!isExtensionContextValid() || isSyncingBlockPage) return;

  isSyncingBlockPage = true;
  try {
    const settings = await safeStorageGet([
      "pendingBlockIds",
      "autoBlock",
      "autoBlockSessionUntil"
    ]);
    const shouldAutoBlock = settings.autoBlock !== undefined ? settings.autoBlock : true;
    const pending = Array.isArray(settings.pendingBlockIds) ? [...settings.pendingBlockIds] : [];
    const now = Date.now();
    const hasActiveSession =
      typeof settings.autoBlockSessionUntil === "number" &&
      settings.autoBlockSessionUntil > now;

    if (!shouldAutoBlock) return;

    if (pending.length === 0) {
      if (hasActiveSession) {
        await safeStorageRemove("autoBlockSessionUntil");
        if (document.visibilityState === "hidden") {
          safeSendMessage({ type: "FFN_CLOSE_BLOCK_TAB" });
        }
      }
      return;
    }

    const target = findBlockFormControls(document);
    if (!target || !target.submit) return;

    const nextId = pending.shift();
    await safeStorageSet({
      pendingBlockIds: pending,
      autoBlockSessionUntil: Date.now() + 30000
    });

    target.input.focus();
    target.input.value = nextId;
    target.input.dispatchEvent(new Event("input", { bubbles: true }));
    target.input.dispatchEvent(new Event("change", { bubbles: true }));
    target.input.style.backgroundColor = "#FFE5B4";

    await new Promise((r) => setTimeout(r, 300));
    if (!isExtensionContextValid()) return;
    target.submit.click();
  } finally {
    isSyncingBlockPage = false;
  }
}

async function saveBlockedId(userId) {
  if (!userId || !isExtensionContextValid()) return;
  const normalizedId = String(userId).trim();
  if (!normalizedId) return;

  const data = await safeStorageGet(["blockedIds", "pendingBlockIds"]);
  const blockedIds = new Set(Array.isArray(data.blockedIds) ? data.blockedIds : []);
  const pendingIds = new Set(Array.isArray(data.pendingBlockIds) ? data.pendingBlockIds : []);

  let changed = false;
  if (!blockedIds.has(normalizedId)) {
    blockedIds.add(normalizedId);
    pendingIds.add(normalizedId);
    changed = true;
  }

  if (changed) {
    await safeStorageSet({
      blockedIds: Array.from(blockedIds),
      pendingBlockIds: Array.from(pendingIds)
    });
    safeSendMessage({
      type: "FFN_QUEUE_BLOCK_IDS",
      userIds: [normalizedId]
    });
  }
}

async function setProgress(text, isScanning = null, trackScanning = true) {
  if (!isExtensionContextValid()) return;
  const payload = { scanProgress: text };
  if (typeof isScanning === "boolean" && trackScanning) {
    payload.isScanning = isScanning;
    payload.scanStartedAt = isScanning ? Date.now() : null;
  }
  await safeStorageSet(payload);
}

async function fetchWithTimeout(url, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { credentials: "include", signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function getActiveRecentStories() {
  if (!isExtensionContextValid()) return {};
  const data = await safeStorageGet(["recentCheckedStories"]);
  const raw = data.recentCheckedStories && typeof data.recentCheckedStories === "object"
    ? data.recentCheckedStories
    : {};
  const now = Date.now();
  const pruned = {};
  let changed = false;

  for (const [storyId, checkedAt] of Object.entries(raw)) {
    if (typeof checkedAt === "number" && now - checkedAt < RECENT_STORY_TTL_MS) {
      pruned[storyId] = checkedAt;
    } else {
      changed = true;
    }
  }

  if (changed) {
    await safeStorageSet({ recentCheckedStories: pruned });
  }

  return pruned;
}

async function markStoryRecentlyChecked(storyId) {
  if (!storyId || !isExtensionContextValid()) return;
  const recent = await getActiveRecentStories();
  recent[storyId] = Date.now();
  await safeStorageSet({ recentCheckedStories: recent });
}

function shuffleArray(items) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function getReviewRows(doc) {
  const tbody = doc.querySelector("#gui_table1 tbody");
  if (!tbody) return [];

  const candidates = Array.from(tbody.querySelectorAll("tr"));

  return candidates.filter((row, idx, arr) => {
    if (arr.indexOf(row) !== idx) return false;
    if (!isActualReviewRow(row, doc)) return false;
    const text = (row.textContent || "").trim();
    if (!text) return false;
    row.dataset.ffnReviewRow = "true";
    return true;
  });
}

async function scanPageDocument(doc = document, isLiveDom = true) {
  if (!isExtensionContextValid()) return 0;
  if (isLiveDom) {
    cleanNonReviewElements();
  }

  const settings = await safeStorageGet(["autoBlock", "omitSpam", "blockedIds"]);
  if (!isExtensionContextValid()) return 0;

  const shouldAutoBlock = settings.autoBlock !== undefined ? settings.autoBlock : true;
  const shouldOmitSpam = settings.omitSpam !== undefined ? Boolean(settings.omitSpam) : false;
  const knownBlocked = new Set(Array.isArray(settings.blockedIds) ? settings.blockedIds : []);

  const reviewRows = getReviewRows(doc);
  for (const row of reviewRows) {
    const text = row.textContent || "";
    const userLink = row.querySelector("a[href*='/u/']");
    const userId = userLink ? extractUserId(userLink.getAttribute("href")) : null;
    const isKnownBlockedUser = Boolean(userId && knownBlocked.has(userId));

    if (isLikelySpam(text) || isKnownBlockedUser) {
      if (isLiveDom) {
        flagReviewRowAsSpam(row, userId, shouldAutoBlock, shouldOmitSpam, doc);
      }
      if (userId && shouldAutoBlock) {
        await saveBlockedId(userId);
      }
    }
  }

  if (isLiveDom) {
    updateAllFlaggedReviewVisibility(shouldOmitSpam);
  }

  const latest = await safeStorageGet(["blockedIds"]);
  return Array.isArray(latest.blockedIds) ? latest.blockedIds.length : 0;
}

function getAllStoryReviewEntriesFromListing(doc) {
  if (!isExtensionContextValid()) return [];
  const scope = doc.querySelector("#content_wrapper_inner");
  if (!scope) return [];
  const reviewLinks = Array.from(scope.querySelectorAll(".z-list a[href*='/r/']"));
  const byStoryId = new Map();

  for (const link of reviewLinks) {
    if (!isExtensionContextValid()) break;
    const href = link.getAttribute("href");
    if (!href) continue;

    const match = href.match(/\/r\/(\d+)(?:\/|$)/);
    if (!match) continue;

    const storyId = match[1];
    if (!byStoryId.has(storyId)) {
      byStoryId.set(storyId, {
        storyId,
        reviewUrl: new URL(`/r/${storyId}/`, window.location.origin).href
      });
    }
  }

  return Array.from(byStoryId.values());
}

function getReviewPaginationInfo() {
  const path = window.location.pathname;
  const segments = path.split("/").filter(Boolean);

  if (segments[0] !== "r" || !segments[1]) return null;

  const storyId = segments[1];
  const chapterId = segments[2] || "0";
  const startPage = segments[3] ? parseInt(segments[3], 10) : 1;

  if (Number.isNaN(startPage)) return null;

  return {
    storyId,
    baseUrl: `${window.location.origin}/r/${storyId}/${chapterId}/`,
    startPage
  };
}

function extractAdditionalReviewPageUrls(doc, storyId, origin, maxExtra = MAX_PAGES_PER_STORY_IN_LISTING_CRAWL - 1) {
  const urls = new Set();
  if (!doc || !storyId || maxExtra <= 0) return [];

  const links = Array.from(doc.querySelectorAll(`a[href*='/r/${storyId}/']`));
  for (const link of links) {
    const href = link.getAttribute("href");
    if (!href) continue;
    try {
      const parsed = new URL(href, origin);
      const parts = parsed.pathname.split("/").filter(Boolean);
      if (parts[0] === "r" && parts[1] === String(storyId) && parts[3]) {
        const pageNum = parseInt(parts[3], 10);
        if (!Number.isNaN(pageNum) && pageNum > 1) {
          urls.add(parsed.href);
        }
      }
    } catch (_err) {
      // Ignore malformed URLs
    }
  }

  return Array.from(urls).slice(0, maxExtra);
}

async function crawlDepth(maxDepth, token, originUrl, liteDepthMode = false) {
  const pageInfo = getReviewPaginationInfo();

  if (pageInfo) {
    await markStoryRecentlyChecked(pageInfo.storyId);
    let pagesCrawled = 0;
    const visitedUrls = new Set([window.location.href]);

    const linkedUrls = extractAdditionalReviewPageUrls(
      document,
      pageInfo.storyId,
      window.location.origin,
      Math.max(0, maxDepth - 1)
    );

    const candidateUrls = [...linkedUrls];
    for (let i = 1; i < maxDepth; i++) {
      const nextPage = pageInfo.startPage + i;
      candidateUrls.push(`${pageInfo.baseUrl}${nextPage}/`);
    }

    for (const targetUrl of candidateUrls) {
      if (isScanCancelled(token, originUrl)) break;
      if (pagesCrawled >= maxDepth - 1) break;
      if (visitedUrls.has(targetUrl)) continue;
      visitedUrls.add(targetUrl);

      try {
        const shouldContinue = await cancellableSleep(600, token, originUrl);
        if (!shouldContinue) break;

        const response = await fetchWithTimeout(targetUrl);
        if (isScanCancelled(token, originUrl)) break;
        if (!response.ok) continue;

        const html = await response.text();
        if (isScanCancelled(token, originUrl)) break;

        const parser = new DOMParser();
        const virtualDoc = parser.parseFromString(html, "text/html");

        const rows = getReviewRows(virtualDoc);
        if (rows.length === 0) continue;

        await scanPageDocument(virtualDoc, true);
        pagesCrawled++;
        if (!isScanCancelled(token, originUrl)) {
          await setProgress(`${pagesCrawled} ${pagesCrawled === 1 ? "page" : "pages"} checked`, true);
        }
      } catch (_err) {
        continue;
      }
    }

    return { type: "review-pages", count: pagesCrawled, skippedRecent: 0, totalFound: 0 };
  }

  const allEntries = getAllStoryReviewEntriesFromListing(document);
  const recentMap = await getActiveRecentStories();
  const uncheckedEntries = allEntries.filter((entry) => !recentMap[entry.storyId]);
  const skippedRecent = allEntries.length - uncheckedEntries.length;

  const selectedEntries = shuffleArray(uncheckedEntries).slice(0, maxDepth);
  let storiesScanned = 0;

  if (selectedEntries.length === 0) {
    return {
      type: "stories",
      count: 0,
      skippedRecent,
      totalFound: allEntries.length
    };
  }

  for (const entry of selectedEntries) {
    if (isScanCancelled(token, originUrl)) break;

    try {
      const shouldContinue = await cancellableSleep(600, token, originUrl);
      if (!shouldContinue) break;

      const response = await fetchWithTimeout(entry.reviewUrl);
      if (isScanCancelled(token, originUrl)) break;
      if (!response.ok) {
        await markStoryRecentlyChecked(entry.storyId);
        continue;
      }

      const html = await response.text();
      if (isScanCancelled(token, originUrl)) break;

      const parser = new DOMParser();
      const virtualDoc = parser.parseFromString(html, "text/html");

      await scanPageDocument(virtualDoc, false);

      if (!liteDepthMode) {
        const extraPageUrls = extractAdditionalReviewPageUrls(
          virtualDoc,
          entry.storyId,
          window.location.origin
        );
        for (const extraUrl of extraPageUrls) {
          if (isScanCancelled(token, originUrl)) break;
          const okToSleep = await cancellableSleep(500, token, originUrl);
          if (!okToSleep) break;

          try {
            const extraRes = await fetchWithTimeout(extraUrl);
            if (isScanCancelled(token, originUrl)) break;
            if (!extraRes.ok) continue;
            const extraHtml = await extraRes.text();
            if (isScanCancelled(token, originUrl)) break;
            const extraDoc = parser.parseFromString(extraHtml, "text/html");
            await scanPageDocument(extraDoc, false);
          } catch (_extraErr) {
            // Ignore individual extra page errors
          }
        }
      }

      await markStoryRecentlyChecked(entry.storyId);
      storiesScanned++;
      if (!isScanCancelled(token, originUrl)) {
        await setProgress(`${storiesScanned} ${storiesScanned === 1 ? "story" : "stories"} checked`, true);
      }
    } catch (_err) {
      continue;
    }
  }

  return {
    type: "stories",
    count: storiesScanned,
    skippedRecent,
    totalFound: allEntries.length
  };
}

async function executeFullScan(mode, depth, userInitiated = false, liteDepthOverride = null) {
  if (!isExtensionContextValid()) return null;
  const clampedDepth = Math.min(MAX_SCAN_DEPTH, Math.max(1, Number(depth) || 10));
  const token = ++activeScanToken;
  activeScanIsUserInitiated = userInitiated;
  const originUrl = window.location.href;

  const settings = await safeStorageGet(["liteDepthMode"]);
  const useLiteDepth =
    typeof liteDepthOverride === "boolean"
      ? liteDepthOverride
      : Boolean(settings.liteDepthMode);

  try {
    if (userInitiated) {
      await setProgress(mode === "depth" ? "0 stories checked..." : "Scanning current page...", true, true);
    }
    const blockedCount = await scanPageDocument(document, true);
    if (isScanCancelled(token, originUrl)) return null;

    let crawlResult = { type: "none", count: 0, skippedRecent: 0, totalFound: 0 };

    if (mode === "depth") {
      crawlResult = await crawlDepth(clampedDepth, token, originUrl, useLiteDepth);
    }

    if (isScanCancelled(token, originUrl)) return null;

    const latest = await safeStorageGet(["blockedIds"]);
    const finalCount = Array.isArray(latest.blockedIds) ? latest.blockedIds.length : blockedCount;

    let statusMessage = "Done: current page scanned";
    if (mode === "depth") {
      if (crawlResult.type === "stories") {
        if (crawlResult.totalFound === 0) {
          statusMessage = "Done: no story review links found";
        } else if (crawlResult.count === 0 && crawlResult.skippedRecent > 0) {
          statusMessage = `Done: 0 new (${crawlResult.skippedRecent} checked in last 3m)`;
        } else {
          const label = crawlResult.count === 1 ? "story" : "stories";
          statusMessage = crawlResult.skippedRecent > 0
            ? `Done: ${crawlResult.count} ${label} checked (${crawlResult.skippedRecent} skipped)`
            : `Done: ${crawlResult.count} ${label} checked`;
        }
      } else {
        const label = crawlResult.count === 1 ? "page" : "pages";
        statusMessage = `Done: ${crawlResult.count} deeper ${label} checked`;
      }
    }

    await setProgress(statusMessage, false, userInitiated);
    return { blockedCount: finalCount, message: statusMessage };
  } catch (_err) {
    if (!isScanCancelled(token, originUrl)) {
      await setProgress("Done: scan finished with warnings", false, userInitiated);
    }
    const latest = await safeStorageGet(["blockedIds"]);
    return {
      blockedCount: Array.isArray(latest.blockedIds) ? latest.blockedIds.length : 0,
      message: "Done: scan finished with warnings"
    };
  } finally {
    if (token === activeScanToken && userInitiated && isExtensionContextValid()) {
      activeScanIsUserInitiated = false;
      await safeStorageSet({
        isScanning: false,
        scanStartedAt: null,
        scanState: { isScanning: false }
      });
    }
  }
}

window.addEventListener("pagehide", () => {
  activeScanToken++;
  if (activeScanIsUserInitiated) {
    activeScanIsUserInitiated = false;
    safeStorageSet({
      isScanning: false,
      scanStartedAt: null,
      scanState: { isScanning: false }
    });
  }
});

if (isExtensionContextValid()) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (!isExtensionContextValid() || area !== "local") return;
    if (changes.blockedIds) {
      void highlightKnownBlockedRows();
    }
    if (changes.omitSpam) {
      const shouldOmit = Boolean(changes.omitSpam.newValue);
      updateAllFlaggedReviewVisibility(shouldOmit);
      if (shouldOmit) {
        void highlightKnownBlockedRows();
      }
    }
    if (changes.pendingBlockIds && window.location.pathname.includes("/account/blocks.php")) {
      const nextPending = Array.isArray(changes.pendingBlockIds.newValue)
        ? changes.pendingBlockIds.newValue
        : [];
      if (nextPending.length > 0) {
        void syncWithNativeBlockPage();
      }
    }
  });
}

async function init() {
  if (!isExtensionContextValid()) return;
  cleanNonReviewElements();

  if (window.location.pathname.includes("/account/blocks.php")) {
    await syncWithNativeBlockPage();
    return;
  }

  await highlightKnownBlockedRows();

  const settings = await safeStorageGet(["autoRun"]);
  if (!isExtensionContextValid()) return;
  const autoRun = settings.autoRun !== undefined ? settings.autoRun : true;

  if (autoRun) {
    await executeFullScan("current", 1, false);
  }
}

if (isExtensionContextValid()) {
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!isExtensionContextValid()) return false;
    const typeOrAction = msg?.type || msg?.action;

    if (typeOrAction === "FFN_QUIT_SCAN" || typeOrAction === "QUIT_SCAN" || typeOrAction === "STOP_SCAN") {
      void quitActiveScan().then(() => {
        if (isExtensionContextValid()) {
          sendResponse({ stopped: true, message: "Scan stopped" });
        }
      });
      return true;
    }

    if (typeOrAction === "FFN_START_SCAN" || typeOrAction === "SCAN_CURRENT_ONLY" || typeOrAction === "RUN_DEPTH_SCAN") {
      const mode = msg?.mode || (typeOrAction === "SCAN_CURRENT_ONLY" ? "current" : "depth");
      const depth = Math.min(MAX_SCAN_DEPTH, Math.max(1, Number(msg?.depth) || 10));
      const liteDepthOverride = typeof msg?.liteDepthMode === "boolean" ? msg.liteDepthMode : null;

      (async () => {
        const result = await executeFullScan(mode, depth, true, liteDepthOverride);
        if (isExtensionContextValid()) {
          sendResponse(result || { blockedCount: 0, message: "Scan stopped" });
        }
      })();

      return true;
    }
    return false;
  });
}

void init();
