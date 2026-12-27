# Torrent Router — Synology or Local

Chrome extension (MV3, unpacked) built for Joel, Dec 26, 2026. v1.1 tried SYNO.DownloadStation2.Task.List for the test — also 102 on Joel's NAS. v1.2 (same day) is a ground-up fix of the Synology calls using the reverse-engineered contracts in Prowlarr's live client: the extension now asks the NAS itself (SYNO.API.Info) which DownloadStation APIs/paths/versions exist, lists tasks via SYNO.DownloadStation2.Task method=list v2, uploads torrents with the real DS2 shape (_sid in query, type/file as JSON literals, bytes last as fileData), resolves the destination from Download Station's own default when Options is blank (missing destination = DS2 error 120), and tries four contract variants for magnet/URL tasks.

## What it does
- Watches Chrome downloads. When a download is a .torrent (by URL, filename, or
  `application/x-bittorrent` mime), it cancels/erases it instantly and pops a
  small dialog window: **Send to Synology** or **Keep local**.
- **Keep local** re-starts the same download normally (whitelisted once).
- **Send to Synology** fetches the .torrent with the browser's own cookies,
  logs into Download Station on the NAS (default http://192.168.0.2:5000) and
  creates the task: DownloadStation2 API first, legacy Task API as fallback.
- Right-click any link → "Send link to Synology Download Station" (works for
  magnet links too — magnets go as a URL task).
- Toolbar icon opens Options.

## Setup
1. chrome://extensions → Developer mode → Load unpacked → this folder.
2. Options: NAS address, DSM username/password (any DSM account with
   Download Station permission), optional destination folder
   (blank = Download Station default; "downloads" = /volume1/downloads).
   Credentials are stored ONLY in chrome.storage.local in that browser.
3. "Save & test connection" logs in and lists tasks to prove it works.

## Notes / limits
- Host permission is broad (`*://*/*`) so the extension can fetch .torrent
  files from any tracker/site with Joel's logged-in cookies. Sideloaded and
  personal; not a Web Store build.
- The dialog is a small popup window (Chrome won't let extensions open their
  toolbar popup programmatically).
- Sites that serve torrents via POST or one-time expiring tokens may fail the
  fetch — the dialog says so and Keep local still works.

## v1.3 (Dec 26, 2026)
Keep-local loop fixed. Joel: choosing Keep local re-asked forever. Cause:
the one-time pass was keyed to the download's starting URL, which
chrome.downloads.onCreated consumed — but onDeterminingFilename then saw
the same download under its post-redirect finalUrl and intercepted it
again. Passes now match on start URL, final URL, or filename (60s window),
and a matched download id stays allowed for its whole life.

## v1.4 (Dec 26, 2026)
Send-to-Synology got DS2 error 1903 / legacy 101 on a real torrent. The
DSM code lives in syno.js. Found a curl-verified DS2 upload recipe
(synology-dsget); v1.2 differed from it, all fixed:
1. File field name: recipe uses file='["torrent"]' with the bytes under
   part name "torrent" - v1.2 used "fileData" (from questarr/Prowlarr
   notes, untested on real hardware). Bytes now also carry the
   application/x-bittorrent MIME type.
2. Destination is normalized to share-relative form ("downloads") for
   DS2, which rejects absolute "/volume1/downloads" style paths.
3. Legacy upload rebuilt per Synology's own doc: the file is the ONLY
   form field, all parameters move to the query string.
Also: the extension now checks the fetched bytes really are a torrent
(bencode starts with 'd') and says so in plain English instead of
letting the NAS answer 1903 for a web page.

## v1.5 (Dec 26, 2026)
Joel: downloads went straight to local, no dialog wait. Race: intercept()
awaited a storage write BEFORE cancelling, and a few-KB .torrent can
finish inside that window. Now onCreated pauses + cancels synchronously
as its first act, and if a file still completes first, intercept pulls it
back off disk with downloads.removeFile (Keep local re-downloads on
demand, so nothing is lost).

## v1.6 (Dec 26, 2026)
1903 CRACKED: it means the uploaded file's name doesn't end in .torrent
(dsget author's docs: "Torrent files MUST have .torrent extension or
Download Station will reject them with error 1903"). The name derived
from a download URL is often "download.php" or a bare numeric ID, and
that name was passed straight through. trSendTorrent now guarantees
the uploaded filename ends in .torrent.
