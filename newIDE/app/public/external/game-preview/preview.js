// The sandbox accepts render requests only from its direct parent.
window.renderGamePreview = function(sandboxUrl, html) {
  const frame = document.createElement('iframe');
  frame.title = 'Game Preview';
  frame.sandbox = 'allow-scripts';
  frame.src = sandboxUrl;
  frame.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;border:0';
  return new Promise((resolve, reject) => {
    const token = crypto.randomUUID();
    const cleanup = () => {
      clearTimeout(timeout);
      window.removeEventListener('message', onMessage);
    };
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error('The game preview window did not respond.'));
    }, 15000);
    function onMessage(event) {
      if (event.source !== frame.contentWindow || event.origin !== 'null') return;
      if (event.data?.type === 'nimi:sandbox-ready') {
        // Opaque sandbox origins require '*'. Only address this exact frame.
        frame.contentWindow.postMessage({ type: 'nimi:sandbox-render', html, token }, '*');
      } else if (
        event.data?.type === 'nimi:sandbox-rendered' &&
        event.data.token === token
      ) {
        cleanup();
        resolve();
      }
    }
    window.addEventListener('message', onMessage);
    document.body.replaceChildren(frame);
    window.focus();
  });
};

if (window.opener) {
  window.opener.postMessage('gd:preview-ready', window.location.origin);
}
