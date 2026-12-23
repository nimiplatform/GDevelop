import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hostedWebViteConfig, packHostedWeb } from '@nimiplatform/app-tools/web/release';
import {
  buildDevInjectedHeadHtml,
  createDevShellAssetMiddleware,
  DEV_PREVIEW_SANDBOX_PATH,
  injectHeadTagsIntoHtml,
  parseAppManifestV2,
  projectShellBootstrapFromManifest,
} from '@nimiplatform/app-tools/vite';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ideRoot = path.join(repoRoot, 'newIDE', 'app');
const ideScriptsDir = path.join(ideRoot, 'scripts');
const mode = process.argv[2] || 'build';
const require = createRequire(import.meta.url);

// Non-essential build entries excluded from Nimi packaged renderer bundles
// so Desktop managed-web stays comfortably under 64 MiB unpacked and 10,000 entries.
const EXCLUDED_BUILD_PREFIXES = [
  'GDevelop-editor-thumbnail.png',
  'screenshot-wide-1.png',
  'screenshot-wide-2.png',
  'screenshot-wide-3.png',
  'CNAME',
  'manifest.json',
  'service-worker.js',
  'precache-manifest',
  'asset-manifest.json',
  'external/__MACOSX',
  'external/zip.js/WebContent/tests',
  'external/jfxr/jfxr-electron-index.html',
  'external/piskel/piskel-electron-index.html',
  'external/yarn/yarn-electron-index.html',
];

const EXCLUDED_GDJS_PREFIXES = [
  'types',
  'Cordova',
  'Electron',
  'FacebookInstantGames',
  'Cocos2d',
];

const KEPT_MONACO_VS_ENTRIES = new Set([
  'loader.js',
  'base',
  'editor',
  'basic-languages',
  'language',
]);

const KEPT_MONACO_BASIC_LANGS = new Set(['javascript', 'typescript']);
const KEPT_MONACO_LANGS = new Set(['typescript', 'json']);

