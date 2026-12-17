export type Theme = 'light' | 'dark';
export function currentTheme(): Theme {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}
export function setTheme(t: Theme) {
  if (t === 'dark') document.documentElement.dataset.theme = 'dark';
  else delete document.documentElement.dataset.theme;
  try { localStorage.setItem('dgc-theme', t); } catch { /* private mode */ }
  window.dispatchEvent(new Event('dgc-theme'));
}
