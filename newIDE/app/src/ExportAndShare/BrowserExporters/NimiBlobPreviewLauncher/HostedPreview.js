// The platform frame runs the exported game in an opaque origin without
// network access. Only load scripts from this release's packaged GDJS tree.
async function readRuntimeScript(src, runtimeRoot) {
  const url = new URL(src, runtimeRoot);
  if (
    !url.href.startsWith(runtimeRoot) ||
    !url.pathname.endsWith('.js') ||
    url.search ||
    url.hash
  ) {
    throw new Error('This preview needs a script outside the bundled runtime.');
  }
  const response = await fetch(url, {
    mode: 'same-origin',
    credentials: 'omit',
    redirect: 'error',
  });
  if (!response.ok) {
    throw new Error(`Could not load ${url.pathname} (${response.status})`);
  }
  return response.blob();
}

// Encoding the whole file keeps Unicode and literal </script> in event code
// intact without ever parsing the exported markup in the editor document.
function scriptDataUrl(source) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(
      new Blob([source], { type: 'text/javascript;charset=utf-8' })
    );
  });
}

export async function buildHostedPreview(files, runtimeRoot) {
  const index = files.get('index.html');
  if (!index) throw new Error('Preview export did not produce an index.html file.');
  const scripts = /(<script\b[^>]*\bsrc=["'])([^"']+)(["'][^>]*>)/gi;
  const sources = new Set(Array.from(index.matchAll(scripts), match => match[2]));
  const urls = new Map(
    await Promise.all(
      Array.from(sources, async src => {
        const key = src.replace(/^\.\//, '');
        const source = files.has(key)
          ? files.get(key)
          : await readRuntimeScript(src, runtimeRoot);
        return [src, await scriptDataUrl(source)];
      })
    )
  );
  const html = index
    .replace(/<link\b[^>]*rel=["']manifest["'][^>]*>\s*/gi, '')
    .replace(scripts, (_, prefix, src, suffix) => prefix + urls.get(src) + suffix);
  if (html.length > 16 * 1024 * 1024) {
    throw new Error('This game exceeds the size limit for a web preview.');
  }
  return html;
}

export function showHostedPreview(popup, sandboxUrl, html) {
  if (!sandboxUrl) throw new Error('Game preview is unavailable in this browser.');
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      window.removeEventListener('message', onReady);
      reject(new Error('Could not load the game preview window.'));
    }, 15000);
    function onReady(event) {
      if (
        event.source !== popup ||
        event.origin !== window.location.origin ||
        event.data !== 'gd:preview-ready'
      ) return;
      clearTimeout(timeout);
      window.removeEventListener('message', onReady);
      resolve(popup.renderGamePreview(sandboxUrl, html));
    }
    window.addEventListener('message', onReady);
    popup.location.replace('/external/game-preview/preview.html');
  });
}
