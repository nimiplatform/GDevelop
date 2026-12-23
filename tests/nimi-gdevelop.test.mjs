import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

import {
  buildPortableGDevelopProjectJson,
  parseGameBlueprintFromText,
  populateGdProjectFromBlueprint,
  validateGDevelopProjectJson,
} from '../newIDE/app/src/Nimi/gameBlueprint.js';
import {
  generateGameSfx,
  generateGameSprite,
  getPassiveNimiScope,
  isNimiSlotConfigured,
  NIMI_SLOTS,
  readShellViewKey,
  resolveSpriteImageGeometry,
  streamGameDesignBlueprint,
  subscribeNimiSessionLifecycle,
} from '../newIDE/app/src/Nimi/nimiRuntime.js';
import BrowserBlobFileSystem from '../newIDE/app/src/ExportAndShare/BrowserExporters/NimiBlobPreviewLauncher/BrowserBlobFileSystem.js';
import { buildHostedPreview } from '../newIDE/app/src/ExportAndShare/BrowserExporters/NimiBlobPreviewLauncher/HostedPreview.js';
import {
  clearNimiGeneratedExtensionCode,
  makeNimiBlobEventsFunctionCodeWriter,
} from '../newIDE/app/src/EventsFunctionsExtensionsLoader/CodeWriters/NimiBlobEventsFunctionCodeWriter.js';
import {
  INLINE_PROJECT_MAX_BYTES,
  isNotFoundError,
  listProjectsFromNimiPc,
  loadProjectFromNimiPc,
  PROJECTS_INDEX_PATH,
  saveProjectToNimiPc,
} from '../newIDE/app/src/Nimi/nimiProjectStorage.js';
import {
  isServiceWorkerSupported,
  registerServiceWorker,
} from '../newIDE/app/src/ServiceWorkerSetup.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('GDevelop Nimi passive startup & shell contract', () => {
  it('keeps passive startup silent without forcing runtime connection', () => {
    const scope = getPassiveNimiScope(() => ({ scope: null }));
    expect(scope).toBeNull();
  });

  it('uses @nimiplatform/app-shell isNimiSlotReady to inspect slot readiness passively', () => {
    const mockShell = {
      getSlotState: slotId =>
        slotId === NIMI_SLOTS.designer
          ? { slotId, ready: true, posture: 'cloud-configured' }
          : { slotId, ready: false, posture: 'not-configured' },
    };
    expect(isNimiSlotConfigured(NIMI_SLOTS.designer, () => mockShell)).toBe(true);
    expect(isNimiSlotConfigured(NIMI_SLOTS.sprites, () => mockShell)).toBe(false);
    expect(isNimiSlotConfigured(NIMI_SLOTS.designer, () => null)).toBe(false);
  });

  it('disables Service Worker registration completely', () => {
    expect(isServiceWorkerSupported()).toBe(false);
    expect(() => registerServiceWorker()).not.toThrow();
  });

  it('mounts exactly one static <nimi-shell> sibling in newIDE/app/public/index.html', () => {
    const html = readFileSync(
      path.join(repoRoot, 'newIDE', 'app', 'public', 'index.html'),
      'utf8',
    );
    const matches = html.match(/<nimi-shell\b[^>]*>/g) || [];
    expect(matches).toHaveLength(1);
    expect(matches[0]).toContain('app-id="io.github.nimiplatform.gdevelop"');
    expect(html).toContain('<nimi-shell app-id="io.github.nimiplatform.gdevelop"></nimi-shell>');
    expect(html).toContain('<div id="root"></div>');
  });
});

