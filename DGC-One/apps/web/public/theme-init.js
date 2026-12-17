// Apply the saved colour theme before first paint to avoid a flash.
try {
  var t = localStorage.getItem('dgc-theme');
  if (t === 'dark' || (!t && window.matchMedia('(prefers-color-scheme: dark)').matches)) document.documentElement.dataset.theme = 'dark';
} catch (e) {}
