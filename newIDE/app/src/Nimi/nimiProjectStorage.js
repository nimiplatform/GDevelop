// On-demand Nimi PC Runtime managed storage for GDevelop projects & blueprints.
// Respects the 256 KiB single JSON document limit by offloading projects > 200 KiB
// into `scope.client.storage.assets`, handles hyphenated live `BridgeError` `'not-found'`,
// and strictly normalizes JSON payloads via `JSON.parse(JSON.stringify(...))`.

import {
  requireNimiRuntime,
  isNimiConnectionRequiredResult,
} from '@nimiplatform/app-shell';

export const PROJECTS_INDEX_PATH = 'gdevelop/v1/projects.json';
export const PROJECT_BLOBS_PREFIX = 'gdevelop/v1/blobs/';
export const INLINE_PROJECT_MAX_BYTES = 200 * 1024;
const MAX_INDEX_BYTES = 220 * 1024;
const MAX_SAVED_PROJECTS = 30;

export function isNotFoundError(error) {
  if (!error || typeof error !== 'object') return false;
  const status =
    typeof error.status === 'number'
      ? error.status
      : typeof error.statusCode === 'number'
      ? error.statusCode
      : null;
  if (status === 404) return true;
  const combined = `${String(error.name || '')} ${String(error.code || '')} ${String(
    error.reasonCode || ''
  )} ${String(error.message || '')}`.toLowerCase();
  return (
    combined.includes('not-found') ||
    combined.includes('not_found') ||
    combined.includes('not found') ||
    combined.includes('enoent')
  );
}

function normalizeJsonValue(value) {
  return JSON.parse(JSON.stringify(value));
}

function utf8ByteLength(str) {
  return new TextEncoder().encode(str).byteLength;
}

function sanitizeProjectId(raw) {
  const cleaned = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);
  return cleaned || `project-${Date.now()}`;
}

