/** @jest-environment jsdom */

const originalPublicUrl = process.env.PUBLIC_URL;
const originalFetch = global.fetch;

afterEach(() => {
  if (originalPublicUrl === undefined) delete process.env.PUBLIC_URL;
  else process.env.PUBLIC_URL = originalPublicUrl;
  global.fetch = originalFetch;
});

test.each([
  ['', '', 'index.html'],
  ['.', '', 'index.html'],
  ['/_releases/5.6.78', '/_releases/5.6.78', 'index.html.txt'],
])('resolves preview and HTML5 export assets with PUBLIC_URL=%s', async (publicUrl, prefix, template) => {
  process.env.PUBLIC_URL = publicUrl;
  global.fetch = jest.fn(async () => ({ ok: true, text: async () => 'template' }));

  let findGDJS;
  let editorAssetPath;
  jest.isolateModules(() => {
    findGDJS = require('./BrowserS3GDJSFinder').findGDJS;
    editorAssetPath = require('../Utils/EditorAssetPath').editorAssetPath;
  });

  const root = window.location.origin + prefix + '/GDJS';
  const preview = await findGDJS('preview');
  expect(global.fetch).toHaveBeenCalledWith(root + '/Runtime/' + template);
  expect(preview.gdjsRoot).toBe(root);
  expect(preview.filesContent).toEqual([
    { filePath: root + '/Runtime/index.html', text: 'template' },
  ]);
  const exported = await findGDJS('web');
  expect(exported.gdjsRoot).toBe(root);
  expect(global.fetch).toHaveBeenCalledWith(root + '/Runtime/Electron/LICENSE.GDevelop.txt');
  const resolve = file => new URL(editorAssetPath(file), window.location.href).pathname;
  expect(resolve('./libGD.js')).toBe(prefix + '/libGD.js');
  expect(resolve('/libGD.js')).toBe(prefix + '/libGD.js');
  expect(resolve('libGD.wasm')).toBe(prefix + '/libGD.wasm');
  expect(resolve('external/monaco-editor-min/vs/loader.js')).toBe(
    prefix + '/external/monaco-editor-min/vs/loader.js'
  );
});
