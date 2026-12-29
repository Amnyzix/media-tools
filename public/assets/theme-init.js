(function () {
  try {
    var stored = localStorage.getItem('mls-theme');
    if (stored === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  } catch (e) {
    // Storage unavailable; keep default light theme.
  }
})();
