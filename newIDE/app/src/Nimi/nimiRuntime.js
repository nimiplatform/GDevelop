// Nimi Runtime bridge for GDevelop AI Game Studio (managed-web & web carriers).
// Imports ONLY public @nimiplatform/app-shell APIs — never /runtime or /mobile.

import {
  getNimiShell,
  waitForNimiShell,
  requireNimiRuntime,
  isNimiConnectionRequiredResult,
} from '@nimiplatform/app-shell';
import { parseGameBlueprintFromText } from './gameBlueprint';

export const NIMI_SLOTS = Object.freeze({
  designer: 'designer',
  sprites: 'sprites',
  sfx: 'sfx',
});

/**
 * Passive startup helper: inspects current shell scope without ever opening Nimi Center
 * or triggering interactive login on page load.
 */
export function getPassiveNimiScope(getShellFn = getNimiShell) {
  try {
    return getShellFn()?.scope ?? null;
  } catch {
    return null;
  }
}

/**
 * Subscribes to shell revocation / explicit disconnect events.
 * IMPORTANT: Transient `nimi:scope-change({ scope: null })` does NOT clear user
 * project/working state; only genuine `nimi:revoked` or manual sign-out
 * (`nimi:disconnected` with `retained === false`) triggers private cache cleanup.
 */
export function subscribeNimiSessionLifecycle(handlers, options = {}) {
  let cancelled = false;
  let cleanup = () => {};
  const getShellFn = options.getShellFn || getNimiShell;

  const attach = shell => {
    if (!shell || cancelled) return;

    const handleRevoked = () => {
      if (handlers.onAbortInFlight) handlers.onAbortInFlight();
      if (handlers.onClearPrivateCache) handlers.onClearPrivateCache();
    };

    const handleDisconnected = event => {
      if (handlers.onAbortInFlight) handlers.onAbortInFlight();
      const retained = event && event.detail ? event.detail.retained : undefined;
      if (retained === false && handlers.onClearPrivateCache) {
        handlers.onClearPrivateCache();
      }
    };

    shell.addEventListener('nimi:revoked', handleRevoked);
    shell.addEventListener('nimi:disconnected', handleDisconnected);

    cleanup = () => {
      shell.removeEventListener('nimi:revoked', handleRevoked);
      shell.removeEventListener('nimi:disconnected', handleDisconnected);
    };
  };

  const existing = getShellFn();
  if (existing) {
    attach(existing);
  } else if (typeof window !== 'undefined' && !options.skipWait) {
    waitForNimiShell({ timeoutMs: 8000 })
      .then(shell => attach(shell))
      .catch(() => undefined);
  }

  return () => {
    cancelled = true;
    cleanup();
  };
}

const DESIGNER_SYSTEM_PROMPT = [
  'You are the GDevelop AI Game Designer & Event Architect.',
  'Design concise, actionable 2D/3D game blueprints tailored to GDevelop 5.',
  'Always structure your response with:',
  '1) Game Design Brief (core loop, controls, progression)',
  '2) Scene & Object Layout (2D/3D objects, HUD text, behaviors)',
  '3) GDevelop Event-Sheet Logic (clear When -> Then rules)',
  '4) Optional Interactive Dialogue Tree (if narrative fits)',
  '5) A compact fenced ```json block matching:',
  '{"title":"...","genre":"...","summary":"...","windowWidth":1280,"windowHeight":720,"orientation":"landscape","scenes":[{"name":"MainScene","backgroundColor":[24,30,46],"objects":[{"name":"TitleText","type":"TextObject::Text","text":"...","x":120,"y":72},{"name":"Player","type":"Sprite","x":240,"y":360}],"events":[{"title":"...","when":"...","then":"..."}]}],"dialogueNodes":[{"id":"intro","speaker":"Guide","text":"...","choices":["..."]}]}',
].join('\n');

