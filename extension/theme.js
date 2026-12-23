// Runs before first paint so the popup never flashes the wrong theme.
document.documentElement.dataset.theme = localStorage.theme ||
  (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