describe('GDevelop AI Game Designer streaming, cancel, error & optional media slots', () => {
  it('returns connection-required cleanly when requireNimiRuntime reports disconnected', async () => {
    const requireRuntimeFn = vi.fn().mockResolvedValue({
      ok: false,
      reason: 'disconnected',
      reasonCode: 'NIMI_CONNECTION_REQUIRED',
      prompted: true,
    });
    const res = await streamGameDesignBlueprint({
      prompt: 'Make a cozy pixel platformer',
      requireRuntimeFn,
    });
    expect(requireRuntimeFn).toHaveBeenCalledWith({
      feature: 'AI Game Designer',
      action: 'ai',
      slotId: NIMI_SLOTS.designer,
    });
    expect(res).toEqual({
      status: 'connection-required',
      reason: 'disconnected',
    });
  });

  it('streams text deltas and extracts a structured GDevelop blueprint on completion', async () => {
    const deltas = [];
    const jsonBlock = JSON.stringify({
      title: 'Clockwork Spire',
      genre: '2D Platformer',
      summary: 'Climb a floating clockwork tower collecting brass gears.',
      windowWidth: 1280,
      windowHeight: 720,
      scenes: [
        {
          name: 'Tower Level 1',
          backgroundColor: [18, 24, 38],
          objects: [
            { name: 'Clock Hero', type: 'Sprite', x: 180, y: 420 },
            { name: 'Gear Counter', type: 'TextObject::Text', text: 'Gears: 0', x: 40, y: 32 },
          ],
          events: [
            {
              title: 'Collect Gear',
              when: 'Clock_Hero collides with BrassGear',
              then: 'Add 1 to Score and update Gear_Counter',
            },
          ],
        },
      ],
    });
    const fullReply = `# Clockwork Spire\n\n\`\`\`json\n${jsonBlock}\n\`\`\`\n`;

    const mockScope = {
      signal: new AbortController().signal,
      client: {
        ai: {
          text: {
            streamTurn: vi.fn().mockResolvedValue({
              cancel: vi.fn().mockResolvedValue(undefined),
              async *[Symbol.asyncIterator]() {
                yield { type: 'delta', text: fullReply.slice(0, 30) };
                yield { type: 'delta', text: fullReply.slice(30) };
                yield { type: 'completed', finishReason: 'stop', traceId: 't-1' };
              },
            }),
          },
        },
      },
    };

    const res = await streamGameDesignBlueprint({
      prompt: 'Create a 2D clockwork platformer',
      onDelta: delta => deltas.push(delta),
      requireRuntimeFn: async () => ({ ok: true, scope: mockScope }),
    });

    expect(res.status).toBe('completed');
    expect(deltas).toHaveLength(2);
    expect(res.blueprint.title).toBe('Clockwork Spire');
    expect(res.blueprint.scenes[0].name).toBe('Tower_Level_1');
    expect(res.blueprint.scenes[0].objects[0].name).toBe('Clock_Hero');
  });

  it('cancels an in-flight stream when AbortSignal aborts', async () => {
    const controller = new AbortController();
    const cancelSpy = vi.fn().mockResolvedValue(undefined);
    const mockScope = {
      signal: new AbortController().signal,
      client: {
        ai: {
          text: {
            streamTurn: vi.fn().mockResolvedValue({
              cancel: cancelSpy,
              async *[Symbol.asyncIterator]() {
                yield { type: 'delta', text: 'Partial design ' };
                controller.abort();
                yield { type: 'delta', text: 'should not be emitted' };
              },
            }),
          },
        },
      },
    };

    const res = await streamGameDesignBlueprint({
      prompt: 'Space shooter',
      signal: controller.signal,
      requireRuntimeFn: async () => ({ ok: true, scope: mockScope }),
    });

    expect(res.status).toBe('cancelled');
    expect(res.partialText).toBe('Partial design ');
    expect(cancelSpy).toHaveBeenCalled();
  });

  it('surfaces stream failed events cleanly', async () => {
    const mockScope = {
      signal: new AbortController().signal,
      client: {
        ai: {
          text: {
            streamTurn: vi.fn().mockResolvedValue({
              cancel: vi.fn().mockResolvedValue(undefined),
              async *[Symbol.asyncIterator]() {
                yield {
                  type: 'failed',
                  reasonCode: 'PROVIDER_TIMEOUT',
                  actionHint: 'Retry in a moment',
                };
              },
            }),
          },
        },
      },
    };

    const res = await streamGameDesignBlueprint({
      prompt: 'RPG town',
      requireRuntimeFn: async () => ({ ok: true, scope: mockScope }),
    });

    expect(res.status).toBe('failed');
    expect(res.reasonCode).toBe('PROVIDER_TIMEOUT');
    expect(res.message).toContain('Retry in a moment');
  });

  it('runs optional sprite and SFX scenario jobs with artifact read fallback', async () => {
    const pngBytes = new Uint8Array([137, 80, 78, 71]);
    const wavBytes = new Uint8Array([82, 73, 70, 70]);

    const mockScope = {
      signal: new AbortController().signal,
      client: {
        ai: {
          scenarioJobs: {
            submit: vi
              .fn()
              .mockResolvedValueOnce({
                job: {
                  jobId: 'job-img',
                  status: 'completed',
                  artifacts: [
                    {
                      artifactId: 'art-img',
                      mimeType: 'image/png',
                      bytes: pngBytes,
                      width: 512,
                      height: 512,
                    },
                  ],
                },
              })
              .mockResolvedValueOnce({
                job: {
                  jobId: 'job-sfx',
                  status: 'running',
                  artifacts: [],
                },
              }),
            subscribe: vi.fn().mockResolvedValue({
              cancel: vi.fn().mockResolvedValue(undefined),
              async *[Symbol.asyncIterator]() {
                yield {
                  eventType: 'completed',
                  job: {
                    jobId: 'job-sfx',
                    status: 'completed',
                    artifacts: [
                      {
                        artifactId: 'art-sfx',
                        mimeType: 'audio/wav',
                        bytes: new Uint8Array(0),
                        durationMs: 2500,
                      },
                    ],
                  },
                };
              },
            }),
            cancel: vi.fn().mockResolvedValue({}),
          },
          artifacts: {
            read: vi.fn().mockResolvedValue({
              bytes: wavBytes,
              mimeType: 'audio/wav',
              sizeBytes: wavBytes.byteLength,
            }),
          },
        },
      },
    };

    const spriteRes = await generateGameSprite({
      prompt: 'pixel knight',
      requireRuntimeFn: async () => ({ ok: true, scope: mockScope }),
    });
    expect(spriteRes.status).toBe('completed');
    expect(spriteRes.bytes).toEqual(pngBytes);
    expect(mockScope.client.ai.scenarioJobs.submit).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        type: 'image-generate',
        size: '',
        aspectRatio: '',
        quality: '',
        style: '',
      }),
      { selection: { slotId: NIMI_SLOTS.sprites } },
    );

    const sfxRes = await generateGameSfx({
      prompt: 'retro coin chime',
      durationSeconds: 2.5,
      requireRuntimeFn: async () => ({ ok: true, scope: mockScope }),
    });
    expect(sfxRes.status).toBe('completed');
    expect(sfxRes.bytes).toEqual(wavBytes);
    expect(mockScope.client.ai.artifacts.read).toHaveBeenCalledWith('art-sfx');
  });

  it('resolves sprite size and aspectRatio from aiConfig capabilityProfile for local SD, pixel-size cloud, and Gemini scale-tier models', async () => {
    const pngBytes = new Uint8Array([137, 80, 78, 71]);
    const localSdSnapshot = {
      revision: 'sd-1',
      effectiveSelections: [
        {
          capabilityContract: 'image.generate',
          resource: {
            oneofKind: 'local',
            local: {
              capabilityProfile: {
                detail: {
                  oneofKind: 'image',
                  image: {
                    supportedSizes: [],
                    supportedAspectRatios: [],
                  },
                },
              },
            },
          },
        },
      ],
    };
    const geminiSnapshot = {
      revision: 'gem-1',
      effectiveSelections: [
        {
          capabilityContract: 'image.generate',
          resource: {
            oneofKind: 'cloud',
            cloud: {
              target: {
                capabilityProfile: {
                  detail: {
                    oneofKind: 'image',
                    image: {
                      supportedSizes: ['1K', '2K', '4K'],
                      supportedAspectRatios: ['1:1', '16:9', '9:16'],
                    },
                  },
                },
              },
            },
          },
        },
      ],
    };
    const pixelCloudSnapshot = {
      revision: 'px-1',
      effectiveSelections: [
        {
          capabilityContract: 'image.generate',
          capabilityProfile: {
            detail: {
              oneofKind: 'image',
              image: {
                supportedSizes: ['1024x1024', '1536x1024'],
                supportedAspectRatios: [],
              },
            },
          },
        },
      ],
    };

    expect(resolveSpriteImageGeometry(null, '512x512')).toEqual({
      size: '512x512',
      aspectRatio: '',
    });
    expect(resolveSpriteImageGeometry(localSdSnapshot, '512x512')).toEqual({
      size: '512x512',
      aspectRatio: '',
    });
    expect(resolveSpriteImageGeometry(pixelCloudSnapshot, '512x512')).toEqual({
      size: '1024x1024',
      aspectRatio: '',
    });
    expect(resolveSpriteImageGeometry(geminiSnapshot, '512x512')).toEqual({
      size: '',
      aspectRatio: '1:1',
    });

    const submit = vi.fn().mockResolvedValue({
      job: {
        jobId: 'job-sprite',
        status: 'completed',
        artifacts: [
          {
            artifactId: 'art-sprite',
            mimeType: 'image/png',
            bytes: pngBytes,
            width: 512,
            height: 512,
          },
        ],
      },
    });
    const aiConfigGet = vi
      .fn()
      .mockResolvedValueOnce(localSdSnapshot)
      .mockResolvedValueOnce(geminiSnapshot);
    const scope = {
      signal: new AbortController().signal,
      client: {
        aiConfig: { get: aiConfigGet },
        ai: {
          scenarioJobs: { submit, cancel: vi.fn() },
          artifacts: { read: vi.fn() },
        },
      },
    };

    const localRes = await generateGameSprite({
      prompt: 'clockwork knight',
      size: '512x512',
      style: 'pixel-art',
      requireRuntimeFn: async () => ({ ok: true, scope }),
    });
    expect(localRes.status).toBe('completed');
    expect(aiConfigGet).toHaveBeenNthCalledWith(1, { slotId: NIMI_SLOTS.sprites });
    expect(submit).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        type: 'image-generate',
        size: '512x512',
        aspectRatio: '',
        quality: '',
        style: '',
      }),
      { selection: { slotId: NIMI_SLOTS.sprites } },
    );

    const cloudRes = await generateGameSprite({
      prompt: 'clockwork knight',
      size: '512x512',
      style: 'pixel-art',
      requireRuntimeFn: async () => ({ ok: true, scope }),
    });
    expect(cloudRes.status).toBe('completed');
    expect(aiConfigGet).toHaveBeenNthCalledWith(2, { slotId: NIMI_SLOTS.sprites });
    expect(submit).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        type: 'image-generate',
        size: '',
        aspectRatio: '1:1',
        quality: '',
        style: '',
      }),
      { selection: { slotId: NIMI_SLOTS.sprites } },
    );
  });
});

