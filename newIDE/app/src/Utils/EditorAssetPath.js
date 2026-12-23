// @flow
const publicUrl = process.env.PUBLIC_URL || '';
export const hostedAssetRoot = publicUrl.startsWith('/_releases/') ? publicUrl : '';

// Only the installed Home app uses this origin. Development servers and
// upstream Electron builds also use relative assets, but can launch previews.
export const isInstalledNimiApp =
  typeof window !== 'undefined' &&
  window.location.protocol === 'nimi-app:' &&
  window.location.host === 'io.github.nimiplatform.gdevelop';
export const canConnectToGame = !hostedAssetRoot && !isInstalledNimiApp;

export function editorAssetPath(file /*: string */) /*: string */ {
  return hostedAssetRoot ? hostedAssetRoot + '/' + file.replace(/^\.?\//, '') : file;
}
