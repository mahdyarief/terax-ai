// Runs before first paint (a classic, blocking script in <head>): picks the
// boot screen's colours from the theme the app last used, so a dark theme
// doesn't flash white while the bundle loads. A file, not inline: the
// web app's CSP refuses inline scripts.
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
    document.documentElement.style.backgroundColor =
      resolved === "dark" ? "#141414" : "#ffffff";
  } catch (e) {}
})();
