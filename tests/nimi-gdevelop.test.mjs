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
  NIMI_SLOTS,
  resolveSpriteImageGeometry,
  streamGameDesignBlueprint,
  subscribeNimiSessionLifecycle,
} from '../newIDE/app/src/Nimi/nimiRuntime.js';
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
});
