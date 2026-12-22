window["GD_STARTUP_TIMES"] = [["indexHtmlFirstScriptStarted", performance.now()]];

// Suppress benign errors.
// This MUST be registered here (before any webpack bundle runs) so that
// stopImmediatePropagation prevents react-error-overlay's handler.
//
// See also: Utils/SilenceBenignResizeObserverError.js.
(function() {
  var lastLogTime = 0;
  window.addEventListener('error', function(event) {
    if (event.message === 'ResizeObserver loop completed with undelivered notifications.') {
      var now = Date.now();
      if (now - lastLogTime > 1000) {
        lastLogTime = now;
        console.log(
          'Silenced benign "ResizeObserver loop completed with undelivered notifications" error. ' +
          'This is a non-fatal browser warning (W3C spec): undelivered observations are deferred to the next frame.'
        );
      }
      event.stopImmediatePropagation();
    }
  });
})();