function runNodeScriptSync(scriptPath, args, cwd, env) {
  const result = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd,
    env,
    stdio: 'inherit',
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

// These upstream files match the published Nimi 5.6.291 desktop package.
// Keep the editor bindings and WebAssembly together, away from the developer's
// public/ files and the upstream importer's moving branch fallback.
async function loadPackagedLibGD() {
  const revision = 'b70949e543596da860449ad2b1f9ea46fc383714';
  const checksums = {
    'libGD.js': '433e908b3ee0866927d8137d16c3bcf40088b78dc2ba578587e9b29e7af7fcf6',
    'libGD.wasm': 'c5e21fe236bc82f78cb522907b4b83d5521fabbbb6e21fac745b81f71a6fe798',
  };
  const cache = path.join(repoRoot, '.nimi', 'local', 'libGD', revision);
  mkdirSync(cache, { recursive: true });
  for (const [name, expected] of Object.entries(checksums)) {
    const file = path.join(cache, name);
    const cached = existsSync(file);
    let bytes;
    if (cached) {
      bytes = readFileSync(file);
    } else {
      const response = await fetch(
        `https://s3.amazonaws.com/gdevelop-gdevelop.js/master/commit/${revision}/${name}`,
      );
      if (!response.ok) throw new Error(`Cannot download ${name} (${response.status})`);
      bytes = Buffer.from(await response.arrayBuffer());
    }
    if (createHash('sha256').update(bytes).digest('hex') !== expected) {
      throw new Error(`Unexpected SHA-256 for ${name} at ${revision}`);
    }
    if (!cached) writeFileSync(file, bytes);
  }
  return Object.keys(checksums).map(name => path.join(cache, name));
}

function ensureGDevelopResources(env) {
  const versionMetaPath = path.join(ideRoot, 'src', 'Version', 'VersionMetadata.js');
  if (!existsSync(versionMetaPath)) {
    console.log('[nimi-gdevelop] Generating VersionMetadata.js...');
    runNodeScriptSync(
      path.join(ideScriptsDir, 'make-version-metadata.js'),
      [],
      ideScriptsDir,
      env,
    );
  }

  const darkThemeVarsPath = path.join(
    ideRoot,
    'src',
    'UI',
    'Theme',
    'DefaultDarkTheme',
    'DefaultDarkThemeVariables.css',
  );
  if (!existsSync(darkThemeVarsPath)) {
    console.log('[nimi-gdevelop] Building theme resources...');
    runNodeScriptSync(
      path.join(ideScriptsDir, 'build-theme-resources.js'),
      [],
      ideRoot,
      env,
    );
  }

  const gdjsRuntimeMarker = path.join(
    ideRoot,
    'node_modules',
    'GDJS-for-web-app-only',
    'Runtime',
    'Extensions',
    'Physics2Behavior',
    'JsExtension.js',
  );
  const debuggerSrcPath = path.join(
    repoRoot,
    'GDJS',
    'Runtime',
    'debugger-client',
    'abstract-debugger-client.ts',
  );
  const debuggerBuiltPath = path.join(
    ideRoot,
    'node_modules',
    'GDJS-for-web-app-only',
    'Runtime',
    'debugger-client',
    'abstract-debugger-client.js',
  );
  const gdjsNeedsRebuild =
    !existsSync(gdjsRuntimeMarker) ||
    !existsSync(debuggerBuiltPath) ||
    (existsSync(debuggerSrcPath) &&
      statSync(debuggerSrcPath).mtimeMs > statSync(debuggerBuiltPath).mtimeMs);
  if (gdjsNeedsRebuild) {
    console.log('[nimi-gdevelop] Building GDJS runtime extensions into node_modules/GDJS-for-web-app-only...');
    const gdjsWebOut = path.join(
      ideRoot,
      'node_modules',
      'GDJS-for-web-app-only',
      'Runtime',
    );
    mkdirSync(gdjsWebOut, { recursive: true });
    runNodeScriptSync(
      path.join(repoRoot, 'GDJS', 'scripts', 'build.js'),
      ['--out', gdjsWebOut],
      path.join(repoRoot, 'GDJS'),
      env,
    );
  }

  const monacoLoaderPath = path.join(
    ideRoot,
    'public',
    'external',
    'monaco-editor-min',
    'vs',
    'loader.js',
  );
  if (!existsSync(monacoLoaderPath)) {
    try {
      const monacoPkgPath = require.resolve('monaco-editor/package.json', {
        paths: [ideRoot, repoRoot],
      });
      const monacoVsSrc = path.join(path.dirname(monacoPkgPath), 'min', 'vs');
      const monacoVsDest = path.join(ideRoot, 'public', 'external', 'monaco-editor-min', 'vs');
      if (existsSync(monacoVsSrc)) {
        console.log('[nimi-gdevelop] Copying Monaco Editor assets...');
        copyFilteredDir(monacoVsSrc, monacoVsDest);
      }
    } catch (err) {
      console.warn('[nimi-gdevelop] Skipping Monaco Editor copy:', err.message);
    }
  }

  const zipJsMarker = path.join(ideRoot, 'public', 'external', 'zip.js', 'zip.js');
  if (!existsSync(zipJsMarker)) {
    console.log('[nimi-gdevelop] Extracting external libs...');
    runNodeScriptSync(
      path.join(ideScriptsDir, 'import-zipped-external-libs.js'),
      [],
      ideScriptsDir,
      env,
    );
  }

  // Ensure zero stale Service Worker scripts exist in public/.
  const swPath = path.join(ideRoot, 'public', 'service-worker.js');
  if (existsSync(swPath)) {
    rmSync(swPath, { force: true });
  }
}

function resolveRewiredScript(scriptName) {
  const pkgPath = require.resolve('react-app-rewired/package.json', {
    paths: [ideRoot, repoRoot],
  });
  return path.resolve(path.dirname(pkgPath), 'scripts', `${scriptName}.js`);
}

function shouldIncludeBuildPath(relPosix) {
  if (relPosix.endsWith('.map') || relPosix.endsWith('.LICENSE.txt')) {
    return false;
  }
  for (const prefix of EXCLUDED_BUILD_PREFIXES) {
    if (relPosix === prefix || relPosix.startsWith(`${prefix}/`) || relPosix.startsWith(prefix)) {
      return false;
    }
  }
  // Keep only JS/TS/JSON Monaco grammars + core editor/loader to keep bundle lean.
  const monacoVsPrefix = 'external/monaco-editor-min/vs/';
  if (relPosix.startsWith(monacoVsPrefix)) {
    const rest = relPosix.slice(monacoVsPrefix.length);
    const parts = rest.split('/');
    const top = parts[0];
    if (!KEPT_MONACO_VS_ENTRIES.has(top)) {
      return false;
    }
    if (top === 'basic-languages' && parts.length > 1) {
      return KEPT_MONACO_BASIC_LANGS.has(parts[1]);
    }
    if (top === 'language' && parts.length > 1) {
      return KEPT_MONACO_LANGS.has(parts[1]);
    }
  }
  return true;
}

function shouldIncludeGdjsRuntimePath(relPosix) {
  if (
    relPosix.endsWith('.map') ||
    relPosix.endsWith('.d.ts') ||
    relPosix.endsWith('.LICENSE.txt') ||
    relPosix.endsWith('/JsExtension.js') ||
    relPosix === 'JsExtension.js' ||
    relPosix.endsWith('.spec.js') ||
    relPosix.endsWith('.test.js') ||
    relPosix.endsWith('/README.md') ||
    relPosix === 'README.md'
  ) {
    return false;
  }
  for (const prefix of EXCLUDED_GDJS_PREFIXES) {
    if (relPosix === prefix || relPosix.startsWith(`${prefix}/`)) {
      return false;
    }
  }
  if (/(?:^|\/)(?:tests|example)(?:\/|$)/.test(relPosix)) {
    return false;
  }
  return true;
}

function copyFilteredDir(srcRoot, destRoot, predicate = shouldIncludeBuildPath, releaseDir = '') {
  let fileCount = 0;
  let totalBytes = 0;

  function walk(curSrc, relBase) {
    const entries = readdirSync(curSrc, { withFileTypes: true });
    for (const entry of entries) {
      const relPosix = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (!predicate(relPosix)) {
        continue;
      }
      const srcPath = path.join(curSrc, entry.name);
      if (entry.isDirectory()) {
        walk(srcPath, relPosix);
      } else if (entry.isFile()) {
        // The IDE resolves image libraries and editor HTML relative to the page.
        const atRoot = relPosix.endsWith('.html') || /^(res|JsPlatform|CppPlatform)\//.test(relPosix);
        const destPath = path.join(destRoot, atRoot ? '' : releaseDir, relPosix);
        mkdirSync(path.dirname(destPath), { recursive: true });
        if (releaseDir && relPosix.startsWith('external/') && relPosix.endsWith('.html')) {
          const page = readFileSync(srcPath, 'utf8').replace(
            /\b(src|href)="([^"]+\.(?:js|css))"/g,
            (_, attr, url) => attr + '="' + path.posix.join('/', releaseDir, path.posix.dirname(relPosix), url) + '"',
          );
          writeFileSync(destPath, page);
        } else {
          copyFileSync(srcPath, destPath);
        }
        fileCount += 1;
        totalBytes += statSync(destPath).size;
      }
    }
  }

  walk(srcRoot, '');
  return { fileCount, totalBytes };
}

