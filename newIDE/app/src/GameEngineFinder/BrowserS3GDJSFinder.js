// @flow
import Window from '../Utils/Window';
import { editorAssetPath, hostedAssetRoot } from '../Utils/EditorAssetPath';
import { getIDEVersionWithHash } from '../Version';

type FileSet =
  | 'preview'
  | 'cordova'
  | 'electron'
  | 'web'
  | 'cocos2d-js'
  | 'facebook-instant-games';

const filesToDownload: { [FileSet]: Array<string> } = {
  preview: ['/Runtime/index.html'],
  web: ['/Runtime/index.html', '/Runtime/Electron/LICENSE.GDevelop.txt'],
  'cocos2d-js': [
    '/Runtime/Cocos2d/cocos2d-js-v3.10.js',
    '/Runtime/Cocos2d/index.html',
    '/Runtime/Cocos2d/main.js',
    '/Runtime/Cocos2d/project.json',
  ],
  'facebook-instant-games': [
    '/Runtime/FacebookInstantGames/fbapp-config.json',
    '/Runtime/FacebookInstantGames/index.html',
  ],
  cordova: [
    '/Runtime/Cordova/www/index.html',
    '/Runtime/Cordova/www/LICENSE.GDevelop.txt',
    '/Runtime/Cordova/config.xml',
    '/Runtime/Cordova/package.json',
  ],
  electron: [
    '/Runtime/index.html',
    '/Runtime/Electron/main.js',
    '/Runtime/Electron/package.json',
    '/Runtime/Electron/LICENSE.GDevelop.txt',
  ],
};

export type TextFileDescriptor = {| text: string, filePath: string |};

const getBundledGdjsRoot = (): ?string => {
  if (typeof window === 'undefined' || !window.location) return null;
  try {
    return new URL(editorAssetPath('./GDJS'), window.location.href).href.replace(/\/$/, '');
  } catch (error) {
    return null;
  }
};

const downloadFilesFromRoot = (
  gdjsRoot: string,
  fileSet: FileSet,
  hostedTemplate: boolean = false
): Promise<{|
  gdjsRoot: string,
  filesContent: Array<TextFileDescriptor>,
|}> => {
  return Promise.all(
    filesToDownload[fileSet].map(relativeFilePath => {
      const url = gdjsRoot + relativeFilePath;

      // Keep the virtual index.html filename expected by the GDJS exporter.
      const assetUrl =
        hostedTemplate && relativeFilePath === '/Runtime/index.html'
          ? url + '.txt'
          : url;
      return fetch(assetUrl).then(response => {
        if (!response.ok) {
          console.error(`Error while downloading "${assetUrl}"`, response);
          throw new Error(
            `Error while downloading "${assetUrl}" (status: ${response.status})`
          );
        }
        return response.text().then(text => ({
          filePath: url,
          text,
        }));
      });
    })
  ).then(filesContent => ({
    gdjsRoot,
    filesContent,
  }));
};

export const findGDJS = (
  fileSet: FileSet
): Promise<{|
  gdjsRoot: string,
  filesContent: Array<TextFileDescriptor>,
|}> => {
  // Prefer the GDJS Runtime bundled directly with this app origin (works in
  // Nimi Desktop managed-web, Hosted Web, and local dev without external CDN
  // dependencies or version-hash 404s).
  const bundledGdjsRoot = getBundledGdjsRoot();
  const cdnGdjsRoot = `https://resources.gdevelop-app.com/GDJS-${getIDEVersionWithHash()}`;

  if (bundledGdjsRoot) {
    return downloadFilesFromRoot(bundledGdjsRoot, fileSet, Boolean(hostedAssetRoot)).catch(error => {
      if (fileSet === 'preview') {
        throw error;
      }
      console.warn(
        `[BrowserS3GDJSFinder] Falling back to upstream GDJS CDN for "${fileSet}":`,
        error
      );
      return downloadFilesFromRoot(cdnGdjsRoot, fileSet);
    });
  }

  let gdjsRoot = cdnGdjsRoot;
  if (Window.isDev()) {
    gdjsRoot =
      window.location.hostname === 'localhost'
        ? `http://localhost:5002`
        : `${window.location.origin}/GDJS`;
  }

  return downloadFilesFromRoot(gdjsRoot, fileSet);
};
