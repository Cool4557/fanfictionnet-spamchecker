const MAX_DEPTH = 100;

document.addEventListener("DOMContentLoaded", () => {
  const $ = (id) => document.getElementById(id);
  const settingsBox = $("settingsPanel");
  const logsBox = $("logsPanel");
  const toggleSettings = $("toggleSettingsBtn");
  const autoBlock = $("autoBlock");
  const autoRun = $("autoRun");
  const omitSpam = $("omitSpam");
  const depth = $("depthInput");
  const logs = $("logsBtn");
  const liteDepthBtn = $("liteDepthBtn");
  const closeLogs = $("closeLogsBtn");
  const logsCount = $("logsCountLabel");
  const logsList = $("logsList");
  const copyLogs = $("copyLogsBtn");
  const reimportFile = $("reimportFileBtn");
  const progress = $("progressText");
  const status = $("statusText");
  const scanCurrent = $("scanCurrentBtn");
  const scanDepth = $("scanDepthBtn");
  const quitScan = $("quitScanBtn");

  let tabId = null;
  let liteDepth = false;
  let blocked = [];

  const clamp = (v) => {
    const n = parseInt(v, 10);
    return Number.isNaN(n) ? 10 : Math.min(MAX_DEPTH, Math.max(1, n));
  };

  const setScanning = (on) => {
    scanCurrent.disabled = on;
    scanDepth.disabled = on;
    quitScan.style.display = on ? "inline-block" : "none";
  };

  const drawLite = () => {
    liteDepthBtn.textContent = liteDepth ? "Lite Depth Mode: ON" : "Lite Depth Mode: OFF";
    liteDepthBtn.classList.toggle("mode-active", liteDepth);
  };

  const drawLogs = (ids) => {
    blocked = Array.isArray(ids) ? ids : [];
    logsCount.textContent = `Blocked Users (${blocked.length})`;
    logsList.textContent = blocked.length ? blocked.join("\n") : "No blocked user IDs yet.";
  };

  const drawCounts = (d) => {
    const c = Array.isArray(d.blockedIds) ? d.blockedIds.length : 0;
    const p = Array.isArray(d.pendingBlockIds) ? d.pendingBlockIds.length : 0;
    status.textContent = p > 0 ? `Blocked IDs stored: ${c} (${p} blocking...)` : `Blocked IDs stored: ${c}`;
  };

  const isMyScan = (st) => {
    if (!st || typeof st !== "object") return false;
    return tabId !== null && typeof st.tabId === "number"
      ? Boolean(st.isScanning) && st.tabId === tabId
      : Boolean(st.isScanning);
  };

  const parseIds = (txt) => {
    if (!txt) return [];
    const out = [];
    for (const line of txt.split(/\r?\n/)) {
      const clean = line.replace(/#.*$/, "").trim();
      if (!clean) continue;
      const nums = clean.match(/\d+/g);
      if (nums) out.push(...nums);
    }
    return out;
  };

  async function readFile() {
    for (const name of ["blockedusers", "blockedusers.txt"]) {
      try {
        const res = await fetch(chrome.runtime.getURL(name));
        if (res.ok) return parseIds(await res.text());
      } catch (_e) {}
    }
    return [];
  }

  function importFile(force = false) {
    return new Promise((resolve) => {
      chrome.storage.local.get(["blockedIds", "importedBlockedUsersFile"], async (d) => {
        if (!force && d.importedBlockedUsersFile) return resolve(0);
        const fileIds = await readFile();
        const set = new Set(Array.isArray(d.blockedIds) ? d.blockedIds : []);
        let added = 0;
        for (const id of fileIds) {
          if (!set.has(id)) {
            set.add(id);
            added++;
          }
        }
        const next = Array.from(set);
        chrome.storage.local.set({ blockedIds: next, importedBlockedUsersFile: true }, () => {
          drawCounts({ blockedIds: next });
          drawLogs(next);
          resolve(added);
        });
      });
    });
  }

  function syncUi() {
    chrome.storage.local.get(
      ["autoBlock", "autoRun", "omitSpam", "maxDepth", "liteDepthMode", "blockedIds", "pendingBlockIds", "scanProgress", "isScanning", "scanState"],
      (d) => {
        autoBlock.checked = d.autoBlock !== undefined ? d.autoBlock : true;
        autoRun.checked = d.autoRun !== undefined ? d.autoRun : true;
        omitSpam.checked = Boolean(d.omitSpam);
        depth.value = clamp(d.maxDepth || 10);
        liteDepth = Boolean(d.liteDepthMode);
        drawLite();
        drawCounts(d);
        drawLogs(d.blockedIds);
        progress.textContent = d.scanProgress || "Idle";
        setScanning(d.scanState ? isMyScan(d.scanState) : Boolean(d.isScanning));
      }
    );
  }

  function savePrefs(show = false) {
    const maxDepth = clamp(depth.value);
    depth.value = maxDepth;
    chrome.storage.local.set(
      {
        autoBlock: autoBlock.checked,
        autoRun: autoRun.checked,
        omitSpam: omitSpam.checked,
        maxDepth,
        liteDepthMode: liteDepth
      },
      () => {
        if (show) progress.textContent = "Settings saved";
      }
    );
  }

  chrome.tabs.query({ active: true, currentWindow: true }, async (tabs) => {
    tabId = tabs[0]?.id ?? null;
    await importFile(false);
    syncUi();
  });

  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== "local") return;
    if (ch.scanProgress) progress.textContent = ch.scanProgress.newValue || "Idle";
    if (ch.scanState) setScanning(isMyScan(ch.scanState.newValue));
    else if (ch.isScanning && !ch.scanState) setScanning(Boolean(ch.isScanning.newValue));
    if (ch.liteDepthMode !== undefined) {
      liteDepth = Boolean(ch.liteDepthMode.newValue);
      drawLite();
    }
    if (ch.blockedIds || ch.pendingBlockIds) {
      chrome.storage.local.get(["blockedIds", "pendingBlockIds"], (d) => {
        drawCounts(d);
        if (ch.blockedIds) drawLogs(d.blockedIds);
      });
    }
  });

  toggleSettings.addEventListener("click", () => {
    const show = settingsBox.style.display !== "block";
    settingsBox.style.display = show ? "block" : "none";
    if (!show) logsBox.style.display = "none";
  });

  logs.addEventListener("click", () => {
    drawLogs(blocked);
    logsBox.style.display = "block";
  });

  closeLogs.addEventListener("click", () => {
    logsBox.style.display = "none";
  });

  copyLogs.addEventListener("click", async () => {
    if (!blocked.length) return;
    try {
      await navigator.clipboard.writeText(blocked.join("\n"));
      progress.textContent = `Copied ${blocked.length} IDs`;
    } catch (_e) {
      progress.textContent = "Could not copy IDs";
    }
  });

  reimportFile.addEventListener("click", async () => {
    const added = await importFile(true);
    progress.textContent = added > 0 ? `Imported ${added} new IDs` : "File up to date";
  });

  liteDepthBtn.addEventListener("click", () => {
    liteDepth = !liteDepth;
    drawLite();
    chrome.storage.local.set({ liteDepthMode: liteDepth }, () => {
      progress.textContent = liteDepth ? "Lite Depth Mode enabled (1 review page/story)" : "Lite Depth Mode disabled";
    });
  });

  for (const inp of [autoBlock, autoRun, omitSpam, depth]) {
    inp.addEventListener("change", () => savePrefs(false));
  }
  $("saveSettingsBtn").addEventListener("click", () => savePrefs(true));

  quitScan.addEventListener("click", () => {
    setScanning(false);
    progress.textContent = "Scan stopped";
    chrome.storage.local.set({
      isScanning: false,
      scanStartedAt: null,
      scanState: { isScanning: false, tabId },
      scanProgress: "Scan stopped"
    });
    if (tabId !== null) {
      chrome.tabs.sendMessage(tabId, { action: "QUIT_SCAN" }, () => void chrome.runtime.lastError);
    }
  });

  function triggerScan(action, startMsg) {
    const d = clamp(depth.value);
    progress.textContent = startMsg;
    setScanning(true);

    const run = (id) => {
      tabId = id ?? null;
      if (!tabId) {
        progress.textContent = "No active tab found";
        setScanning(false);
        chrome.storage.local.set({
          scanProgress: "No active tab found",
          isScanning: false,
          scanState: { isScanning: false, tabId: null }
        });
        return;
      }
      chrome.storage.local.set({
        scanProgress: startMsg,
        isScanning: true,
        scanState: { isScanning: true, tabId }
      });
      chrome.tabs.sendMessage(tabId, { action, depth: d, liteDepthMode: liteDepth }, () => {
        if (chrome.runtime.lastError) {
          chrome.storage.local.set({
            scanProgress: "Refresh your page & try again",
            isScanning: false,
            scanState: { isScanning: false, tabId }
          });
        }
      });
    };

    if (tabId !== null) run(tabId);
    else chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => run(tabs[0]?.id ?? null));
  }

  scanCurrent.addEventListener("click", () => triggerScan("SCAN_CURRENT_ONLY", "Scanning current page..."));
  scanDepth.addEventListener("click", () => triggerScan("RUN_DEPTH_SCAN", "0 stories checked..."));
});
