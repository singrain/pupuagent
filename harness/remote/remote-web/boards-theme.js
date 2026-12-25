(() => {
  const allowed = ['light', 'dark', 'system'];
  const root = document.documentElement;
  const media = typeof window !== 'undefined' && window.matchMedia
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : { matches: true };
  let preference = 'system';
  const apply = mode => {
    if (allowed.includes(mode)) preference = mode;
    const resolved = preference === 'system'
      ? (media.matches ? 'dark' : 'light')
      : preference;
    root.dataset.theme = resolved;
    root.style.colorScheme = resolved;
  };
  let initial = 'system';
  try {
    initial = new URLSearchParams(location.search).get('theme') || 'system';
  } catch {}
  apply(initial);
  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('pupu-theme', event => apply(String(event.detail || 'system')));
    if (media.addEventListener) {
      media.addEventListener('change', () => {
        if (preference === 'system') apply('system');
      });
    }
    window.pupuSharedTheme = {
      apply,
      current: () => preference,
      resolved: () => root.dataset.theme,
    };
  }
})();