function mimeTypeForStaticFile(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.html':
      return 'text/html; charset=utf-8';
    case '.js':
    case '.mjs':
      return 'text/javascript; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.json':
      return 'application/json; charset=utf-8';
    case '.wasm':
      return 'application/wasm';
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.svg':
      return 'image/svg+xml';
    default:
      return 'application/octet-stream';
  }
}

function findFreePort(host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, host, () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function waitForUpstream(port, timeoutMs = 180_000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const probe = () => {
      const req = http.get(
        { hostname: '127.0.0.1', port, path: '/', timeout: 2500 },
        (res) => {
          res.resume();
          if (res.statusCode && res.statusCode < 500) {
            resolve();
          } else if (Date.now() < deadline) {
            setTimeout(probe, 400);
          } else {
            reject(
              new Error(`GDevelop dev server on 127.0.0.1:${port} returned ${res.statusCode}`),
            );
          }
        },
      );
      req.on('error', () => {
        if (Date.now() < deadline) {
          setTimeout(probe, 400);
        } else {
          reject(new Error(`Timed out waiting for GDevelop dev server on 127.0.0.1:${port}`));
        }
      });
      req.on('timeout', () => {
        req.destroy();
      });
    };
    probe();
  });
}

async function runDevProxy(isWebCarrier) {
  const baseEnv = {
    ...process.env,
    BROWSER: 'none',
    FAST_REFRESH: 'false',
    ...(isWebCarrier ? { NIMI_APP_CARRIER: 'web' } : {}),
  };
  const libGdJsPath = path.join(ideRoot, 'public', 'libGD.js');
  const libGdWasmPath = path.join(ideRoot, 'public', 'libGD.wasm');
  if (!existsSync(libGdJsPath) || !existsSync(libGdWasmPath)) {
    console.log('[nimi-gdevelop] Importing prebuilt libGD.js + libGD.wasm...');
    runNodeScriptSync(
      path.join(ideScriptsDir, 'import-libGD.js'),
      [],
      ideScriptsDir,
      baseEnv,
    );
  }
  ensureGDevelopResources(baseEnv);

  const manifest = parseAppManifestV2(
    readFileSync(path.join(repoRoot, 'nimi.app.yaml'), 'utf8'),
  );

  let localWebServer = null;
  if (baseEnv.NIMI_WEB_LOCAL_DEV === '1') {
    const { createNimiLocalWebDevServer } = await import('@nimiplatform/app-tools/web/server');
    localWebServer = await createNimiLocalWebDevServer({
      root: repoRoot,
      publicDir: path.join(ideRoot, 'public'),
    });
  }

  const targetPort = localWebServer
    ? localWebServer.port
    : Number(
        baseEnv.NIMI_DEV_PORT ||
          (isWebCarrier
            ? manifest.local_development?.web?.local_port
            : new URL(
                manifest.local_development?.electron?.renderer_origin ||
                  'http://127.0.0.1:4423',
              ).port) ||
          4423,
      );

  const upstreamPort = await findFreePort('127.0.0.1');
  const devCarrier = isWebCarrier || localWebServer ? 'hosted-web' : 'managed-web';
  const bootstrap = projectShellBootstrapFromManifest(
    manifest,
    localWebServer
      ? {
          clientId: localWebServer.config.clientId,
          officialWebBaseUrl: localWebServer.config.officialWebBaseUrl,
          realmEnvironmentId: localWebServer.config.realmEnvironmentId,
          realmBaseUrl: localWebServer.config.realmBaseUrl,
          redirectUri: localWebServer.config.redirectUri,
          credentialMode: localWebServer.config.credentialMode,
          localDev: true,
          carrier: 'hosted-web',
          shellVersion: 'dev',
          previewSandboxUrl: DEV_PREVIEW_SANDBOX_PATH,
        }
      : {
          carrier: devCarrier,
          shellVersion: 'dev',
          ...(isWebCarrier ? { previewSandboxUrl: DEV_PREVIEW_SANDBOX_PATH } : {}),
        },
  );
  const headHtml = buildDevInjectedHeadHtml(bootstrap, { includeShellModule: true });
  const devShellMiddleware = localWebServer
    ? localWebServer.middleware
    : createDevShellAssetMiddleware(repoRoot, undefined, {
        crossOriginIsolation: manifest.cross_origin_isolation === true,
      });

  const startScript = resolveRewiredScript('start');
  const childEnv = {
    ...baseEnv,
    HOST: '127.0.0.1',
    PORT: String(upstreamPort),
    WDS_SOCKET_HOST: '127.0.0.1',
    WDS_SOCKET_PORT: String(targetPort),
    NODE_OPTIONS: baseEnv.NODE_OPTIONS || '--max-old-space-size=4096',
  };

  const child = spawn(process.execPath, [startScript], {
    cwd: ideRoot,
    env: childEnv,
    stdio: 'inherit',
  });

  let server = null;
  let shuttingDown = false;
  const shutdown = (code = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      server?.close();
    } catch {
      // ignore
    }
    try {
      if (!child.killed) {
        child.kill('SIGTERM');
      }
    } catch {
      // ignore
    }
    process.exit(code);
  };

  child.on('exit', (code) => {
    if (!shuttingDown) {
      shutdown(code ?? 1);
    }
  });
  process.on('SIGINT', () => shutdown(0));
  process.on('SIGTERM', () => shutdown(0));

  await waitForUpstream(upstreamPort);

  const gdjsRuntimeRoot = path.join(
    ideRoot,
    'node_modules',
    'GDJS-for-web-app-only',
    'Runtime',
  );

  server = http.createServer((req, res) => {
    devShellMiddleware(req, res, () => {
      const pathname = (req.url || '/').split('?')[0];
      if (pathname.startsWith('/GDJS/Runtime/')) {
        const rel = decodeURIComponent(pathname.slice('/GDJS/Runtime/'.length));
        const candidate = path.resolve(gdjsRuntimeRoot, rel);
        if (
          candidate.startsWith(gdjsRuntimeRoot + path.sep) &&
          existsSync(candidate) &&
          statSync(candidate).isFile()
        ) {
          const buf = readFileSync(candidate);
          res.writeHead(200, {
            'Content-Type': mimeTypeForStaticFile(candidate),
            'Content-Length': String(buf.byteLength),
            'Cache-Control': 'no-store',
          });
          res.end(buf);
          return;
        }
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('GDJS Runtime asset not found.');
        return;
      }
      if (pathname === '/api' || pathname.startsWith('/api/')) {
        res.writeHead(404, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(JSON.stringify({ reasonCode: 'NOT_FOUND', message: 'Not found.' }));
        return;
      }

      const headers = {
        ...req.headers,
        host: `127.0.0.1:${upstreamPort}`,
        'accept-encoding': 'identity',
      };
      const proxyReq = http.request(
        {
          hostname: '127.0.0.1',
          port: upstreamPort,
          method: req.method,
          path: req.url,
          headers,
        },
        (proxyRes) => {
          const contentType = String(proxyRes.headers['content-type'] || '');
          const isHtml = contentType.toLowerCase().includes('text/html');
          if (!isHtml) {
            res.writeHead(proxyRes.statusCode || 200, proxyRes.headers);
            proxyRes.pipe(res);
            return;
          }

          const chunks = [];
          proxyRes.on('data', (chunk) => chunks.push(chunk));
          proxyRes.on('end', () => {
            const rawHtml = Buffer.concat(chunks).toString('utf8');
            const injected = injectHeadTagsIntoHtml(rawHtml, headHtml);
            const outBuf = Buffer.from(injected, 'utf8');
            const outHeaders = { ...proxyRes.headers };
            delete outHeaders['content-length'];
            delete outHeaders['content-encoding'];
            outHeaders['content-length'] = String(outBuf.byteLength);
            res.writeHead(proxyRes.statusCode || 200, outHeaders);
            res.end(outBuf);
          });
        },
      );
      proxyReq.on('error', (err) => {
        if (!res.headersSent) {
          res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
        }
        res.end(`Upstream GDevelop dev server error: ${err.message}`);
      });
      req.pipe(proxyReq);
    });
  });

  server.on('upgrade', (req, socket, head) => {
    const upstreamSocket = net.connect(upstreamPort, '127.0.0.1', () => {
      const headerLines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const key = req.rawHeaders[i];
        const val = key.toLowerCase() === 'host' ? `127.0.0.1:${upstreamPort}` : req.rawHeaders[i + 1];
        headerLines.push(`${key}: ${val}`);
      }
      upstreamSocket.write(`${headerLines.join('\r\n')}\r\n\r\n`);
      if (head.length > 0) {
        upstreamSocket.write(head);
      }
      upstreamSocket.pipe(socket);
      socket.pipe(upstreamSocket);
    });
    upstreamSocket.on('error', () => socket.destroy());
    socket.on('error', () => upstreamSocket.destroy());
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(targetPort, '127.0.0.1', () => resolve());
  });

  console.log(
    `[nimi-gdevelop] Ready (${devCarrier}) on http://127.0.0.1:${targetPort} -> react-app-rewired :${upstreamPort}`,
  );
}

