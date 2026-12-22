// @flow
const publicUrl = process.env.PUBLIC_URL || '';
export const hostedAssetRoot = publicUrl.startsWith('/_releases/') ? publicUrl : '';

export function editorAssetPath(file /*: string */) /*: string */ {
  return hostedAssetRoot ? hostedAssetRoot + '/' + file.replace(/^\.?\//, '') : file;
}
