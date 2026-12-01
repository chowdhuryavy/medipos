// Tab name and icon come from the saved branding. Until it is known, the tab says Loading instead of the address.
try {
  var b = JSON.parse(localStorage.getItem("medipos.branding") || "{}");
  var n = b.shopName;
  if (n) document.title = n;
} catch (e) { /* storage unavailable: keep the defaults */ }
