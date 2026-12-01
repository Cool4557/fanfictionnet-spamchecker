async function bTabID() {
  const data = await chrome.storage.session.get(["autobTabID"]);
  return typeof data.autobTabID === "number" ? data.autobTabID : null;
}

async function setbTabID(tabId) {
  if (typeof tabId === "number") {
    await chrome.storage.session.set({ autobTabID: tabId });
  } else {
    await chrome.storage.session.remove("autobTabID");
  }
}

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== "local" || !changes.pendingBlockIds) return;
  const nextPending = Array.isArray(changes.pendingBlockIds.newValue)
    ? changes.pendingBlockIds.newValue
    : [];

  if (nextPending.length > 0) {
    const existingTabs = await chrome.tabs.query({
      url: "https://www.fanfiction.net/account/blocks.php*"
    });
    if (existingTabs.length === 0) {
      const created = await chrome.tabs.create({
        url: "https://www.fanfiction.net/account/blocks.php",
        active: false
      });
      if (created?.id) {
        await setbTabID(created.id);
      }
    }
  }
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const trackedId = await bTabID();
  if (tabId === trackedId) {
    await setbTabID(null);
  }
});

chrome.tabs.onActivated.addListener(async (activeInfo) => {
  const trackedId = await bTabID();
  if (activeInfo.tabId === trackedId) {
    await setbTabID(null);
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "FFN_CLOSE_BLOCK_TAB") {
    const targetTabId = sender?.tab?.id;
    const isSenderActive = sender?.tab?.active === true;

    (async () => {
      const trackedId = await bTabID();
      if (targetTabId && !isSenderActive && trackedId === targetTabId) {
        await setbTabID(null);
        chrome.tabs.remove(targetTabId, () => {
          sendResponse({ closed: !chrome.runtime.lastError });
        });
      } else {
        await setbTabID(null);
        sendResponse({ closed: false });
      }
    })();
    return true;
  }

  if (msg?.type === "FFN_START_SCAN" && typeof msg.tabId === "number") {
    chrome.tabs.sendMessage(msg.tabId, msg, (response) => {
      if (chrome.runtime.lastError) {
        sendResponse({ message: chrome.runtime.lastError.message });
        return;
      }
      sendResponse(response);
    });
    return true;
  }
});
