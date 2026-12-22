// Local in-memory EventsFunctionCodeWriter for GDevelop in Nimi
// (avoids Service Worker and external S3 upload dependencies).

export const NIMI_EXTENSIONS_CODE_PREFIX = '/nimi-extensions-code/';

const generatedExtensionFiles = new Map();

function normalizeCodeNamespace(codeNamespace) {
  return String(codeNamespace || 'extension')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 120);
}

export function getNimiGeneratedExtensionCode(filePath) {
  if (typeof filePath !== 'string') return null;
  const normalized = filePath.replace(/\\/g, '/');
  if (generatedExtensionFiles.has(normalized)) {
    return generatedExtensionFiles.get(normalized);
  }
  const base = normalized.slice(normalized.lastIndexOf('/') + 1);
  const byPrefix = `${NIMI_EXTENSIONS_CODE_PREFIX}${base}`;
  return generatedExtensionFiles.has(byPrefix)
    ? generatedExtensionFiles.get(byPrefix)
    : null;
}

export function clearNimiGeneratedExtensionCode() {
  generatedExtensionFiles.clear();
}

export const makeNimiBlobEventsFunctionCodeWriter = ({
  onWriteFile,
} = {}) => {
  const getPathFor = codeNamespace =>
    `${NIMI_EXTENSIONS_CODE_PREFIX}${normalizeCodeNamespace(codeNamespace)}.js`;

  const writeCode = (codeNamespace, code) => {
    const includeFile = getPathFor(codeNamespace);
    const content = String(code ?? '');
    generatedExtensionFiles.set(includeFile, content);
    if (typeof onWriteFile === 'function') {
      onWriteFile({ includeFile, content });
    }
    return Promise.resolve();
  };

  return {
    getIncludeFileFor: codeNamespace => getPathFor(codeNamespace),
    writeFunctionCode: (functionCodeNamespace, code) =>
      writeCode(functionCodeNamespace, code),
    writeBehaviorCode: (behaviorCodeNamespace, code) =>
      writeCode(behaviorCodeNamespace, code),
    writeObjectCode: (objectCodeNamespace, code) =>
      writeCode(objectCodeNamespace, code),
  };
};
