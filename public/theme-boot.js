// Boot theme pick (no-flash): runs before paint, must stay an external
// same-origin file — the remote server's CSP forbids inline script.
(function () {
  // iOS zooms in on a focused field below 16 px unless the page has a largest
  // scale; pinching still works there. Android would lose pinch, so not there.
  // An iPad says it is a Mac, but with touch points.
  if (
    /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  ) {
    var viewport = document.querySelector('meta[name="viewport"]');
    if (viewport) viewport.content += ", maximum-scale=1";
  }
  try {
    var t = localStorage.getItem("terax-ui-theme-shadow");
    var resolved =
      t === "light" || t === "dark"
        ? t
        : window.matchMedia("(prefers-color-scheme: dark)").matches
          ? "dark"
          : "light";
    document.documentElement.classList.add(resolved);
    document.documentElement.style.colorScheme = resolved;
    document.documentElement.style.backgroundColor =
      resolved === "dark" ? "#141414" : "#ffffff";
  } catch (e) {}
})();
