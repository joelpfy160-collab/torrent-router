// Shared Synology Download Station logic (dialog + options pages).
// Settings live ONLY in chrome.storage.local on Joel's own machine.
//
// v1.4 notes (DS2 upload follows a curl-verified recipe, synology-dsget):
// - DS2 create form: api/version/method in the FORM, _sid in QUERY only,
//   type='"file"', file='["torrent"]', create_list bare, destination
//   JSON-quoted and SHARE-RELATIVE ("downloads", never "/volume1/..."),
//   torrent bytes LAST under the field name "torrent", MIME
//   application/x-bittorrent. (v1.2 used field name "fileData" per
//   questarr/Prowlarr notes and got error 1903 on Joel's NAS.)
// - Legacy upload follows Synology's documented multipart rule: the file
//   is the ONLY form field; every parameter goes in the query string.
// - DS2 create can fail with error 120 when no destination is known, so
//   the destination is resolved: Options value, else the NAS's own
//   Download Station default (SYNO.DownloadStation.Info getconfig).
// - API paths/versions come from SYNO.API.Info discovery on the NAS.
async function trSettings() {
  const s = await chrome.storage.local.get(["nasUrl", "nasUser", "nasPass", "nasDest"]);
  return {
    nasUrl: (s.nasUrl || "http://192.168.0.2:5000").replace(/\/+$/, ""),
    nasUser: s.nasUser || "",
    nasPass: s.nasPass || "",
    nasDest: (s.nasDest || "").trim()
  };
}

async function trDiscover() {
  const s = await trSettings();
  const cache = await chrome.storage.local.get(["apiInfo", "apiInfoNas"]);
  if (cache.apiInfo && cache.apiInfoNas === s.nasUrl) return cache.apiInfo;
  const info = {};
  try {
    const r = await fetch(s.nasUrl + "/webapi/query.cgi?api=SYNO.API.Info&version=1&method=query&query=all");
    const j = await r.json();
    if (j.success) {
      for (const [name, d] of Object.entries(j.data)) {
        if (name.startsWith("SYNO.DownloadStation")) info[name] = d;
      }
    }
  } catch (e) { /* fall through to defaults */ }
  if (!info["SYNO.DownloadStation2.Task"]) info["SYNO.DownloadStation2.Task"] = { path: "entry.cgi", minVersion: 1, maxVersion: 2 };
  if (!info["SYNO.DownloadStation.Task"]) info["SYNO.DownloadStation.Task"] = { path: "entry.cgi", minVersion: 1, maxVersion: 3 };
  if (!info["SYNO.DownloadStation.Info"]) info["SYNO.DownloadStation.Info"] = { path: "entry.cgi", minVersion: 1, maxVersion: 1 };
  await chrome.storage.local.set({ apiInfo: info, apiInfoNas: s.nasUrl });
  return info;
}

function trApiUrl(s, info, api) {
  return s.nasUrl + "/webapi/" + ((info[api] && info[api].path) || "entry.cgi");
}

async function trLogin(force) {
  const s = await trSettings();
  if (!s.nasUser || !s.nasPass) throw new Error("No Synology login saved yet — open the extension Options and enter it.");
  if (!force) {
    const cached = await chrome.storage.session.get(["sid"]);
    if (cached.sid) return cached.sid;
  }
  const q = new URLSearchParams({
    api: "SYNO.API.Auth", version: "7", method: "login",
    account: s.nasUser, passwd: s.nasPass,
    session: "DownloadStation", format: "sid"
  });
  const r = await fetch(s.nasUrl + "/webapi/auth.cgi?" + q.toString());
  const j = await r.json();
  if (!j.success) throw new Error("Synology login failed (error " + (j.error && j.error.code) + "). Check the user/password in Options — it needs a DSM account with Download Station permission.");
  await chrome.storage.session.set({ sid: j.data.sid });
  return j.data.sid;
}

