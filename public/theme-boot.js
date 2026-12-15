// Boot theme pick (no-flash): runs before paint, must stay an external
// same-origin file — the remote server's CSP forbids inline script.
(function () {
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
