const $ = (s) => document.querySelector(s);
(async () => {
  const s = await trSettings();
  $("#nasUrl").value = s.nasUrl;
  $("#nasUser").value = s.nasUser;
  $("#nasPass").value = s.nasPass;
  $("#nasDest").value = s.nasDest;
})();

async function save() {
  await chrome.storage.local.set({
    nasUrl: $("#nasUrl").value.trim() || "http://192.168.0.2:5000",
    nasUser: $("#nasUser").value.trim(),
    nasPass: $("#nasPass").value,
    nasDest: $("#nasDest").value.trim()
  });
  await chrome.storage.session.remove(["sid"]);
}

$("#save").addEventListener("click", async () => {
  await save();
  $("#status").textContent = "Saved.";
});

$("#test").addEventListener("click", async () => {
  await save();
  $("#status").textContent = "Testing…";
  try {
    const res = await trTest();
    $("#status").textContent = "✅ Connected — Download Station answered via " + res.via + ". " + res.count + " task(s) currently listed.";
  } catch (err) {
    $("#status").textContent = "⚠️ " + err.message;
  }
});