describe('Blueprint parsing & GDevelop starter project builder', () => {
  it('builds and validates a valid portable GDevelop JSON project from freeform text', () => {
    const bp = parseGameBlueprintFromText(
      '# Starlight Courier\nDeliver glowing parcels across asteroid stations.',
      'Space delivery game',
    );
    const projectJson = buildPortableGDevelopProjectJson(bp);
    const validation = validateGDevelopProjectJson(projectJson);

    expect(validation.valid).toBe(true);
    expect(validation.errors).toEqual([]);
    expect(projectJson.properties.name).toBe('Starlight Courier');
    expect(projectJson.layouts.length).toBeGreaterThan(0);
    expect(projectJson.layouts[0].objects.length).toBeGreaterThan(0);
    expect(projectJson.layouts[0].events.length).toBeGreaterThan(0);
  });

  it('populates a libGD project with scenes, objects, instances, and event comments', () => {
    const comments = [];
    const objects = [];
    const instances = [];
    const mockGd = {
      asCommentEvent: ev => ev,
    };
    const mockLayout = {
      setBackgroundColor: vi.fn(),
      getObjects: () => ({
        insertNewObject: (_project, type, name) => {
          objects.push({ type, name });
          return {
            getConfiguration: () => ({
              updateProperty: vi.fn(),
            }),
          };
        },
      }),
      getInitialInstances: () => ({
        insertNewInitialInstance: () => {
          const inst = { name: '', x: 0, y: 0 };
          instances.push(inst);
          return {
            setObjectName: n => {
              inst.name = n;
            },
            setX: x => {
              inst.x = x;
            },
            setY: y => {
              inst.y = y;
            },
          };
        },
      }),
      getEvents: () => ({
        insertNewEvent: () => ({
          setComment: txt => comments.push(txt),
        }),
      }),
    };
    const mockProject = {
      resetProjectUuid: vi.fn(),
      setVersion: vi.fn(),
      setName: vi.fn(),
      setDescription: vi.fn(),
      setGameResolutionSize: vi.fn(),
      setOrientation: vi.fn(),
      addDefaultEventsFunctionsExtensionsFolders: vi.fn(),
      getVariables: () => ({
        insertNew: () => ({ setString: vi.fn(), setValue: vi.fn() }),
      }),
      insertNewLayout: vi.fn().mockReturnValue(mockLayout),
    };

    const bp = parseGameBlueprintFromText('', 'Lighthouse Story');
    populateGdProjectFromBlueprint(mockGd, mockProject, bp);

    expect(mockProject.setName).toHaveBeenCalledWith('Lighthouse Story');
    expect(mockProject.insertNewLayout).toHaveBeenCalledWith('MainScene', 0);
    expect(objects.length).toBeGreaterThanOrEqual(4);
    expect(instances.length).toBe(objects.length);
    expect(comments.length).toBeGreaterThanOrEqual(3);
  });
});

