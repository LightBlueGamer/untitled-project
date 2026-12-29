(() => {
  const { websiteVersion: loadedVersion, websitePage } = document.currentScript?.dataset ?? {};
  if (!loadedVersion || !/^[a-f0-9]{64}$/.test(loadedVersion)) {
    console.error('Website update detection could not start: missing page version.');
    return;
  }
  const versionUrl = `/api/site-version${websitePage ? `?page=${encodeURIComponent(websitePage)}` : ''}`;
  let checking = false;
  let gameJustEnded = false;
  let reloading = false;
  async function checkForUpdate() {
    if (document.visibilityState !== 'visible' || checking || reloading) return;
    checking = true;
    try {
      const response = await fetch(versionUrl, { cache: 'no-store' });
      if (!response.ok) throw new Error(`Request failed (${response.status})`);
      const result = await response.json();
      if (typeof result.version !== 'string' || !/^[a-f0-9]{64}$/.test(result.version)) {
        throw new Error('Invalid website version.');
      }
      if (result.version !== loadedVersion) {
        if (window.siteReloadGuards?.some(isPlaying => isPlaying())) {
          gameJustEnded = true;
          return;
        }
        if (gameJustEnded) {
          gameJustEnded = false;
          return;
        }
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
