(() => {
  const maxReports = 3;
  const origin = window.location.origin;
  const scriptBase = `${origin}/scripts/`;
  const networkFailure = /failed to fetch|networkerror|load failed|network connection was lost|the operation was aborted/i;
  const send = window.fetch.bind(window);
  const reported = new Set();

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

  window.addEventListener('error', event => {
    if (!isOwnScript(event.filename)) return;
    report(event.error, String(event.message).replace(/^Uncaught /, ''), {
      script: scriptName(event.filename), line: event.lineno, column: event.colno,
    });
  });
  window.addEventListener('unhandledrejection', event => {
    const error = event.reason;
    if (typeof error?.stack === 'string') report(error, `${error.name}: ${error.message}`);
  });
})();
