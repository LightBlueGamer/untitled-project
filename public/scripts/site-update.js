(() => {
  const loadedVersion = document.currentScript?.dataset.websiteVersion;
  if (!loadedVersion || !/^[a-f0-9]{64}$/.test(loadedVersion)) {
    console.error('Website update detection could not start: missing page version.');
    return;
  }
  let checking = false;
  let reloading = false;
  async function checkForUpdate() {
    if (document.visibilityState !== 'visible' || checking || reloading) return;
    checking = true;
    try {
      const response = await fetch('/api/site-version', { cache: 'no-store' });
      if (!response.ok) throw new Error(`Request failed (${response.status})`);
      const result = await response.json();
      if (typeof result.version !== 'string' || !/^[a-f0-9]{64}$/.test(result.version)) {
        throw new Error('Invalid website version.');
      }
      if (result.version !== loadedVersion) {
        reloading = true;
        window.location.reload();
      }
    } catch (error) {
      console.error('Could not check for website updates:', error);
    } finally { checking = false; }
  }
  void checkForUpdate();
  window.setInterval(checkForUpdate, 15_000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void checkForUpdate();
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) void checkForUpdate();
  });
})();