export async function streamGameDesignBlueprint(input) {
  const trimmedPrompt = String(input.prompt || '').trim();
  if (!trimmedPrompt) {
    return { status: 'failed', message: 'Enter a game concept prompt first.' };
  }

  const guardFn = input.requireRuntimeFn || requireNimiRuntime;
  const guard = await guardFn({
    feature: 'AI Game Designer',
    action: 'ai',
    slotId: NIMI_SLOTS.designer,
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
      message: String((guard && guard.reason) || 'Nimi Runtime unavailable.'),
    };
  }

  const scope = guard.scope;
  if (!scope || (scope.signal && scope.signal.aborted)) {
    return { status: 'cancelled', partialText: '' };
  }

  const userContent = input.currentProjectSummary
    ? `Current open GDevelop project context:\n${input.currentProjectSummary}\n\nRequest:\n${trimmedPrompt}`
    : trimmedPrompt;

  let accumulated = '';
  let cancelled = Boolean(input.signal && input.signal.aborted);
  let activeStream = null;

  const cancelStream = () => {
    cancelled = true;
    if (activeStream && typeof activeStream.cancel === 'function') {
      void activeStream.cancel().catch(() => undefined);
    }
  };

  if (input.signal) {
    if (input.signal.aborted) {
      return { status: 'cancelled', partialText: '' };
    }
    input.signal.addEventListener('abort', cancelStream, { once: true });
  }
  if (scope.signal) {
    scope.signal.addEventListener('abort', cancelStream, { once: true });
  }

  try {
    activeStream = await scope.client.ai.text.streamTurn({
      selection: { slotId: NIMI_SLOTS.designer },
      messages: [
        { role: 'system', text: DESIGNER_SYSTEM_PROMPT },
        { role: 'user', text: userContent },
      ],
    });

    if (cancelled) {
      await activeStream.cancel().catch(() => undefined);
      return { status: 'cancelled', partialText: accumulated };
    }

    for await (const event of activeStream) {
      if (cancelled || (scope.signal && scope.signal.aborted)) {
        await activeStream.cancel().catch(() => undefined);
        return { status: 'cancelled', partialText: accumulated };
      }
      if (event.type === 'delta' && typeof event.text === 'string') {
        accumulated += event.text;
        if (input.onDelta) {
          input.onDelta(event.text, accumulated);
        }
      } else if (event.type === 'completed') {
        return {
          status: 'completed',
          text: accumulated,
          blueprint: parseGameBlueprintFromText(accumulated, trimmedPrompt),
        };
      } else if (event.type === 'failed') {
        return {
          status: 'failed',
          reasonCode: event.reasonCode,
          message: event.actionHint
            ? `${event.reasonCode}: ${event.actionHint}`
            : `Generation failed (${event.reasonCode || 'unknown'})`,
        };
      }
    }

    if (cancelled) {
      return { status: 'cancelled', partialText: accumulated };
    }
    return {
      status: 'completed',
      text: accumulated,
      blueprint: parseGameBlueprintFromText(accumulated, trimmedPrompt),
    };
  } catch (error) {
    if (cancelled || (input.signal && input.signal.aborted)) {
      return { status: 'cancelled', partialText: accumulated };
    }
    return {
      status: 'failed',
      message: error instanceof Error ? error.message : String(error),
    };
  } finally {
    if (input.signal) {
      input.signal.removeEventListener('abort', cancelStream);
    }
    if (scope.signal) {
      scope.signal.removeEventListener('abort', cancelStream);
    }
  }
}