describe('Nimi PC storage contract (not-found, JSON normalization, asset offload, lifecycle)', () => {
  it('detects live Runtime BridgeError hyphenated not-found without status property', () => {
    const liveBridgeError = {
      name: 'BridgeError',
      code: 'not-found',
      message: 'not-found',
    };
    expect(isNotFoundError(liveBridgeError)).toBe(true);
    expect(isNotFoundError({ status: 404 })).toBe(true);
    expect(isNotFoundError(new Error('permission denied'))).toBe(false);
  });

  it('treats live BridgeError not-found as empty project index and normalizes JSON payloads', async () => {
    const jsonStore = new Map();
    const assetStore = new Map();

    const mockStorage = {
      readJson: vi.fn(async relPath => {
        if (!jsonStore.has(relPath)) {
          throw { name: 'BridgeError', code: 'not-found', message: 'not-found' };
        }
        return { value: jsonStore.get(relPath) };
      }),
      writeJson: vi.fn(async (relPath, val) => {
        // Strict check: verify no undefined properties leaked into NimiJsonValue.
        const checkNoUndefined = node => {
          if (node === undefined) throw new Error('Found undefined in NimiJsonValue');
          if (node && typeof node === 'object') {
            for (const v of Object.values(node)) checkNoUndefined(v);
          }
        };
        checkNoUndefined(val);
        jsonStore.set(relPath, val);
        return { value: val };
      }),
      assets: {
        write: vi.fn(async ({ relativePath, body }) => {
          assetStore.set(relativePath, body);
          return { relativePath, sizeBytes: body.byteLength };
        }),
        read: vi.fn(async ({ relativePath }) => {
          const bytes = assetStore.get(relativePath);
          if (!bytes) {
            throw { name: 'BridgeError', code: 'not-found', message: 'not-found' };
          }
          return {
            asset: { relativePath, sizeBytes: bytes.byteLength },
            body: (async function* () {
              yield bytes;
            })(),
          };
        }),
      },
    };

    const requireRuntimeFn = async () => ({
      ok: true,
      scope: { client: { storage: mockStorage } },
    });

    const emptyList = await listProjectsFromNimiPc({ requireRuntimeFn });
    expect(emptyList).toEqual({ status: 'ok', projects: [] });

    const smallProject = {
      properties: { name: 'Small Game', optionalUndef: undefined, createdAt: new Date('2026-01-01T00:00:00Z') },
      layouts: [{ name: 'MainScene', objects: [], events: [] }],
    };

    const saveSmall = await saveProjectToNimiPc({
      id: 'small-game',
      name: 'Small Game',
      projectJson: smallProject,
      requireRuntimeFn,
    });
    expect(saveSmall.status).toBe('saved');
    expect(saveSmall.entry.storageKind).toBe('inline');
    expect(jsonStore.has(PROJECTS_INDEX_PATH)).toBe(true);

    // Now test large project (> 200 KiB) offloading to storage.assets
    const largeProject = {
      properties: { name: 'Huge RPG' },
      layouts: [
        {
          name: 'WorldMap',
          objects: [],
          events: [],
          tilePayload: 'x'.repeat(INLINE_PROJECT_MAX_BYTES + 4096),
        },
      ],
    };
    const saveLarge = await saveProjectToNimiPc({
      id: 'huge-rpg',
      name: 'Huge RPG',
      projectJson: largeProject,
      requireRuntimeFn,
    });
    expect(saveLarge.status).toBe('saved');
    expect(saveLarge.entry.storageKind).toBe('asset');
    expect(saveLarge.entry.assetPath).toBe('gdevelop/v1/blobs/huge-rpg.json');
    expect(mockStorage.assets.write).toHaveBeenCalledTimes(1);

    const loadedLarge = await loadProjectFromNimiPc({
      id: 'huge-rpg',
      requireRuntimeFn,
    });
    expect(loadedLarge.status).toBe('ok');
    expect(loadedLarge.projectJson.properties.name).toBe('Huge RPG');
    expect(loadedLarge.projectJson.layouts[0].tilePayload.length).toBe(
      INLINE_PROJECT_MAX_BYTES + 4096,
    );
  });

  it('preserves user state on transient scope-change(null) and clears private cache only on revocation/sign-out', () => {
    const target = new EventTarget();
    const onAbortInFlight = vi.fn();
    const onClearPrivateCache = vi.fn();

    const unsub = subscribeNimiSessionLifecycle(
      { onAbortInFlight, onClearPrivateCache },
      { getShellFn: () => target, skipWait: true },
    );

    // Transient disconnect with retained=true must NOT wipe private caches.
    target.dispatchEvent(
      new CustomEvent('nimi:scope-change', { detail: { scope: null } }),
    );
    expect(onClearPrivateCache).not.toHaveBeenCalled();

    target.dispatchEvent(
      new CustomEvent('nimi:disconnected', { detail: { retained: true } }),
    );
    expect(onAbortInFlight).toHaveBeenCalledTimes(1);
    expect(onClearPrivateCache).not.toHaveBeenCalled();

    // Manual sign-out (retained=false) clears private caches.
    target.dispatchEvent(
      new CustomEvent('nimi:disconnected', { detail: { retained: false } }),
    );
    expect(onClearPrivateCache).toHaveBeenCalledTimes(1);

    // Genuine revocation clears private caches and aborts in-flight calls.
    target.dispatchEvent(new CustomEvent('nimi:revoked'));
    expect(onClearPrivateCache).toHaveBeenCalledTimes(2);
    expect(onAbortInFlight).toHaveBeenCalledTimes(3);

    unsub();
  });

  it('handles @nimiplatform/App Shell 0.28 scope-change signed-out, transient-disconnect, and cross-account viewKey cleanup', () => {
    const target = new EventTarget();
    const onAbortInFlight = vi.fn();
    const onClearPrivateCache = vi.fn();

    const unsub = subscribeNimiSessionLifecycle(
      { onAbortInFlight, onClearPrivateCache },
      { getShellFn: () => target, skipWait: true },
    );

    // Initial connect (null -> vk-account-a) must NOT clear private state.
    target.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: {
          scope: { viewKey: 'vk-account-a' },
          viewKey: 'vk-account-a',
          retained: false,
          reason: 'connected',
        },
      }),
    );
    expect(onAbortInFlight).not.toHaveBeenCalled();
    expect(onClearPrivateCache).not.toHaveBeenCalled();

    // Transient outage with retained=true aborts in-flight calls but preserves cached state.
    target.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: {
          scope: null,
          viewKey: 'vk-account-a',
          retained: true,
          reason: 'transient-disconnect',
        },
      }),
    );
    expect(onAbortInFlight).toHaveBeenCalledTimes(1);
    expect(onClearPrivateCache).not.toHaveBeenCalled();

    // Reconnect under a DIFFERENT account viewKey clears Account A private state.
    target.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: {
          scope: { viewKey: 'vk-account-b' },
          viewKey: 'vk-account-b',
          retained: false,
          reason: 'connected',
        },
      }),
    );
    expect(onAbortInFlight).toHaveBeenCalledTimes(2);
    expect(onClearPrivateCache).toHaveBeenCalledTimes(1);

    // Explicit sign-out dispatches nimi:scope-change(reason='signed-out', retained=false)
    // without nimi:disconnected; private state MUST still be cleared.
    target.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: {
          scope: null,
          viewKey: null,
          retained: false,
          reason: 'signed-out',
        },
      }),
    );
    expect(onAbortInFlight).toHaveBeenCalledTimes(3);
    expect(onClearPrivateCache).toHaveBeenCalledTimes(2);

    // Session-changed / manual-disconnect scope-change also clears private cache.
    target.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: {
          scope: null,
          viewKey: null,
          retained: false,
          reason: 'session-changed',
        },
      }),
    );
    expect(onClearPrivateCache).toHaveBeenCalledTimes(3);

    unsub();
  });

  it('enforces @nimiplatform/App Shell 0.28 viewKey precedence without leaking stale view or identity keys', () => {
    const scope1 = { viewKey: 'connection-1' };
    const scope2 = { viewKey: 'connection-2' };

    const hostedWebShell = {
      scope: scope1,
      snapshot: {
        webView: null,
        pendingRevocation: false,
        identity: { status: 'signed-in', viewKey: 'identity-1' },
        runtime: { status: 'connected', scope: scope1 },
        view: { viewKey: 'web-1-1', scope: scope1 },
        busy: 'none',
        issue: null,
        revoked: false,
      },
    };

    // Prefers explicitViewKey, then matching snapshot.view.viewKey over scope.viewKey.
    expect(readShellViewKey(hostedWebShell, 'web-explicit', scope1)).toBe('web-explicit');
    expect(readShellViewKey(hostedWebShell)).toBe('web-1-1');
    expect(readShellViewKey(hostedWebShell, undefined, scope1)).toBe('web-1-1');

    // Stale retained view from another account/scope MUST NOT bleed into a new live scope.
    expect(readShellViewKey(hostedWebShell, undefined, scope2)).toBe('connection-2');

    // Desktop uses scope.viewKey and NEVER identity.viewKey.
    const desktopConnectedShell = {
      scope: scope1,
      snapshot: {
        webView: null,
        pendingRevocation: false,
        identity: { status: 'signed-in', viewKey: 'identity-1' },
        runtime: { status: 'connected', scope: scope1 },
        view: { viewKey: scope1.viewKey, scope: scope1 },
        busy: 'none',
        issue: null,
        revoked: false,
      },
    };
    expect(readShellViewKey(desktopConnectedShell)).toBe('connection-1');

    const desktopDisconnectedShell = {
      scope: null,
      snapshot: {
        webView: null,
        pendingRevocation: false,
        identity: { status: 'signed-in', viewKey: 'identity-1' },
        runtime: { status: 'disconnected' },
        view: null,
        busy: 'none',
        issue: null,
        revoked: false,
      },
    };
    expect(readShellViewKey(desktopDisconnectedShell)).toBeNull();
  });

  it('preserves private cache across lazy Hosted Web attach, retained transient-disconnect, and same-view reconnect, and clears on cross-account switch', () => {
    const scope1 = { viewKey: 'connection-1' };
    const target = new EventTarget();
    target.scope = scope1;
    target.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-in', viewKey: 'identity-1' },
      runtime: { status: 'connected', scope: scope1 },
      view: { viewKey: 'web-1-1', scope: scope1 },
      busy: 'none',
      issue: null,
      revoked: false,
    };

    const onAbortInFlight = vi.fn();
    const onClearPrivateCache = vi.fn();

    // (a) Lazy attachment to an already-connected Hosted Web shell (connection-1 + web-1-1).
    const unsub = subscribeNimiSessionLifecycle(
      { onAbortInFlight, onClearPrivateCache },
      { getShellFn: () => target, skipWait: true },
    );

    // Retained transient-disconnect (web-1-1) aborts in-flight calls with ZERO false clears.
    target.scope = null;
    target.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-in', viewKey: 'identity-1' },
      runtime: { status: 'recovering' },
      view: { viewKey: 'web-1-1', scope: null },
      busy: 'none',
      issue: null,
      revoked: false,
    };
    target.dispatchEvent(
      new CustomEvent('nimi:disconnected', { detail: { manual: false, retained: true } }),
    );
    target.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: {
          scope: null,
          viewKey: 'web-1-1',
          retained: true,
          reason: 'transient-disconnect',
        },
      }),
    );
    target.dispatchEvent(
      new CustomEvent('nimi:state-change', { detail: { snapshot: target.snapshot } }),
    );
    expect(onAbortInFlight).toHaveBeenCalledTimes(2);
    expect(onClearPrivateCache).not.toHaveBeenCalled();

    // Same-view reconnect with a new connection scope (connection-2) under web-1-1:
    // ZERO false clearPrivateCache(), even if detail.viewKey is omitted and resolved via snapshot.view.
    const scope2 = { viewKey: 'connection-2' };
    target.scope = scope2;
    target.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-in', viewKey: 'identity-1' },
      runtime: { status: 'connected', scope: scope2 },
      view: { viewKey: 'web-1-1', scope: scope2 },
      busy: 'none',
      issue: null,
      revoked: false,
    };
    target.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: {
          scope: scope2,
          retained: true,
          reason: 'connected',
        },
      }),
    );
    target.dispatchEvent(
      new CustomEvent('nimi:state-change', { detail: { snapshot: target.snapshot } }),
    );
    expect(onClearPrivateCache).not.toHaveBeenCalled();

    // (b) Cross-account switch (web-1-1 -> web-2-1) MUST clear private cache once.
    const scope3 = { viewKey: 'connection-3' };
    target.scope = scope3;
    target.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-in', viewKey: 'identity-2' },
      runtime: { status: 'connected', scope: scope3 },
      view: { viewKey: 'web-2-1', scope: scope3 },
      busy: 'none',
      issue: null,
      revoked: false,
    };
    target.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: {
          scope: scope3,
          viewKey: 'web-2-1',
          retained: false,
          reason: 'connected',
        },
      }),
    );
    target.dispatchEvent(
      new CustomEvent('nimi:state-change', { detail: { snapshot: target.snapshot } }),
    );
    expect(onAbortInFlight).toHaveBeenCalledTimes(3);
    expect(onClearPrivateCache).toHaveBeenCalledTimes(1);

    unsub();
  });

  it('keeps Desktop (scope-backed view) connect and same-tick nimi:state-change consistent without spurious clears', () => {
    const target = new EventTarget();
    target.scope = null;
    target.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'checking' },
      runtime: { status: 'disconnected' },
      view: null,
      busy: 'none',
      issue: null,
      revoked: false,
    };

    const onAbortInFlight = vi.fn();
    const onClearPrivateCache = vi.fn();

    const unsub = subscribeNimiSessionLifecycle(
      { onAbortInFlight, onClearPrivateCache },
      { getShellFn: () => target, skipWait: true },
    );

    // Pre-connect identity state-change (identity-1, view: null) must not seed lastViewKey with identity-1.
    target.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-in', viewKey: 'identity-1' },
      runtime: { status: 'connecting' },
      view: null,
      busy: 'none',
      issue: null,
      revoked: false,
    };
    target.dispatchEvent(
      new CustomEvent('nimi:state-change', { detail: { snapshot: target.snapshot } }),
    );
    expect(onClearPrivateCache).not.toHaveBeenCalled();

    // (c) Desktop connect (connection-1, view: null) + same-tick nimi:state-change (identity-1).
    const scope1 = { viewKey: 'connection-1' };
    target.scope = scope1;
    target.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-in', viewKey: 'identity-1' },
      runtime: { status: 'connected', scope: scope1 },
      view: { viewKey: scope1.viewKey, scope: scope1 },
      busy: 'none',
      issue: null,
      revoked: false,
    };
    target.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: {
          scope: scope1,
          viewKey: 'connection-1',
          retained: false,
          reason: 'connected',
        },
      }),
    );
    target.dispatchEvent(
      new CustomEvent('nimi:state-change', { detail: { snapshot: target.snapshot } }),
    );
    expect(onAbortInFlight).not.toHaveBeenCalled();
    expect(onClearPrivateCache).not.toHaveBeenCalled();

    unsub();
  });

  it('reconciles nimi:state-change-only explicit signed-out after manual-disconnect and revocation while keeping revoked locked', () => {
    // (d1) manual-disconnect -> nimi:state-change-only explicit signed-out
    const manualTarget = new EventTarget();
    const scope1 = { viewKey: 'connection-1' };
    manualTarget.scope = scope1;
    manualTarget.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-in', viewKey: 'identity-1' },
      runtime: { status: 'connected', scope: scope1 },
      view: { viewKey: 'web-1-1', scope: scope1 },
      busy: 'none',
      issue: null,
      revoked: false,
    };

    const manualAbort = vi.fn();
    const manualClear = vi.fn();
    const manualRevocation = vi.fn();

    const unsubManual = subscribeNimiSessionLifecycle(
      {
        onAbortInFlight: manualAbort,
        onClearPrivateCache: manualClear,
        onRevocationChange: manualRevocation,
      },
      { getShellFn: () => manualTarget, skipWait: true },
    );

    // Manual disconnect drops scope & view while identity remains signed-in.
    manualTarget.scope = null;
    manualTarget.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-in', viewKey: 'identity-1' },
      runtime: { status: 'disconnected', reason: 'manual-disconnect' },
      view: null,
      busy: 'none',
      issue: null,
      revoked: false,
    };
    manualTarget.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: {
          scope: null,
          viewKey: null,
          retained: false,
          reason: 'manual-disconnect',
        },
      }),
    );
    manualTarget.dispatchEvent(
      new CustomEvent('nimi:disconnected', { detail: { manual: true, retained: false } }),
    );
    manualTarget.dispatchEvent(
      new CustomEvent('nimi:state-change', { detail: { snapshot: manualTarget.snapshot } }),
    );
    expect(manualClear).toHaveBeenCalledTimes(1);
    expect(manualRevocation).not.toHaveBeenCalled();

    // Explicit sign-out fires ONLY nimi:state-change (scope/viewKey are already null).
    manualTarget.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected', reason: 'signed-out' },
      view: null,
      busy: 'sign-out',
      issue: null,
      revoked: false,
    };
    manualTarget.dispatchEvent(
      new CustomEvent('nimi:state-change', { detail: { snapshot: manualTarget.snapshot } }),
    );
    expect(manualClear).toHaveBeenCalledTimes(2);

    // Subsequent busy='none' state-change tick does not double-clear.
    manualTarget.snapshot = {
      ...manualTarget.snapshot,
      busy: 'none',
    };
    manualTarget.dispatchEvent(
      new CustomEvent('nimi:state-change', { detail: { snapshot: manualTarget.snapshot } }),
    );
    expect(manualClear).toHaveBeenCalledTimes(2);
    unsubManual();

    // (d2) revoked -> revoked: true / revocation reasonCode staying locked -> clean explicit signed-out
    const revokedTarget = new EventTarget();
    revokedTarget.scope = scope1;
    revokedTarget.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-in', viewKey: 'identity-1' },
      runtime: { status: 'connected', scope: scope1 },
      view: { viewKey: 'web-1-1', scope: scope1 },
      busy: 'none',
      issue: null,
      revoked: false,
    };

    const revokedAbort = vi.fn();
    const revokedClear = vi.fn();
    const revocationStates = [];

    const unsubRevoked = subscribeNimiSessionLifecycle(
      {
        onAbortInFlight: revokedAbort,
        onClearPrivateCache: revokedClear,
        onRevocationChange: isRevoked => revocationStates.push(isRevoked),
      },
      { getShellFn: () => revokedTarget, skipWait: true },
    );

    // Revocation event + same-tick scope-change(revoked) + state-change(revocation reasonCode).
    revokedTarget.scope = null;
    revokedTarget.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-in', viewKey: 'identity-1' },
      runtime: { status: 'unavailable' },
      view: null,
      busy: 'none',
      issue: {
        area: 'runtime',
        reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED',
        message: 'App access paused',
      },
      revoked: true,
    };
    revokedTarget.dispatchEvent(
      new CustomEvent('nimi:revoked', {
        detail: { reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED' },
      }),
    );
    revokedTarget.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: { scope: null, viewKey: null, retained: false, reason: 'revoked' },
      }),
    );
    revokedTarget.dispatchEvent(
      new CustomEvent('nimi:state-change', { detail: { snapshot: revokedTarget.snapshot } }),
    );
    expect(revocationStates).toEqual([true]);
    expect(revokedClear).toHaveBeenCalledTimes(1);

    // Same-tick explicit signed-out with revoked: true MUST remain locked (revoked = true).
    revokedTarget.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected', reason: 'signed-out' },
      view: null,
      busy: 'none',
      issue: null,
      revoked: true,
    };
    revokedTarget.dispatchEvent(
      new CustomEvent('nimi:state-change', { detail: { snapshot: revokedTarget.snapshot } }),
    );
    expect(revocationStates).toEqual([true]);
    expect(revokedClear).toHaveBeenCalledTimes(1);

    // Same-tick explicit signed-out with a revocation reasonCode MUST also remain locked.
    revokedTarget.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected', reason: 'signed-out' },
      view: null,
      busy: 'none',
      issue: {
        area: 'identity',
        reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID',
        message: 'Session invalid',
      },
      revoked: true,
    };
    revokedTarget.dispatchEvent(
      new CustomEvent('nimi:state-change', { detail: { snapshot: revokedTarget.snapshot } }),
    );
    expect(revocationStates).toEqual([true]);
    expect(revokedClear).toHaveBeenCalledTimes(1);

    // Non-explicit signed-out (missing runtime.reason='signed-out') MUST NOT clear revocation lock.
    revokedTarget.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected' },
      view: null,
      busy: 'none',
      issue: null,
      revoked: false,
    };
    revokedTarget.dispatchEvent(
      new CustomEvent('nimi:state-change', { detail: { snapshot: revokedTarget.snapshot } }),
    );
    expect(revocationStates).toEqual([true]);
    expect(revokedClear).toHaveBeenCalledTimes(1);

    // Clean nimi:state-change-only explicit signed-out clears revocation lock and private cache cleanly.
    revokedTarget.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected', reason: 'signed-out' },
      view: null,
      busy: 'none',
      issue: null,
      revoked: false,
    };
    revokedTarget.dispatchEvent(
      new CustomEvent('nimi:state-change', { detail: { snapshot: revokedTarget.snapshot } }),
    );
    expect(revocationStates).toEqual([true, false]);
    expect(revokedClear).toHaveBeenCalledTimes(2);

    // Duplicate signed-out tick does not double-clear.
    revokedTarget.dispatchEvent(
      new CustomEvent('nimi:state-change', { detail: { snapshot: revokedTarget.snapshot } }),
    );
    expect(revokedClear).toHaveBeenCalledTimes(2);

    // Unsubscribe removes nimi:state-change cleanly.
    unsubRevoked();
    revokedTarget.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected', reason: 'signed-out' },
      view: null,
      busy: 'none',
      issue: null,
      revoked: true,
    };
    revokedTarget.dispatchEvent(
      new CustomEvent('nimi:state-change', { detail: { snapshot: revokedTarget.snapshot } }),
    );
    expect(revocationStates).toEqual([true, false]);
    expect(revokedClear).toHaveBeenCalledTimes(2);

    // (d3) Same-tick revoked: true directly on nimi:state-change alongside
    // runtime.reason='signed-out' (without prior nimi:revoked) enters revoked lock and
    // unlocks only once revoked clears.
    const sameTickTarget = new EventTarget();
    sameTickTarget.scope = scope1;
    sameTickTarget.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-in', viewKey: 'identity-1' },
      runtime: { status: 'connected', scope: scope1 },
      view: { viewKey: 'web-1-1', scope: scope1 },
      busy: 'none',
      issue: null,
      revoked: false,
    };
    const sameTickRevocation = [];
    const sameTickClear = vi.fn();
    const unsubSameTick = subscribeNimiSessionLifecycle(
      {
        onClearPrivateCache: sameTickClear,
        onRevocationChange: isRevoked => sameTickRevocation.push(isRevoked),
      },
      { getShellFn: () => sameTickTarget, skipWait: true },
    );

    sameTickTarget.scope = null;
    sameTickTarget.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected', reason: 'signed-out' },
      view: null,
      busy: 'none',
      issue: null,
      revoked: true,
    };
    sameTickTarget.dispatchEvent(
      new CustomEvent('nimi:state-change', { detail: { snapshot: sameTickTarget.snapshot } }),
    );
    expect(sameTickRevocation).toEqual([true]);
    expect(sameTickClear).toHaveBeenCalledTimes(1);

    sameTickTarget.snapshot = {
      ...sameTickTarget.snapshot,
      revoked: false,
    };
    sameTickTarget.dispatchEvent(
      new CustomEvent('nimi:state-change', { detail: { snapshot: sameTickTarget.snapshot } }),
    );
    expect(sameTickRevocation).toEqual([true, false]);
    expect(sameTickClear).toHaveBeenCalledTimes(2);
    unsubSameTick();
  });
});

