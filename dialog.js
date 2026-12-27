const id = new URLSearchParams(location.search).get("id");
const $ = (s) => document.querySelector(s);
let entry = null;

(async () => {
  const data = await chrome.storage.session.get(["pending_" + id]);
  entry = data["pending_" + id];
  if (!entry) { $("#status").textContent = "This prompt expired — the download was cancelled. Download the file again to retry."; return; }
  $("#file").textContent = entry.filename;
  try { $("#host").textContent = entry.magnet ? "magnet link" : "from " + new URL(entry.url).hostname; } catch (e) {}
  const s = await trSettings();
  if (!s.nasUser || !s.nasPass) $("#setup").style.display = "block";
})();

$("#openOptions").addEventListener("click", (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); });

$("#local").addEventListener("click", async () => {
  if (!entry) return;
  if (entry.magnet) { $("#status").textContent = "Magnets can't be saved as a local file — Send to Synology is the way for this one."; return; }
  await chrome.runtime.sendMessage({ type: "keepLocal", url: entry.url, filename: entry.filename });
  window.close();
});

$("#syno").addEventListener("click", async () => {
  if (!entry) return;
  const btn = $("#syno");
  btn.disabled = true;
  $("#status").textContent = "Sending to Download Station…";
  try {
    if (entry.magnet) {
      await trSendUrl(entry.url);
    } else {
      const r = await fetch(entry.url, { credentials: "include" });
      if (!r.ok) throw new Error("Couldn't fetch the .torrent from the site (HTTP " + r.status + "). Use Keep local, then add it in Download Station by hand.");
      const blob = await r.blob();
      await trSendTorrent(blob, entry.filename);
    }
    $("#status").textContent = "✅ Sent — Download Station has it. Closing…";
    setTimeout(() => window.close(), 1200);
  } catch (err) {
    $("#status").textContent = "⚠️ " + err.message;
    btn.disabled = false;
  }
});
