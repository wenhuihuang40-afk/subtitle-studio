(function () {
  const defaults = { fontSize: 17, theme: "paper", density: "comfortable" };
  const storageKey = "yijie-display-settings";
  const root = document.documentElement;
  const body = document.body;
  const panel = document.querySelector(".settings-panel");

  const themes = ["paper", "ink", "clear"];
  const densities = ["comfortable", "compact"];

  function readSettings() {
    try {
      const saved = { ...defaults, ...JSON.parse(localStorage.getItem(storageKey) || "{}") };
      saved.fontSize = Math.min(22, Math.max(14, Number(saved.fontSize) || defaults.fontSize));
      if (!themes.includes(saved.theme)) saved.theme = defaults.theme;
      if (!densities.includes(saved.density)) saved.density = defaults.density;
      return saved;
    }
    catch (_) { return { ...defaults }; }
  }

  let settings = readSettings();

  function applySettings(save = true) {
    root.style.setProperty("--font-size", `${settings.fontSize}px`);
    root.style.setProperty("--studio-font-size", `${Math.max(12, settings.fontSize - 3)}px`);
    root.dataset.theme = settings.theme;
    root.dataset.density = settings.density;
    const output = document.querySelector("[data-font-output]");
    const range = document.querySelector("[data-font-size]");
    if (output) output.value = `${settings.fontSize}px`;
    if (range) range.value = settings.fontSize;
    document.querySelectorAll("[data-theme-choice]").forEach((button) => button.classList.toggle("active", button.dataset.themeChoice === settings.theme));
    document.querySelectorAll("[data-density-choice]").forEach((button) => button.classList.toggle("active", button.dataset.densityChoice === settings.density));
    if (save) localStorage.setItem(storageKey, JSON.stringify(settings));
  }

  function openSettings() {
    body.classList.add("settings-open");
    if (panel) panel.setAttribute("aria-hidden", "false");
    window.setTimeout(() => document.querySelector("[data-close-settings]")?.focus(), 50);
  }

  function closeSettings() {
    body.classList.remove("settings-open");
    if (panel) panel.setAttribute("aria-hidden", "true");
    document.querySelector("[data-open-settings]")?.focus();
  }

  applySettings(false);
  window.addEventListener("storage", (event) => {
    if (event.key !== storageKey) return;
    settings = readSettings();
    applySettings(false);
  });
  if (new URLSearchParams(location.search).has("openSettings")) openSettings();
  document.querySelectorAll("[data-open-settings]").forEach((button) => button.addEventListener("click", openSettings));
  document.querySelectorAll("[data-close-settings], [data-settings-backdrop]").forEach((button) => button.addEventListener("click", closeSettings));
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && body.classList.contains("settings-open")) closeSettings(); });
  document.querySelector("[data-font-size]")?.addEventListener("input", (event) => { settings.fontSize = Number(event.target.value); applySettings(); });
  document.querySelectorAll("[data-theme-choice]").forEach((button) => button.addEventListener("click", () => { settings.theme = button.dataset.themeChoice; applySettings(); }));
  document.querySelectorAll("[data-density-choice]").forEach((button) => button.addEventListener("click", () => { settings.density = button.dataset.densityChoice; applySettings(); }));
  document.querySelector("[data-reset-settings]")?.addEventListener("click", () => { settings = { ...defaults }; applySettings(); });
})();
