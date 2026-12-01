document.addEventListener("DOMContentLoaded", () => {
  const MAX_DEPTH = 100;
  const settingsPanel = document.getElementById("settingsPanel");
  const logsPanel = document.getElementById("logsPanel");
  const toggleSettingsBtn = document.getElementById("toggleSettingsBtn");
  const autoBlockEl = document.getElementById("autoBlock");
  const autoRunEl = document.getElementById("autoRun");
  const omitSpamEl = document.getElementById("omitSpam");
  const depthEl = document.getElementById("depthInput");
  const logsBtn = document.getElementById("logsBtn");
  const liteDepthBtn = document.getElementById("liteDepthBtn");
  const closeLogsBtn = document.getElementById("closeLogsBtn");
  const logsCountLabel = document.getElementById("logsCountLabel");
  const logsListEl = document.getElementById("logsList");
  const copyLogsBtn = document.getElementById("copyLogsBtn");
  const reimportFileBtn = document.getElementById("reimportFileBtn");
  const progressEl = document.getElementById("progressText");
  const statusEl = document.getElementById("statusText");
  const scanCurrentBtn = document.getElementById("scanCurrentBtn");
  const scanDepthBtn = document.getElementById("scanDepthBtn");
  const quitScanBtn = document.getElementById("quitScanBtn");

  let activeTabId = null;
  let liteDepthMode = false;
  let currentBlockedIds = [];

  function clampDepth(val) {
    const parsed = parseInt(val, 10);
    if (Number.isNaN(parsed)) return 10;
    return Math.min(MAX_DEPTH, Math.max(1, parsed));
  }

  function setScanningState(isScanning) {
    scanCurrentBtn.disabled = isScanning;
    scanDepthBtn.disabled = isScanning;
    quitScanBtn.style.display = isScanning ? "inline-block" : "none";
  }

  function renderLiteDepthButton() {
    liteDepthBtn.textContent = liteDepthMode ? "Light Depth Mode (On)" : "Light Depth Mode (Off)";
    liteDepthBtn.classList.toggle("mode-active", liteDepthMode);
  }

  function renderLogs(blockedIds) {
    const ids = Array.isArray(blockedIds) ? blockedIds : [];
    currentBlockedIds = ids;
    logsCountLabel.textContent = `Blocked Users (${ids.length})`;
    logsListEl.textContent = ids.length > 0 ? ids.join("\n") : "No blocked user IDs yet.";
  }

  function renderCounts(data) {
    const count = Array.isArray(data.blockedIds) ? data.blockedIds.length : 0;
    const pending = Array.isArray(data.pendingBlockIds) ? data.pendingBlockIds.length : 0;
    statusEl.textContent = pending > 0
      ? `Blocked IDs stored: ${count} (${pending} blocking...)`
      : `Blocked IDs stored: ${count}`;
  }

  function isCurrentTabScanning(scanState) {
    if (!scanState || typeof scanState !== "object") return false;
    if (activeTabId !== null && typeof scanState.tabId === "number") {
      return Boolean(scanState.isScanning) && scanState.tabId === activeTabId;
    }
    return Boolean(scanState.isScanning);
  }

  function parseUserIdsFromText(rawText) {
    if (!rawText) return [];
    const lines = rawText.split(/\r?\n/);
    const ids = [];
    for (const line of lines) {
      const stripped = line.replace(/#.*$/, "").trim();
      if (!stripped) continue;
      const matches = stripped.match(/\d+/g);
      if (matches) {
        for (const num of matches) {
          ids.push(num);
        }
      }
    }
    return ids;
  }

  async function readBundledBlockedUsersFile() {
    const candidates = ["blockedusers", "blockedusers.txt"];
    for (const fileName of candidates) {
      try {
        const url = chrome.runtime.getURL(fileName);
        const res = await fetch(url);
        if (!res.ok) continue;
        const text = await res.text();
        return parseUserIdsFromText(text);
      } catch (_err) {
        // Try next candidate
      }
    }
    return [];
  }

  async function importBlockedUsersFromFile(force = false) {
    return new Promise((resolve) => {
      chrome.storage.local.get(["blockedIds", "importedBlockedUsersFile"], async (data) => {
        if (!force && data.importedBlockedUsersFile) {
          resolve(0);
          return;
        }

        const fileIds = await readBundledBlockedUsersFile();
        const existing = new Set(Array.isArray(data.blockedIds) ? data.blockedIds : []);
        let added = 0;

        for (const id of fileIds) {
          if (!existing.has(id)) {
            existing.add(id);
            added++;
          }
        }

        const nextBlocked = Array.from(existing);
        chrome.storage.local.set(
          {
            blockedIds: nextBlocked,
            importedBlockedUsersFile: true
          },
          () => {
            renderCounts({ blockedIds: nextBlocked });
            renderLogs(nextBlocked);
            resolve(added);
          }
        );
      });
    });
  }

  function syncFromStorage() {
    chrome.storage.local.get(
      [
        "autoBlock",
        "autoRun",
        "omitSpam",
        "maxDepth",
        "liteDepthMode",
        "blockedIds",
        "pendingBlockIds",
        "scanProgress",
        "isScanning",
        "scanState"
      ],
      (data) => {
        autoBlockEl.checked = data.autoBlock !== undefined ? data.autoBlock : true;
        autoRunEl.checked = data.autoRun !== undefined ? data.autoRun : true;
        omitSpamEl.checked = data.omitSpam !== undefined ? Boolean(data.omitSpam) : false;
        depthEl.value = clampDepth(data.maxDepth || 10);
        liteDepthMode = Boolean(data.liteDepthMode);
        renderLiteDepthButton();
        renderCounts(data);
        renderLogs(data.blockedIds);
        progressEl.textContent = data.scanProgress || "Idle";
        const scanning = data.scanState ? isCurrentTabScanning(data.scanState) : Boolean(data.isScanning);
        setScanningState(scanning);
      }
    );
  }

  function persistCurrentSettings(showSavedMessage = false) {
    const autoBlock = autoBlockEl.checked;
    const autoRun = autoRunEl.checked;
    const omitSpam = omitSpamEl.checked;
    const maxDepth = clampDepth(depthEl.value);
    depthEl.value = maxDepth;

    chrome.storage.local.set({ autoBlock, autoRun, omitSpam, maxDepth, liteDepthMode }, () => {
      if (showSavedMessage) {
        progressEl.textContent = "Settings saved";
      }
    });
  }

  chrome.tabs.query({ active: true, currentWindow: true }, async (tabs) => {
    activeTabId = tabs[0]?.id ?? null;
    await importBlockedUsersFromFile(false);
    syncFromStorage();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.scanProgress) {
      progressEl.textContent = changes.scanProgress.newValue || "Idle";
    }
    if (changes.scanState) {
      setScanningState(isCurrentTabScanning(changes.scanState.newValue));
    } else if (changes.isScanning && !changes.scanState) {
      setScanningState(Boolean(changes.isScanning.newValue));
    }
    if (changes.liteDepthMode !== undefined) {
      liteDepthMode = Boolean(changes.liteDepthMode.newValue);
      renderLiteDepthButton();
    }
    if (changes.blockedIds || changes.pendingBlockIds) {
      chrome.storage.local.get(["blockedIds", "pendingBlockIds"], (data) => {
        renderCounts(data);
        if (changes.blockedIds) {
          renderLogs(data.blockedIds);
        }
      });
    }
  });

  toggleSettingsBtn.addEventListener("click", () => {
    const isHidden = settingsPanel.style.display === "none" || !settingsPanel.style.display;
    settingsPanel.style.display = isHidden ? "block" : "none";
    if (!isHidden) {
      logsPanel.style.display = "none";
    }
  });

  logsBtn.addEventListener("click", () => {
    chrome.storage.local.get(["blockedIds"], (data) => {
      renderLogs(data.blockedIds);
      logsPanel.style.display = "block";
    });
  });

  closeLogsBtn.addEventListener("click", () => {
    logsPanel.style.display = "none";
  });

  copyLogsBtn.addEventListener("click", async () => {
    if (currentBlockedIds.length === 0) return;
    try {
      await navigator.clipboard.writeText(currentBlockedIds.join("\n"));
      progressEl.textContent = `Copied ${currentBlockedIds.length} IDs`;
    } catch (_err) {
      progressEl.textContent = "Could not copy IDs";
    }
  });

  reimportFileBtn.addEventListener("click", async () => {
    const added = await importBlockedUsersFromFile(true);
    progressEl.textContent = added > 0 ? `Imported ${added} new IDs` : "File up to date";
  });

  liteDepthBtn.addEventListener("click", () => {
    liteDepthMode = !liteDepthMode;
    renderLiteDepthButton();
    chrome.storage.local.set({ liteDepthMode }, () => {
      progressEl.textContent = liteDepthMode
        ? "Light Depth Mode enabled (1 Pg. Scan)"
        : "Light Depth Mode disabled";
    });
  });

  autoBlockEl.addEventListener("change", () => persistCurrentSettings(false));
  autoRunEl.addEventListener("change", () => persistCurrentSettings(false));
  omitSpamEl.addEventListener("change", () => persistCurrentSettings(false));
  depthEl.addEventListener("change", () => persistCurrentSettings(false));

  document.getElementById("saveSettingsBtn").addEventListener("click", () => {
    persistCurrentSettings(true);
  });

  quitScanBtn.addEventListener("click", () => {
    setScanningState(false);
    progressEl.textContent = "Scan stopped";
    chrome.storage.local.set({
      isScanning: false,
      scanStartedAt: null,
      scanState: { isScanning: false, tabId: activeTabId },
      scanProgress: "Scan stopped"
    });
    if (activeTabId !== null) {
      chrome.tabs.sendMessage(activeTabId, { action: "QUIT_SCAN" }, () => {
        void chrome.runtime.lastError;
      });
    }
  });

  function triggerTabScan(actionType, initialProgress) {
    const depth = clampDepth(depthEl.value);
    progressEl.textContent = initialProgress;
    setScanningState(true);

    const applyScan = (tabId) => {
      activeTabId = tabId ?? null;
      chrome.storage.local.set({
        scanProgress: initialProgress,
        isScanning: true,
        scanState: { isScanning: true, tabId: activeTabId }
      });

      if (!activeTabId) {
        progressEl.textContent = "No active tab found";
        setScanningState(false);
        chrome.storage.local.set({
          scanProgress: "No active tab found",
          isScanning: false,
          scanState: { isScanning: false, tabId: null }
        });
        return;
      }

      chrome.tabs.sendMessage(activeTabId, { action: actionType, depth, liteDepthMode }, () => {
        if (chrome.runtime.lastError) {
          chrome.storage.local.set({
            scanProgress: "Refresh your page & try again",
            isScanning: false,
            scanState: { isScanning: false, tabId: activeTabId }
          });
        }
      });
    };

    if (activeTabId !== null) {
      applyScan(activeTabId);
    } else {
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        applyScan(tabs[0]?.id ?? null);
      });
    }
  }

  scanCurrentBtn.addEventListener("click", () => {
    triggerTabScan("SCAN_CURRENT_ONLY", "Scanning current page...");
  });

  scanDepthBtn.addEventListener("click", () => {
    triggerTabScan("RUN_DEPTH_SCAN", "0 stories checked...");
  });
});
