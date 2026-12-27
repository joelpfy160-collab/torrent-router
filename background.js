// Torrent Router service worker: catch .torrent downloads, ask first.
const handled = new Set();       // download ids already intercepted
const allowedIds = new Set();    // download ids confirmed as "keep local"
// "Keep local" passes: {url, filename, exp}. Matched loosely (v1.3 fix):
// Chrome reports a download under its starting URL in onCreated but under
// its post-redirect finalUrl in onDeterminingFilename, so a URL-only pass
// got consumed by the first check and the second check re-intercepted the
// same download forever. A pass now also matches on filename, and once a
// download id matches, that id stays allowed for its whole life.
const allowedPasses = [];
function isAllowed(item) {
  if (allowedIds.has(item.id)) return true;
  const now = Date.now();
  for (let i = allowedPasses.length - 1; i >= 0; i--) {
    if (allowedPasses[i].exp < now) { allowedPasses.splice(i, 1); continue; }
    const p = allowedPasses[i];
    if (p.url === item.url || p.url === item.finalUrl || p.filename === baseName(item)) {
      allowedIds.add(item.id);
      return true;
    }
  }
  return false;
}

function isTorrent(item) {
  const url = (item.finalUrl || item.url || "").split("?")[0];
  const name = (item.filename || "").split(/[\\/]/).pop() || "";
  return /\.torrent$/i.test(url) || /\.torrent$/i.test(name) ||
         item.mime === "application/x-bittorrent";
}

function baseName(item) {
  let name = (item.filename || "").split(/[\\/]/).pop() || "";
  if (!name) {
    try { name = decodeURIComponent((item.finalUrl || item.url).split("?")[0].split("/").pop() || ""); } catch (e) {}
  }
  return name || "download.torrent";
}

async function intercept(item) {
  if (handled.has(item.id)) return;
  handled.add(item.id);
  const entry = {
    url: item.finalUrl || item.url,
    filename: baseName(item),
    when: Date.now()
  };
  await chrome.storage.session.set({ ["pending_" + item.id]: entry });
  try { await chrome.downloads.cancel(item.id); } catch (e) {}
  // If the file was so small it finished before the cancel landed, pull
  // it back off disk - the whole point is nothing lands locally until
  // Joel picks "Keep local" (which re-downloads it on demand).
  try {
    const found = await chrome.downloads.search({ id: item.id });
    if (found && found[0] && found[0].state === "complete") {
      try { await chrome.downloads.removeFile(item.id); } catch (e) {}
    }
  } catch (e) {}
  try { await chrome.downloads.erase({ id: item.id }); } catch (e) {}
  chrome.windows.create({
    url: chrome.runtime.getURL("dialog.html") + "?id=" + item.id,
    type: "popup", width: 460, height: 320, focused: true
  });
}

chrome.downloads.onCreated.addListener((item) => {
  if (isAllowed(item)) return;
  if (isTorrent(item)) {
    // Pause FIRST, before any await anywhere: a .torrent is a few KB and
    // can finish downloading in the time an async storage write takes.
    // v1.4 and earlier cancelled only after that write, so fast downloads
    // slipped straight through to the local disk (Joel's v1.4 report).
    chrome.downloads.pause(item.id).catch(() => {});
    chrome.downloads.cancel(item.id).catch(() => {});
    intercept(item);
  }
});

// Filename/mime sometimes only become clear here.
chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  if (!isAllowed(item) && isTorrent(item)) intercept(item);
  suggest();
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === "keepLocal") {
    allowedPasses.push({ url: msg.url, filename: msg.filename, exp: Date.now() + 60000 });
    chrome.downloads.download({ url: msg.url, filename: msg.filename, saveAs: false });
    sendResponse({ ok: true });
  }
  return true;
});

chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: "send-to-syno",
    title: "Send link to Synology Download Station",
    contexts: ["link"]
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== "send-to-syno" || !info.linkUrl) return;
  const entry = {
    url: info.linkUrl,
    filename: info.linkUrl.startsWith("magnet:") ? "Magnet link" : (decodeURIComponent(info.linkUrl.split("?")[0].split("/").pop() || "link")),
    magnet: info.linkUrl.startsWith("magnet:"),
    when: Date.now()
  };
  const key = "link_" + Date.now();
  await chrome.storage.session.set({ ["pending_" + key]: entry });
  chrome.windows.create({
    url: chrome.runtime.getURL("dialog.html") + "?id=" + key,
    type: "popup", width: 460, height: 320, focused: true
  });
});