async function runScenarioArtifactJob(input) {
  const guardFn = input.requireRuntimeFn || requireNimiRuntime;
  const guard = await guardFn({
    feature: input.feature,
    action: 'ai',
    slotId: input.slotId,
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
      message: String((guard && guard.reason) || 'Nimi Runtime unavailable.'),
    };
  }

  const scope = guard.scope;
  if (!scope || (scope.signal && scope.signal.aborted)) {
    return { status: 'cancelled' };
  }

  let cancelled = Boolean(input.signal && input.signal.aborted);
  let activeJobId = null;
  let activeSubscription = null;

  const handleAbort = () => {
    cancelled = true;
    if (activeSubscription && typeof activeSubscription.cancel === 'function') {
      void activeSubscription.cancel().catch(() => undefined);
    }
    if (activeJobId) {
      void scope.client.ai.scenarioJobs
        .cancel(activeJobId, 'user_cancelled')
        .catch(() => undefined);
    }
  };

  if (input.signal) {
    if (input.signal.aborted) return { status: 'cancelled' };
    input.signal.addEventListener('abort', handleAbort, { once: true });
  }
  if (scope.signal) {
    scope.signal.addEventListener('abort', handleAbort, { once: true });
  }

  try {
    const spec =
      typeof input.buildSpec === 'function'
        ? await input.buildSpec(scope)
        : input.spec;
    if (cancelled || (scope.signal && scope.signal.aborted)) {
      return { status: 'cancelled' };
    }
    const submitRes = await scope.client.ai.scenarioJobs.submit(spec, {
      selection: { slotId: input.slotId },
    });
    let job = submitRes && submitRes.job;
    if (!job || !job.jobId) {
      return { status: 'failed', message: 'Runtime did not return a job ID.' };
    }
    activeJobId = job.jobId;

    if (cancelled) {
      await scope.client.ai.scenarioJobs
        .cancel(activeJobId, 'user_cancelled')
        .catch(() => undefined);
      return { status: 'cancelled' };
    }

    if (
      job.status !== 'completed' &&
      job.status !== 'failed' &&
      job.status !== 'canceled' &&
      job.status !== 'timeout'
    ) {
      activeSubscription = await scope.client.ai.scenarioJobs.subscribe(
        activeJobId
      );
      for await (const event of activeSubscription) {
        if (cancelled) {
          await activeSubscription.cancel().catch(() => undefined);
          return { status: 'cancelled' };
        }
        if (event && event.job) {
          job = event.job;
        }
        if (
          event.eventType === 'completed' ||
          event.eventType === 'failed' ||
          event.eventType === 'canceled' ||
          event.eventType === 'timeout'
        ) {
          break;
        }
      }
    }

    if (cancelled || job.status === 'canceled') {
      return { status: 'cancelled' };
    }
    if (job.status !== 'completed') {
      return {
        status: 'failed',
        reasonCode: job.reasonCode,
        message:
          job.reasonDetail || job.reasonCode || `Job ended with ${job.status}`,
      };
    }

    let artifacts = Array.isArray(job.artifacts) ? job.artifacts : [];
    if (artifacts.length === 0) {
      const fetched = await scope.client.ai.scenarioJobs.get(activeJobId);
      if (fetched && fetched.job && Array.isArray(fetched.job.artifacts)) {
        artifacts = fetched.job.artifacts;
      }
    }
    const primary = artifacts[0];
    if (!primary) {
      return { status: 'failed', message: 'Completed job produced no artifact.' };
    }

    let bytes = primary.bytes;
    let mimeType = primary.mimeType || 'application/octet-stream';
    if ((!bytes || bytes.byteLength === 0) && primary.artifactId) {
      const readRes = await scope.client.ai.artifacts.read(primary.artifactId);
      bytes = readRes.bytes;
      mimeType = readRes.mimeType || mimeType;
    }

    if (!bytes || bytes.byteLength === 0) {
      return { status: 'failed', message: 'Generated artifact had empty bytes.' };
    }

    return {
      status: 'completed',
      bytes,
      mimeType,
      width: primary.width,
      height: primary.height,
      durationMs: primary.durationMs,
    };
  } catch (error) {
    if (cancelled) return { status: 'cancelled' };
    return {
      status: 'failed',
      message: error instanceof Error ? error.message : String(error),
    };
  } finally {
    if (input.signal) {
      input.signal.removeEventListener('abort', handleAbort);
    }
    if (scope.signal) {
      scope.signal.removeEventListener('abort', handleAbort);
    }
  }
}

const PIXEL_SIZE_RE = /^(\d+)x(\d+)$/i;

function parsePixelSize(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  const match = PIXEL_SIZE_RE.exec(trimmed);
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return null;
  }
  return { raw: trimmed, width, height };
}

function readImageCapabilityProfile(snapshot) {
  const selections = Array.isArray(snapshot && snapshot.effectiveSelections)
    ? snapshot.effectiveSelections
    : [];
  const selection =
    selections.find(s => s && s.capabilityContract === 'image.generate') ||
    selections[0];
  const resource = selection && selection.resource;
  const profile =
    (selection && selection.capabilityProfile) ||
    (resource && resource.oneofKind === 'local'
      ? resource.local && resource.local.capabilityProfile
      : resource && resource.oneofKind === 'cloud'
        ? resource.cloud &&
          resource.cloud.target &&
          resource.cloud.target.capabilityProfile
        : resource && resource.oneofKind === 'external'
          ? resource.external &&
            resource.external.target &&
            resource.external.target.capabilityProfile
          : null);
  return profile && profile.detail && profile.detail.oneofKind === 'image'
    ? profile.detail.image
    : null;
}

