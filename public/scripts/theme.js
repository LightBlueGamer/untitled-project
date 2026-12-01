(() => {
  const key = 'ledger-theme';
  const paletteKey = 'ledger-palette';
  const root = document.documentElement;
  const apply = theme => {
    root.dataset.theme = theme === 'light' ? 'light' : 'dark';
    const button = document.querySelector('#themeToggle');
    if (button) {
      button.textContent = root.dataset.theme === 'dark' ? '☀ Light' : '☾ Dark';
      button.setAttribute('aria-label', `Switch to ${root.dataset.theme === 'dark' ? 'light' : 'dark'} theme`);
    }
  };
  const applyPalette = palette => {
    root.dataset.palette = palette === 'legacy' ? 'legacy' : 'blue';
    const icon = document.querySelector('link[rel="icon"]');
    const logo = document.querySelector('.brand-emblem');
    const path = root.dataset.palette === 'legacy' ? '/logo-legacy.svg' : '/logo.svg?v=2';
    if (icon) icon.setAttribute('href', path);
    if (logo) logo.setAttribute('src', path);
    const select = document.querySelector('#themePalette');
    if (select) select.value = root.dataset.palette;
  };
  try {
    apply(localStorage.getItem(key));
  } catch (error) {
    console.warn('Could not read the saved theme preference:', error);
    apply('dark');
  }
  try {
    applyPalette(localStorage.getItem(paletteKey));
  } catch (error) {
    console.warn('Could not read the saved palette preference:', error);
    applyPalette('blue');
  }
  window.ledgerTheme = {
    refresh: () => {
      apply(root.dataset.theme);
      applyPalette(root.dataset.palette);
    },
    setPalette: palette => {
      if (!['blue', 'legacy'].includes(palette)) throw new Error('Invalid theme palette');
      applyPalette(palette);
      document.querySelectorAll('iframe').forEach(frame => {
        frame.contentWindow?.postMessage({ type: 'ledger-palette', palette }, location.origin);
      });
      try {
        localStorage.setItem(paletteKey, palette);
        return true;
      } catch (error) {
        console.warn('Could not save the palette preference:', error);
        return false;
      }
    },
    toggle: () => {
      const theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
      apply(theme);
      document.querySelectorAll('iframe').forEach(frame => {
        frame.contentWindow?.postMessage({ type: 'ledger-theme', theme }, location.origin);
      });
      try {
        localStorage.setItem(key, theme);
      } catch (error) {
        console.warn('Could not save the theme preference:', error);
      }
    }
  };
  document.addEventListener('DOMContentLoaded', () => {
    const select = document.querySelector('#themePalette');
    if (!select) return;
    applyPalette(root.dataset.palette);
    select.addEventListener('change', () => {
      const saved = window.ledgerTheme.setPalette(select.value);
      document.querySelector('#themePaletteStatus').textContent = saved ? '' : 'Could not save theme preference in this browser.';
    });
  });
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) apply(event.newValue);
    if (event.key === paletteKey || event.key === null) applyPalette(event.newValue);
  });
  window.addEventListener('message', event => {
    if (window.parent !== window && event.source === window.parent && event.origin === location.origin) {
      if (event.data?.type === 'ledger-theme' && ['light', 'dark'].includes(event.data.theme)) apply(event.data.theme);
      if (event.data?.type === 'ledger-palette' && ['blue', 'legacy'].includes(event.data.palette)) applyPalette(event.data.palette);
    }
  });
})();