async function readAssetText(assets, relativePath) {
  const result = await assets.read({ relativePath });
  const chunks = [];
  let total = 0;
  for await (const chunk of result.body) {
    chunks.push(chunk);
    total += chunk.byteLength;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

async function readProjectsIndexRaw(storage) {
  try {
    const doc = await storage.readJson(PROJECTS_INDEX_PATH);
    const value =
      doc && typeof doc === 'object' && 'value' in doc ? doc.value : doc;
    if (value && typeof value === 'object' && Array.isArray(value.projects)) {
      return {
        format: 'gdevelop.nimi-projects/v1',
        updatedAt:
          typeof value.updatedAt === 'string'
            ? value.updatedAt
            : new Date().toISOString(),
        projects: value.projects,
      };
    }
  } catch (error) {
    if (!isNotFoundError(error)) {
      throw error;
    }
  }
  return {
    format: 'gdevelop.nimi-projects/v1',
    updatedAt: new Date().toISOString(),
    projects: [],
  };
}

export async function saveProjectToNimiPc(input) {
  const guardFn = input.requireRuntimeFn || requireNimiRuntime;
  const guard = await guardFn({
    feature: 'Save Project to Nimi PC',
    action: 'storage',
  });

  if (!guard || !guard.ok) {
    if (
      isNimiConnectionRequiredResult(guard) ||
      (guard && guard.reasonCode === 'NIMI_CONNECTION_REQUIRED')
    ) {
      return {
        status: 'connection-required',
        reason: String((guard && guard.reason) || 'disconnected'),
      };
    }
    return {
      status: 'failed',
      message: String(
        (guard && guard.reason) || 'Nimi Runtime storage unavailable.'
      ),
    };
  }

  try {
    const storage = guard.scope.client.storage;
    const normalizedProject = normalizeJsonValue(input.projectJson);
    const serialized = JSON.stringify(normalizedProject);
    const sizeBytes = utf8ByteLength(serialized);
    const projectId = sanitizeProjectId(input.id || input.name);
    const now = new Date().toISOString();

    const index = await readProjectsIndexRaw(storage);
    const existingOthers = index.projects.filter(p => p && p.id !== projectId);

    const existingIndexSize = utf8ByteLength(JSON.stringify(existingOthers));
    const mustStoreInAssets =
      sizeBytes > INLINE_PROJECT_MAX_BYTES ||
      existingIndexSize + sizeBytes > MAX_INDEX_BYTES;

    let storageKind = 'inline';
    let assetPath = null;
    let inlineJson = normalizedProject;

    if (mustStoreInAssets) {
      assetPath = `${PROJECT_BLOBS_PREFIX}${projectId}.json`;
      const bytes = new TextEncoder().encode(serialized);
      await storage.assets.write({
        relativePath: assetPath,
        body: bytes,
        mediaType: 'application/json',
        overwrite: true,
      });
      storageKind = 'asset';
      inlineJson = null;
    }

    const sceneCount = Array.isArray(normalizedProject.layouts)
      ? normalizedProject.layouts.length
      : 0;

    const entry = {
      id: projectId,
      name: String(input.name || 'Untitled Game').trim().slice(0, 80),
      genre: String(input.genre || 'GDevelop Project').trim().slice(0, 48),
      summary: String(input.summary || '').trim().slice(0, 240),
      sceneCount,
      sizeBytes,
      storageKind,
      assetPath,
      projectJson: inlineJson,
      updatedAt: now,
    };

    const nextIndex = {
      format: 'gdevelop.nimi-projects/v1',
      updatedAt: now,
      projects: [entry, ...existingOthers].slice(0, MAX_SAVED_PROJECTS),
    };

    await storage.writeJson(PROJECTS_INDEX_PATH, normalizeJsonValue(nextIndex));

    return { status: 'saved', entry };
  } catch (error) {
    return {
      status: 'failed',
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function listProjectsFromNimiPc(input = {}) {
  const guardFn = (input && input.requireRuntimeFn) || requireNimiRuntime;
  const guard = await guardFn({
    feature: 'Load Projects from Nimi PC',
    action: 'storage',
  });

  if (!guard || !guard.ok) {
    if (
      isNimiConnectionRequiredResult(guard) ||
      (guard && guard.reasonCode === 'NIMI_CONNECTION_REQUIRED')
    ) {
      return {
        status: 'connection-required',
        reason: String((guard && guard.reason) || 'disconnected'),
      };
    }
    return {
      status: 'failed',
      message: String(
        (guard && guard.reason) || 'Nimi Runtime storage unavailable.'
      ),
    };
  }

  try {
    const index = await readProjectsIndexRaw(guard.scope.client.storage);
    return { status: 'ok', projects: index.projects };
  } catch (error) {
    return {
      status: 'failed',
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function loadProjectFromNimiPc(input) {
  const guardFn = input.requireRuntimeFn || requireNimiRuntime;
  const guard = await guardFn({
    feature: 'Open Project from Nimi PC',
    action: 'storage',
  });

  if (!guard || !guard.ok) {
    if (
      isNimiConnectionRequiredResult(guard) ||
      (guard && guard.reasonCode === 'NIMI_CONNECTION_REQUIRED')
    ) {
      return {
        status: 'connection-required',
        reason: String((guard && guard.reason) || 'disconnected'),
      };
    }
    return {
      status: 'failed',
      message: String(
        (guard && guard.reason) || 'Nimi Runtime storage unavailable.'
      ),
    };
  }

  try {
    const storage = guard.scope.client.storage;
    const index = await readProjectsIndexRaw(storage);
    const entry = index.projects.find(p => p && p.id === input.id);
    if (!entry) {
      return { status: 'not-found' };
    }
    if (entry.storageKind === 'asset' && entry.assetPath) {
      try {
        const text = await readAssetText(storage.assets, entry.assetPath);
        const projectJson = JSON.parse(text);
        return { status: 'ok', entry, projectJson };
      } catch (err) {
        if (isNotFoundError(err)) return { status: 'not-found' };
        throw err;
      }
    }
    if (!entry.projectJson) {
      return { status: 'not-found' };
    }
    return { status: 'ok', entry, projectJson: entry.projectJson };
  } catch (error) {
    return {
      status: 'failed',
      message: error instanceof Error ? error.message : String(error),
    };
  }
}