async function runBuild(target) {
  const isWeb = target !== 'desktop';
  const env = {
    ...process.env,
    GENERATE_SOURCEMAP: 'false',
    DISABLE_ESLINT_PLUGIN: 'true',
    PUBLIC_URL: '.',
    NODE_OPTIONS: process.env.NODE_OPTIONS || '--max-old-space-size=4096',
    ...(isWeb ? { NIMI_APP_CARRIER: 'web' } : {}),
    ...(target === 'web-release' ? { NIMI_WEB_RELEASE: '1' } : {}),
  };
  const outDir =
    target === 'desktop'
      ? path.join(repoRoot, 'dist', 'renderer')
      : path.join(repoRoot, 'dist-web');
  const releaseConfig = target === 'web-release'
    ? hostedWebViteConfig(
        parseAppManifestV2(readFileSync(path.join(repoRoot, 'nimi.app.yaml'), 'utf8')),
        env,
        'same-origin-cookie',
        { root: repoRoot, outDir },
      )
    : null;
  const releaseDir = releaseConfig ? path.posix.dirname(releaseConfig.build.assetsDir) : '';
  if (releaseDir) env.PUBLIC_URL = '/' + releaseDir;
  const libGdFiles = await loadPackagedLibGD();
  ensureGDevelopResources(env);

  const buildScript = resolveRewiredScript('build');
  console.log(`[nimi-gdevelop] Building GDevelop IDE (${target})...`);
  runNodeScriptSync(buildScript, [], ideRoot, env);
  for (const source of libGdFiles) {
    copyFileSync(source, path.join(ideRoot, 'build', path.basename(source)));
  }

  console.log('[nimi-gdevelop] Verifying build output...');
  runNodeScriptSync(path.join(ideScriptsDir, 'check-build-output.js'), [], ideRoot, env);

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  const ideCopy = copyFilteredDir(path.join(ideRoot, 'build'), outDir, shouldIncludeBuildPath, releaseDir);
  const gdjsRuntimeSrc = path.join(
    ideRoot,
    'node_modules',
    'GDJS-for-web-app-only',
    'Runtime',
  );
  const runtimeDir = path.join(outDir, releaseDir, 'GDJS', 'Runtime');
  const gdjsCopy = copyFilteredDir(gdjsRuntimeSrc, runtimeDir, file => {
    // Browser HTML5 export reads this notice alongside the preview template.
    if (releaseDir && (file === 'Electron' || file === 'Electron/LICENSE.GDevelop.txt')) return true;
    return shouldIncludeGdjsRuntimePath(file);
  });
  if (releaseDir) {
    // The exporter reads this as template text. Hosted release assets cannot be HTML pages.
    renameSync(path.join(runtimeDir, 'index.html'), path.join(runtimeDir, 'index.html.txt'));
  }
  const fileCount = ideCopy.fileCount + gdjsCopy.fileCount;
  const totalBytes = ideCopy.totalBytes + gdjsCopy.totalBytes;
  // Remove intermediate CRA build dir so only canonical dist/renderer & dist-web remain.
  rmSync(path.join(ideRoot, 'build'), { recursive: true, force: true });
  const sizeMiB = (totalBytes / (1024 * 1024)).toFixed(2);
  console.log(
    `[nimi-gdevelop] Emitted ${outDir}: ${fileCount} files (${gdjsCopy.fileCount} GDJS Runtime), ${sizeMiB} MiB unpacked.`,
  );

  if (releaseConfig) {
    const emitted = [];
    releaseConfig.plugins[0].generateBundle.call({
      emitFile(file) {
        emitted.push(file);
      },
    });
    for (const file of emitted) {
      const dest = path.join(outDir, file.fileName);
      mkdirSync(path.dirname(dest), { recursive: true });
      writeFileSync(dest, file.source);
    }
    if (env.NIMI_WEB_ARCHIVE) {
      await packHostedWeb(outDir, env.NIMI_WEB_ARCHIVE, { root: repoRoot });
    }
  }
}

if (mode === 'dev-renderer') {
  await runDevProxy(false);
} else if (mode === 'dev-web') {
  await runDevProxy(true);
} else if (mode === 'build') {
  await runBuild('desktop');
} else if (mode === 'build-web') {
  await runBuild('web');
} else if (mode === 'build-web-release') {
  await runBuild('web-release');
} else {
  console.error(`Unknown nimi-gdevelop mode: ${mode}`);
  process.exit(1);
}
