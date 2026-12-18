(function (global) {
  function isVisible() {
    return document.visibilityState === 'visible';
  }

  function subscribeVisibility(dotnetRef) {
    const handler = () => {
      Promise.resolve(dotnetRef.invokeMethodAsync('OnVisibilityChange', isVisible())).catch(() => { });
    };
    document.addEventListener('visibilitychange', handler);
  }

  function deviceLabel() {
    const ua = navigator.userAgent || 'browser';
    return ua.length > 120 ? ua.slice(0, 117) + '...' : ua;
  }

  let pageHideUrl = '';
  let pageHideIdentity = '';
  let pageHideBound = false;

  function watchVoicePresence(url, identity) {
    pageHideUrl = url || '';
    pageHideIdentity = identity || '';
    if (pageHideBound) return;
    pageHideBound = true;
    window.addEventListener('pagehide', () => {
      if (!pageHideUrl || !pageHideIdentity) return;
      try {
        fetch(pageHideUrl, {
          method: 'PUT',
          credentials: 'include',
          keepalive: true,
          headers: {
            'Content-Type': 'application/json',
            'X-OpenLine-Client': pageHideIdentity
          },
          body: JSON.stringify({ active: false })
        }).catch(() => { });
      } catch (_) { }
    });
  }

  function scrollToBottom(el) {
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }

  function signOut() {
    const host = location.hostname;
    if (host === 'localhost' || host === '127.0.0.1') {
      location.reload();
      return;
    }
    location.href = '/cdn-cgi/access/logout';
  }

  global.openLineApp = { isVisible, subscribeVisibility, deviceLabel, watchVoicePresence, scrollToBottom, signOut };
})(window);
