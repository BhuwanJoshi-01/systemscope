// Runs before the first paint, so a light theme never flashes dark while the app loads.
// Keep in step with src/state/theme.ts: same storage key, same values, dark by default.
(() => {
  try {
    const saved = window.localStorage.getItem('systemscope.theme');
    const systemIsLight = window.matchMedia('(prefers-color-scheme: light)').matches;
    const theme =
      saved === 'light' || saved === 'dark'
        ? saved
        : saved === 'system' && systemIsLight
          ? 'light'
          : 'dark';
    document.documentElement.dataset.theme = theme;
  } catch {
    // Storage can be blocked; the app falls back to the dark theme.
  }
})();
