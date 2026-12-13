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

  global.openLineApp = { isVisible, subscribeVisibility, deviceLabel };
})(window);