describe('GDevelop preview availability by entry point', () => {
  it.each([
    ['nimi-app://io.github.nimiplatform.gdevelop/index.html', '.', true, false],
    ['https://gdevelop.nimi.xyz/', '/_releases/5.6.292', false, false],
    ['http://127.0.0.1:4423/', '.', false, true],
    ['file:///GDevelop/index.html', '.', false, true],
    ['https://io.github.nimiplatform.gdevelop/', '.', false, true],
    ['nimi-app://io.github.nimiplatform.other/index.html', '.', false, true],
  ])('uses the matching editor and asset path at %s', async (url, base, installed, live) => {
    vi.resetModules();
    vi.stubGlobal('window', { location: new URL(url) });
    vi.stubEnv('PUBLIC_URL', base);
    try {
      const { isInstalledNimiApp, canConnectToGame, editorAssetPath } =
        await import('../newIDE/app/src/Utils/EditorAssetPath.js');
      expect(isInstalledNimiApp).toBe(installed);
      expect(canConnectToGame).toBe(live);
      expect(editorAssetPath('./libGD.js')).toBe(base + '/libGD.js');
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});

describe('Self-contained local GDJS preview runtime (Blob FS & extension code writer)', () => {
  const runtimeRoot = 'https://gdevelop.nimi.xyz/_releases/5.6.290/GDJS/Runtime/';

  it('packages GDJS, extensions and multiple scenes in export order with no editor-side execution', async () => {
    const scripts = [runtimeRoot + 'gd.js', 'extension.js', 'code0.js', 'code1.js', 'data.js'];
    const files = new Map([
      ['index.html', '<link rel="manifest" href="manifest.webmanifest">' +
        scripts.map(src => `<script src="${src}" crossorigin="anonymous"></script>`).join('')],
      ['extension.js', 'gdjs.extension = {};'],
      ['code0.js', 'gdjs.scene0 = "blue";'],
      ['code1.js', 'gdjs.scene1 = "湖畔 </script>";'],
      ['data.js', 'gdjs.projectData = {};'],
    ]);
    const runtime = 'var gdjs = {};';
    const request = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      blob: async () => new Blob([runtime]),
    });
    try {
      const html = await buildHostedPreview(files, runtimeRoot);
      expect(request).toHaveBeenCalledTimes(1);
      expect(request.mock.calls[0][0].href).toBe(scripts[0]);
      expect(request.mock.calls[0][1]).toMatchObject({
        credentials: 'omit', mode: 'same-origin', redirect: 'error',
      });
      expect(html).not.toMatch(/manifest|blob:|https:|湖畔/);
      const data = Array.from(html.matchAll(/src="data:[^,]+,([^"]+)"/g),
        ([, code]) => Buffer.from(code, 'base64').toString('utf8'));
      expect(data).toEqual([runtime, ...scripts.slice(1).map(src => files.get(src))]);
    } finally {
      request.mockRestore();
    }
  });

  it('refuses preview scripts outside the release and HTML above the sandbox limit', async () => {
    const request = vi.spyOn(globalThis, 'fetch');
    try {
      for (const src of ['https://other.example/a.js', runtimeRoot + '../private.js']) {
        const files = new Map([['index.html', `<script src="${src}"></script>`]]);
        await expect(buildHostedPreview(files, runtimeRoot)).rejects.toThrow('outside');
      }
      expect(request).not.toHaveBeenCalled();
      const oversized = new Map([['index.html', 'x'.repeat(16 * 1024 * 1024 + 1)]]);
      await expect(buildHostedPreview(oversized, runtimeRoot)).rejects.toThrow('size limit');
    } finally {
      request.mockRestore();
    }
  });

  it('rewrites generated game scripts and extension code into same-origin blob URLs while keeping bundled GDJS Runtime URLs intact', async () => {
    clearNimiGeneratedExtensionCode();
    const writtenCallback = vi.fn();
    const writer = makeNimiBlobEventsFunctionCodeWriter({
      onWriteFile: writtenCallback,
    });

    const extIncludePath = writer.getIncludeFileFor('gdjs.evtsExt__PlayerDash__Dash');
    await writer.writeFunctionCode(
      'gdjs.evtsExt__PlayerDash__Dash',
      'gdjs.evtsExt__PlayerDash__Dash = { func: function() {} };',
    );
    expect(writtenCallback).toHaveBeenCalledWith(
      expect.objectContaining({ includeFile: extIncludePath }),
    );

    let blobCounter = 0;
    const revokedUrls = [];
    const fakeUrlApi = {
      createObjectURL: vi.fn(() => `blob:http://127.0.0.1:4423/mock-${++blobCounter}`),
      revokeObjectURL: vi.fn(url => revokedUrls.push(url)),
    };

    const fs = new BrowserBlobFileSystem({
      filesContent: [
        {
          filePath: 'http://127.0.0.1:4423/GDJS/Runtime/index.html',
          text: '<!DOCTYPE html><html><head><link rel="manifest" href="manifest.webmanifest"><!-- GDJS_CODE_FILES --></head><body></body></html>',
        },
      ],
      outputDir: '/nimi-preview/preview',
      urlApi: fakeUrlApi,
    });

    expect(
      fs.makeRelative(
        'http://127.0.0.1:4423/GDJS/Runtime/gd.js',
        'http://127.0.0.1:4423/GDJS/Runtime/',
      ),
    ).toBe('http://127.0.0.1:4423/GDJS/Runtime/gd.js');

    const extBaseName = fs.fileNameFrom(extIncludePath);
    fs.copyFile(extIncludePath, `/nimi-preview/preview/${extBaseName}`);
    fs.writeToFile('/nimi-preview/preview/data.js', 'gdjs.projectData = { layouts: [] };');
    fs.writeToFile('/nimi-preview/preview/code0.js', 'gdjs.MainSceneCode = {};');
    fs.writeToFile(
      '/nimi-preview/preview/index.html',
      [
        '<!DOCTYPE html><html><head>',
        '<link rel="manifest" href="manifest.webmanifest">',
        '<script src="http://127.0.0.1:4423/GDJS/Runtime/gd.js" crossorigin="anonymous"></script>',
        `<script src="${extBaseName}" crossorigin="anonymous"></script>`,
        '<script src="code0.js" crossorigin="anonymous"></script>',
        '<script src="data.js" crossorigin="anonymous"></script>',
        '</head><body></body></html>',
      ].join('\n'),
    );

    const bundle = fs.buildPreviewBundle();
    expect(bundle.previewIndexHtmlUrl).toMatch(/^blob:http:\/\/127\.0\.0\.1:4423\/mock-/);
    expect(bundle.rewrittenHtml).not.toContain('manifest.webmanifest');
    expect(bundle.rewrittenHtml).toContain('src="http://127.0.0.1:4423/GDJS/Runtime/gd.js"');
    expect(bundle.rewrittenHtml).not.toContain('src="data.js"');
    expect(bundle.rewrittenHtml).not.toContain('src="code0.js"');
    expect(bundle.rewrittenHtml).not.toContain(`src="${extBaseName}"`);
    expect(bundle.blobUrlsByKey.get('data.js')).toMatch(/^blob:/);
    expect(bundle.blobUrlsByKey.get('code0.js')).toMatch(/^blob:/);
    expect(bundle.blobUrlsByKey.get(extBaseName)).toMatch(/^blob:/);

    const rewrittenOptions = fs.rewriteRuntimeGameOptions(
      {
        scriptFiles: [
          { path: 'http://127.0.0.1:4423/GDJS/Runtime/gd.js', hash: 1 },
          { path: 'code0.js', hash: 2 },
        ],
      },
      bundle.blobUrlsByKey,
    );
    expect(rewrittenOptions.scriptFiles[0].path).toBe(
      'http://127.0.0.1:4423/GDJS/Runtime/gd.js',
    );
    expect(rewrittenOptions.scriptFiles[1].path).toBe(bundle.blobUrlsByKey.get('code0.js'));

    fs.revokeCreatedUrls();
    expect(revokedUrls).toHaveLength(bundle.createdUrls.length);
  });
});