function pickClosestPixelSize(pixelSizes, requestedPixel) {
  const targetRatio = requestedPixel
    ? requestedPixel.width / requestedPixel.height
    : 1;
  const targetArea = requestedPixel
    ? requestedPixel.width * requestedPixel.height
    : 1024 * 1024;
  let best = pixelSizes[0];
  let bestRatioDiff = Number.POSITIVE_INFINITY;
  let bestAreaDiff = Number.POSITIVE_INFINITY;
  for (const candidate of pixelSizes) {
    if (
      requestedPixel &&
      candidate.width === requestedPixel.width &&
      candidate.height === requestedPixel.height
    ) {
      return candidate.raw;
    }
    const ratioDiff = Math.abs(
      Math.log(candidate.width / candidate.height / targetRatio)
    );
    const areaDiff = Math.abs(candidate.width * candidate.height - targetArea);
    if (
      ratioDiff < bestRatioDiff - 1e-6 ||
      (Math.abs(ratioDiff - bestRatioDiff) <= 1e-6 && areaDiff < bestAreaDiff)
    ) {
      best = candidate;
      bestRatioDiff = ratioDiff;
      bestAreaDiff = areaDiff;
    }
  }
  return best ? best.raw : '';
}

export function resolveSpriteImageGeometry(snapshot, requestedSize) {
  const reqSize = typeof requestedSize === 'string' ? requestedSize.trim() : '';
  const reqPixel = parsePixelSize(reqSize);
  if (!snapshot) {
    return { size: reqSize, aspectRatio: '' };
  }
  const imageCaps = readImageCapabilityProfile(snapshot);
  const supportedSizes = Array.isArray(imageCaps && imageCaps.supportedSizes)
    ? imageCaps.supportedSizes
    : [];
  const supportedAspectRatios = Array.isArray(
    imageCaps && imageCaps.supportedAspectRatios
  )
    ? imageCaps.supportedAspectRatios
    : [];
  const pixelSizes = supportedSizes.map(parsePixelSize).filter(Boolean);

  if (pixelSizes.length > 0) {
    return {
      size: pickClosestPixelSize(pixelSizes, reqPixel),
      aspectRatio: '',
    };
  }
  if (supportedAspectRatios.includes('1:1')) {
    return {
      size: reqSize && supportedSizes.includes(reqSize) ? reqSize : '',
      aspectRatio: '1:1',
    };
  }
  if (supportedAspectRatios.length === 0 && supportedSizes.length === 0) {
    return {
      size: reqPixel ? reqPixel.raw : '',
      aspectRatio: '',
    };
  }
  return {
    size: reqSize && supportedSizes.includes(reqSize) ? reqSize : '',
    aspectRatio: '',
  };
}

export async function generateGameSprite(input) {
  const trimmed = String(input.prompt || '').trim();
  if (!trimmed) {
    return { status: 'failed', message: 'Enter a sprite or art prompt first.' };
  }
  const styleHint = String(input.style || '').trim();
  const promptWithStyle = styleHint ? `${trimmed} (style: ${styleHint})` : trimmed;
  return runScenarioArtifactJob({
    feature: 'AI 2D Sprite Generator',
    slotId: NIMI_SLOTS.sprites,
    buildSpec: async scope => {
      let snapshot = null;
      if (
        scope &&
        scope.client &&
        scope.client.aiConfig &&
        typeof scope.client.aiConfig.get === 'function'
      ) {
        try {
          snapshot = await scope.client.aiConfig.get({
            slotId: NIMI_SLOTS.sprites,
          });
        } catch {
          snapshot = null;
        }
      }
      const { size, aspectRatio } = resolveSpriteImageGeometry(
        snapshot,
        input.size
      );
      return {
        type: 'image-generate',
        prompt: promptWithStyle,
        negativePrompt: '',
        n: 1,
        size,
        aspectRatio,
        quality: '',
        style: '',
        outputFormat: 'png',
      };
    },
    signal: input.signal,
    requireRuntimeFn: input.requireRuntimeFn,
  });
}

export async function generateGameSfx(input) {
  const trimmed = String(input.prompt || '').trim();
  if (!trimmed) {
    return { status: 'failed', message: 'Enter a sound effect prompt first.' };
  }
  return runScenarioArtifactJob({
    feature: 'AI Game Sound Designer',
    slotId: NIMI_SLOTS.sfx,
    spec: {
      type: 'sound-effect-generate',
      prompt: trimmed,
      durationSeconds: Number.isFinite(Number(input.durationSeconds))
        ? Math.max(0.5, Math.min(20, Number(input.durationSeconds)))
        : 2.5,
      loop: Boolean(input.loop),
    },
    signal: input.signal,
    requireRuntimeFn: input.requireRuntimeFn,
  });
}
