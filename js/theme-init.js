(() => {
  "use strict";
  const THEME_KEY = "lightcube_theme_v1";
  let theme = "light";
  try {
    const saved = window.localStorage.getItem(THEME_KEY);
    if (saved === "dark" || saved === "light") {
      theme = saved;
    } else if (new URLSearchParams(window.location.search).get("mode") === "stage") {
      theme = "dark";
    }
  } catch {
    // Storage unavailable; keep default light theme.
  }
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute("content", theme === "dark" ? "#0b0f17" : "#f4f6f9");
  }
})();