async function trDefaultDestination(sid) {
  const cached = await chrome.storage.session.get(["dsDest"]);
  if (cached.dsDest !== undefined) return cached.dsDest;
  let dest = null;
  try {
    const s = await trSettings();
    const info = await trDiscover();
    const api = "SYNO.DownloadStation.Info";
    const q = new URLSearchParams({ api, version: String(Math.min(1, info[api].maxVersion || 1)), method: "getconfig", _sid: sid });
    const r = await fetch(trApiUrl(s, info, api) + "?" + q.toString());
    const j = await r.json();
    if (j.success && j.data && j.data.default_destination) dest = j.data.default_destination;
  } catch (e) { /* leave null */ }
  await chrome.storage.session.set({ dsDest: dest });
  return dest;
}

async function trResolveDestination(sid) {
  const s = await trSettings();
  return s.nasDest || (await trDefaultDestination(sid)) || null;
}

// DS2 wants share-relative destinations ("downloads", "video/movies").
// An absolute "/volume1/downloads" is rejected, so strip the volume prefix.
function trNormalizeDest(d) {
  if (!d) return null;
  const s = String(d).trim().replace(/^\/+/, "").replace(/^volume\d+\//, "");
  return s || null;
}

function trIsSessionError(j) {
  return j && !j.success && j.error && [105, 106, 107, 119].includes(j.error.code);
}

// Send a .torrent file: DS2 contract first, legacy upload as fallback.
// buildForm functions are re-run per attempt so a session retry never
// reuses a mutated FormData (the file must stay the last field).
async function trSendTorrent(blob, filename) {
  // DS2 error 1903 = the uploaded file's NAME doesn't end in .torrent
  // (per the dsget author's docs). The name we derive from a download
  // URL is often "download.php" or a bare ID, so guarantee the extension
  // here no matter what the site called it.
  let fname = (filename || "download.torrent").trim();
  if (!/\.torrent$/i.test(fname)) fname = fname.replace(/\.[a-z0-9]+$/i, "") + ".torrent";
  filename = fname;
  // Fail fast in plain English if what arrived isn't really a torrent
  // (bencoded data always starts with 'd'). A web page here means the
  // site sent a login/interstitial page instead of the file.
  const head = new Uint8Array(await blob.slice(0, 1).arrayBuffer());
  if (blob.size === 0 || head[0] !== 0x64) {
    throw new Error("What came back from the site isn't a torrent file (it looks like a web page). The site may need you logged in there, or the link wasn't a direct .torrent.");
  }
  const tblob = blob.type === "application/x-bittorrent" ? blob : new Blob([blob], { type: "application/x-bittorrent" });
  const s = await trSettings();
  const info = await trDiscover();
  let sid = await trLogin(false);
  for (let round = 0; round < 2; round++) {
    const destRaw = await trResolveDestination(sid);
    const dest = trNormalizeDest(destRaw);
    // --- DS2 (curl-verified recipe) ---
    {
      const form = new FormData();
      form.set("api", "SYNO.DownloadStation2.Task");
      form.set("version", String(info["SYNO.DownloadStation2.Task"].maxVersion || 2));
      form.set("method", "create");
      form.set("type", JSON.stringify("file"));
      form.set("file", JSON.stringify(["torrent"]));
      form.set("create_list", "false");
      if (dest) form.set("destination", JSON.stringify(dest));
      form.append("torrent", tblob, filename);
      const r = await fetch(trApiUrl(s, info, "SYNO.DownloadStation2.Task") + "?_sid=" + encodeURIComponent(sid), { method: "POST", body: form });
      const j = await r.json();
      if (j.success) return j;
      if (trIsSessionError(j) && round === 0) { sid = await trLogin(true); continue; }
      if (j.error && j.error.code === 120 && !dest) {
        throw new Error("Download Station needs a destination folder and none is set - open Options and put one in (e.g. downloads), then try again.");
      }
      var ds2Error = j.error && j.error.code;
    }
    // --- Legacy: file is the only form field, params in the query ---
    {
      const api = "SYNO.DownloadStation.Task";
      const q = new URLSearchParams({ api, version: String(info[api].maxVersion || 1), method: "create", _sid: sid });
      if (destRaw) q.set("destination", destRaw);
      const form = new FormData();
      form.append("file", tblob, filename);
      const r = await fetch(trApiUrl(s, info, api) + "?" + q.toString(), { method: "POST", body: form });
      const j = await r.json();
      if (j.success) return j;
      if (trIsSessionError(j) && round === 0) { sid = await trLogin(true); continue; }
      throw new Error("Download Station refused the torrent (DS2 error " + ds2Error + ", legacy error " + (j.error && j.error.code) + ").");
    }
  }
  throw new Error("Download Station did not accept the torrent.");
}

// Send a magnet / URL task: DS2 variants in order, legacy GET last.
async function trSendUrl(uri) {
  const s = await trSettings();
  const info = await trDiscover();
  let sid = await trLogin(false);
  const dest = await trResolveDestination(sid);
  const ds2Url = trApiUrl(s, info, "SYNO.DownloadStation2.Task");
  const ds2Ver = String(info["SYNO.DownloadStation2.Task"].maxVersion || 2);
  let lastCode = "?";
  const tries = [];
  // 1) DS2 GET, bare strings (Prowlarr contract)
  tries.push(async () => {
    const q = new URLSearchParams({ api: "SYNO.DownloadStation2.Task", version: ds2Ver, method: "create", type: "url", url: uri, create_list: "false", _sid: sid });
    if (dest) q.set("destination", dest);
    const r = await fetch(ds2Url + "?" + q.toString());
    return r.json();
  });
  // 2) DS2 POST url-encoded, _sid in query, JSON-encoded values
  tries.push(async () => {
    const body = new URLSearchParams({ api: "SYNO.DownloadStation2.Task", version: ds2Ver, method: "create", type: JSON.stringify("url"), url: JSON.stringify([uri]), create_list: "false" });
    if (dest) body.set("destination", JSON.stringify(dest));
    const r = await fetch(ds2Url + "?_sid=" + encodeURIComponent(sid), { method: "POST", body });
    return r.json();
  });
  // 3) DS2 POST, uri= bare, _sid in body
  tries.push(async () => {
    const body = new URLSearchParams({ api: "SYNO.DownloadStation2.Task", version: ds2Ver, method: "create", type: "url", uri, _sid: sid });
    if (dest) body.set("destination", dest);
    const r = await fetch(ds2Url, { method: "POST", body });
    return r.json();
  });
  // 4) Legacy GET uri=
  tries.push(async () => {
    const api = "SYNO.DownloadStation.Task";
    const q = new URLSearchParams({ api, version: String(info[api].maxVersion || 1), method: "create", uri, _sid: sid });
    if (dest) q.set("destination", dest);
    const r = await fetch(trApiUrl(s, info, api) + "?" + q.toString());
    return r.json();
  });
  for (const attempt of tries) {
    const j = await attempt();
    if (j.success) return j;
    lastCode = j.error && j.error.code;
    if (trIsSessionError(j)) { sid = await trLogin(true); }
  }
  throw new Error("Download Station refused the link (last error " + lastCode + ").");
}

// Options-page test: login + count tasks via DS2 list, legacy as fallback.
async function trTest() {
  const s = await trSettings();
  const info = await trDiscover();
  const sid = await trLogin(true);
  // DS2: method=list on SYNO.DownloadStation2.Task itself
  {
    const api = "SYNO.DownloadStation2.Task";
    const q = new URLSearchParams({ api, version: String(info[api].maxVersion || 2), method: "list", _sid: sid });
    const r = await fetch(trApiUrl(s, info, api) + "?" + q.toString());
    const j = await r.json();
    if (j.success) return { count: trCount(j), via: "DownloadStation2" };
    var ds2Code = j.error && j.error.code;
  }
  // Legacy list on its own reported path/version
  {
    const api = "SYNO.DownloadStation.Task";
    const q = new URLSearchParams({ api, version: String(info[api].maxVersion || 1), method: "list", additional: "detail", _sid: sid });
    const r = await fetch(trApiUrl(s, info, api) + "?" + q.toString());
    const j = await r.json();
    if (j.success) return { count: trCount(j), via: "legacy DownloadStation" };
    throw new Error("Logged in, but task list failed (DS2 error " + ds2Code + ", legacy error " + (j.error && j.error.code) + ").");
  }
}

function trCount(j) {
  if (!j.data) return 0;
  if (typeof j.data.total === "number") return j.data.total;
  if (Array.isArray(j.data.tasks)) return j.data.tasks.length;
  if (Array.isArray(j.data)) return j.data.length;
  return 0;
}
