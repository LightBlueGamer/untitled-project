(() => {
  const maxReports = 3;
  const origin = window.location.origin;
  const scriptBase = `${origin}/scripts/`;
  const networkFailure = /failed to fetch|networkerror|load failed|network connection was lost|the operation was aborted/i;
  const send = window.fetch.bind(window);
  const reported = new Set();
  const reloadKey = `script-reload:${window.location.pathname}`;
  let loadFailed = false;
  let reloading = false;

  const isOwnScript = url => typeof url === 'string' && url.startsWith(scriptBase);
  const scriptName = url => url.slice(scriptBase.length).split(/[?#]/, 1)[0];
  const cleanStack = stack => stack.replaceAll(origin, '').replace(/(\/[\w./-]*)\?[^\s:)]*/g, '$1');

  function firstOwnFrame(stack) {
    for (const [, url, line, column] of stack.matchAll(/(https?:\/\/[^\s()]+?):(\d+):(\d+)/g)) {
      if (isOwnScript(url)) return { script: scriptName(url), line: Number(line), column: Number(column) };
    }
    return null;
  }

  function report(error, message, location) {
    const stack = typeof error?.stack === 'string' ? error.stack : '';
    if (/-extension:\/\//.test(stack)) return;
    if (error?.name === 'AbortError' || networkFailure.test(message)) return;
    const place = location ?? firstOwnFrame(stack);
    if (!place || !message) return;
    const key = `${place.script}:${place.line}`;
    if (reported.has(key) || reported.size >= maxReports) return;
    reported.add(key);
    send('/api/client-errors', {
      method: 'POST',
      keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        page: window.location.pathname.slice(0, 200),
        message: message.slice(0, 500),
        ...place,
        stack: cleanStack(stack).slice(0, 2000),
      }),
    }).catch(() => undefined);
  }

  function reloadOnce() {
    if (window.navigator.onLine === false || window.document.readyState === 'complete') return false;
    try {
      if (window.sessionStorage.getItem(reloadKey)) return false;
      window.sessionStorage.setItem(reloadKey, '1');
    } catch {
      return false;
    }
    reloading = true;
    window.location.reload();
    return true;
  }

  function showLoadNotice() {
    const { document } = window;
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', showLoadNotice, { once: true });
      return;
    }
    const notice = document.createElement('div');
    notice.id = 'scriptLoadNotice';
    notice.setAttribute('role', 'alert');
    notice.style.cssText = 'position:fixed;z-index:100;left:12px;right:12px;bottom:12px;max-width:520px;margin:auto;'
      + 'display:flex;flex-wrap:wrap;align-items:center;gap:10px;padding:12px;border-radius:10px;'
      + 'border:1px solid var(--line,#463753);background:var(--panel,#1b1725);color:var(--text,#f7f0e2);font:14px Arial,sans-serif';
    const text = document.createElement('span');
    text.style.flex = '1 1 200px';
    text.textContent = "Part of this page didn't load. Refresh to try again.";
    const button = (label, action) => {
      const element = document.createElement('button');
      element.type = 'button';
      element.textContent = label;
      element.addEventListener('click', action);
      return element;
    };
    notice.append(text, button('Refresh', () => window.location.reload()), button('Dismiss', () => notice.remove()));
    document.body.append(notice);
  }

  function handleLoadFailure(url) {
    if (reloading) return;
    const script = scriptName(url);
    report(null, `${script} failed to load`, { script, line: 0, column: 0 });
    if (loadFailed) return;
    loadFailed = true;
    if (!reloadOnce()) showLoadNotice();
  }

  window.addEventListener('error', event => {
    if (event.target?.tagName === 'SCRIPT') {
      if (isOwnScript(event.target.src)) handleLoadFailure(event.target.src);
      return;
    }
    if (loadFailed || !isOwnScript(event.filename)) return;
    report(event.error, String(event.message).replace(/^Uncaught /, ''), {
      script: scriptName(event.filename), line: event.lineno, column: event.colno,
    });
  }, true);
  window.addEventListener('load', () => {
    if (loadFailed) return;
    try {
      window.sessionStorage.removeItem(reloadKey);
    } catch {
      return;
    }
  });
  window.addEventListener('unhandledrejection', event => {
    if (loadFailed) return;
    const error = event.reason;
    if (typeof error?.stack === 'string') report(error, `${error.name}: ${error.message}`);
  });
})();
