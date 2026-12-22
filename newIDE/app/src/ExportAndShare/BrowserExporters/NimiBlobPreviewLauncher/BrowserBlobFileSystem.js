// In-memory Blob-backed virtual file system for self-contained GDevelop previews
// without Service Workers or external GDevelop Cloud S3 uploads.

import { getNimiGeneratedExtensionCode } from '../../../EventsFunctionsExtensionsLoader/CodeWriters/NimiBlobEventsFunctionCodeWriter';

const isURL = filename => {
  if (typeof filename !== 'string') return false;
  return (
    filename.startsWith('http://') ||
    filename.startsWith('https://') ||
    filename.startsWith('ftp://') ||
    filename.startsWith('blob:') ||
    filename.startsWith('data:')
  );
};

function normalizePosix(rawPath) {
  const input = String(rawPath || '').replace(/\\/g, '/');
  const isAbs = input.startsWith('/');
  const parts = input.split('/');
  const stack = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop();
      } else if (!isAbs) {
        stack.push('..');
      }
    } else {
      stack.push(part);
    }
  }
  const joined = stack.join('/');
  if (isAbs) return `/${joined}`;
  return joined || '.';
}

function posixBasename(fullpath) {
  const normalized = String(fullpath || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const idx = normalized.lastIndexOf('/');
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

function posixDirname(fullpath) {
  const normalized = String(fullpath || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const idx = normalized.lastIndexOf('/');
  if (idx < 0) return '.';
  if (idx === 0) return '/';
  return normalized.slice(0, idx);
}

function posixRelative(from, to) {
  const fromParts = normalizePosix(from).replace(/^\/+/, '').split('/').filter(Boolean);
  const toParts = normalizePosix(to).replace(/^\/+/, '').split('/').filter(Boolean);
  let common = 0;
  while (
    common < fromParts.length &&
    common < toParts.length &&
    fromParts[common] === toParts[common]
  ) {
    common += 1;
  }
  const up = new Array(fromParts.length - common).fill('..');
  const down = toParts.slice(common);
  return [...up, ...down].join('/') || '.';
}

function getContentType(filePath) {
  const clean = String(filePath || '').split('?')[0].split('#')[0].toLowerCase();
  if (clean.endsWith('.html')) return 'text/html; charset=utf-8';
  if (clean.endsWith('.js') || clean.endsWith('.mjs')) {
    return 'text/javascript; charset=utf-8';
  }
  if (clean.endsWith('.css')) return 'text/css; charset=utf-8';
  if (clean.endsWith('.json')) return 'application/json; charset=utf-8';
  return 'text/plain; charset=utf-8';
}

export default class BrowserBlobFileSystem {
  constructor({ filesContent = [], outputDir = '/nimi-preview', urlApi } = {}) {
    this.outputDir = normalizePosix(outputDir).replace(/\/+$/, '') || '/nimi-preview';
    this._urlApi = urlApi || (typeof URL !== 'undefined' ? URL : null);
    this._indexedFilesContent = Object.create(null);
    this._writtenFiles = new Map();
    this._allCopiedExternalUrls = new Set();
    this._createdBlobUrls = [];

    filesContent.forEach(descriptor => {
      if (descriptor && descriptor.filePath) {
        this._indexedFilesContent[descriptor.filePath] = descriptor;
      }
    });
  }

  _normalizeWrittenKey(fullPath) {
    const cleaned = String(fullPath || '')
      .replace(/\\/g, '/')
      .split('?')[0]
      .split('#')[0];
    const prefix = `${this.outputDir}/`;
    if (cleaned.startsWith(prefix)) {
      return cleaned.slice(prefix.length);
    }
    const stripped = cleaned.replace(/^\.\//, '').replace(/^\/+/, '');
    const outputDirNoSlash = this.outputDir.replace(/^\/+/, '');
    if (stripped.startsWith(`${outputDirNoSlash}/`)) {
      return stripped.slice(outputDirNoSlash.length + 1);
    }
    return stripped;
  }

  mkDir = () => {};

  dirExists = () => true;

  clearDir = () => {
    this._writtenFiles.clear();
  };

  getTempDir = () => '/virtual-unused-tmp-dir';

  fileNameFrom = fullpath => {
    if (isURL(fullpath)) return fullpath;
    return posixBasename(fullpath);
  };

  dirNameFrom = fullpath => {
    if (isURL(fullpath)) return '';
    return posixDirname(fullpath);
  };

  makeAbsolute = (filename, baseDirectory) => {
    if (isURL(filename)) return filename;
    const base = isURL(baseDirectory)
      ? baseDirectory.replace(/\/+$/, '')
      : this.isAbsolute(baseDirectory)
        ? baseDirectory
        : normalizePosix(`/${baseDirectory}`);
    if (isURL(base)) {
      return `${base}/${String(filename || '').replace(/^\/+/, '')}`;
    }
    return normalizePosix(`${base}/${normalizePosix(filename)}`);
  };

  makeRelative = (filename, baseDirectory) => {
    if (isURL(filename)) return filename;
    return posixRelative(baseDirectory, normalizePosix(filename));
  };

  isAbsolute = fullpath => {
    if (isURL(fullpath)) return true;
    if (!fullpath || fullpath.length === 0) return true;
    return (
      fullpath.charAt(0) === '/' ||
      (fullpath.length > 1 && fullpath.charAt(1) === ':')
    );
  };

  copyFile = (source, dest) => {
    if (isURL(source)) {
      this._allCopiedExternalUrls.add(source);
      return true;
    }
    const extCode = getNimiGeneratedExtensionCode(source);
    if (typeof extCode === 'string') {
      const targetKey = this._normalizeWrittenKey(dest || source);
      this._writtenFiles.set(targetKey, extCode);
      return true;
    }
    return true;
  };

  writeToFile = (fullPath, contents) => {
    const key = this._normalizeWrittenKey(fullPath);
    this._writtenFiles.set(key, String(contents ?? ''));
    return true;
  };

  readFile = file => {
    if (this._indexedFilesContent[file]) {
      return this._indexedFilesContent[file].text;
    }
    const extCode = getNimiGeneratedExtensionCode(file);
    if (typeof extCode === 'string') {
      return extCode;
    }
    const key = this._normalizeWrittenKey(file);
    if (this._writtenFiles.has(key)) {
      return this._writtenFiles.get(key);
    }
    console.error(`[BrowserBlobFileSystem] Unknown file ${file}, returning empty string.`);
    return '';
  };

  readDir = (_path, ext) => {
    const gd = typeof globalThis !== 'undefined' ? globalThis.gd : undefined;
    const upperExt = String(ext || '').toUpperCase();
    const output = gd && gd.VectorString ? new gd.VectorString() : [];
    this._allCopiedExternalUrls.forEach(url => {
      const upperUrl = url.toUpperCase();
      if (upperUrl.indexOf(upperExt) === upperUrl.length - upperExt.length) {
        if (typeof output.push_back === 'function') {
          output.push_back(url);
        } else {
          output.push(url);
        }
      }
    });
    return output;
  };

  fileExists = () => true;

  getWrittenFiles() {
    return new Map(this._writtenFiles);
  }

  /**
   * Turns all written generated JS files (e.g. `data.js`, `code0.js`) into
   * same-origin `blob:` URLs and rewrites `<script src="...">` entries in
   * `index.html` so the exported game runs directly in a preview window or
   * embedded iframe with zero Service Worker and zero cloud upload.
   */
  buildPreviewBundle() {
    if (!this._urlApi || typeof this._urlApi.createObjectURL !== 'function') {
      throw new Error('URL.createObjectURL is not available for local preview.');
    }

    const blobUrlsByKey = new Map();
    const createdUrls = [];

    for (const [key, content] of this._writtenFiles.entries()) {
      if (key === 'index.html') continue;
      const blob = new Blob([content], { type: getContentType(key) });
      const blobUrl = this._urlApi.createObjectURL(blob);
      createdUrls.push(blobUrl);
      blobUrlsByKey.set(key, blobUrl);
      const baseName = posixBasename(key);
      if (baseName && !blobUrlsByKey.has(baseName)) {
        blobUrlsByKey.set(baseName, blobUrl);
      }
    }

    const rawIndexHtml = this._writtenFiles.get('index.html');
    let previewIndexHtmlUrl = null;
    let rewrittenHtml = null;

    if (typeof rawIndexHtml === 'string') {
      // Remove relative manifest link that cannot be fetched from a blob: document.
      const withoutManifest = rawIndexHtml.replace(
        /<link\b[^>]*rel=["']manifest["'][^>]*>\s*/gi,
        ''
      );
      rewrittenHtml = withoutManifest.replace(
        /(<script\b[^>]*\bsrc=["'])([^"']+)(["'][^>]*>)/gi,
        (match, prefix, src, suffix) => {
          if (isURL(src)) return match;
          const normalizedKey = this._normalizeWrittenKey(src);
          const mapped =
            blobUrlsByKey.get(normalizedKey) ||
            blobUrlsByKey.get(posixBasename(normalizedKey));
          return mapped ? `${prefix}${mapped}${suffix}` : match;
        }
      );

      const htmlBlob = new Blob([rewrittenHtml], {
        type: 'text/html; charset=utf-8',
      });
      previewIndexHtmlUrl = this._urlApi.createObjectURL(htmlBlob);
      createdUrls.push(previewIndexHtmlUrl);
    }

    this._createdBlobUrls.push(...createdUrls);

    return {
      previewIndexHtmlUrl,
      rewrittenHtml,
      blobUrlsByKey,
      createdUrls,
    };
  }

  /**
   * Rewrites generated script paths in `runtimeGameOptions.scriptFiles` to their
   * corresponding `blob:` URLs so live hot-reload loads updated event sheets.
   */
  rewriteRuntimeGameOptions(runtimeGameOptions, blobUrlsByKey) {
    if (
      !runtimeGameOptions ||
      !Array.isArray(runtimeGameOptions.scriptFiles) ||
      !blobUrlsByKey
    ) {
      return runtimeGameOptions;
    }
    return {
      ...runtimeGameOptions,
      scriptFiles: runtimeGameOptions.scriptFiles.map(scriptFile => {
        if (!scriptFile || typeof scriptFile.path !== 'string' || isURL(scriptFile.path)) {
          return scriptFile;
        }
        const normalizedKey = this._normalizeWrittenKey(scriptFile.path);
        const mapped =
          blobUrlsByKey.get(normalizedKey) ||
          blobUrlsByKey.get(posixBasename(normalizedKey));
        return mapped ? { ...scriptFile, path: mapped } : scriptFile;
      }),
    };
  }

  revokeCreatedUrls() {
    if (!this._urlApi || typeof this._urlApi.revokeObjectURL !== 'function') {
      this._createdBlobUrls = [];
      return;
    }
    for (const url of this._createdBlobUrls) {
      try {
        this._urlApi.revokeObjectURL(url);
      } catch {
        // ignore
      }
    }
    this._createdBlobUrls = [];
  }
}
