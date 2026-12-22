// Nimi Runtime bridge for GDevelop AI Game Studio (managed-web & web carriers).
// Imports ONLY public @nimiplatform/app-shell APIs — never /runtime or /mobile.

import {
  getNimiShell,
  waitForNimiShell,
  requireNimiRuntime,
  isNimiConnectionRequiredResult,
  isNimiSlotReady,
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

export function isNimiSlotConfigured(slotId, getShellFn = getNimiShell) {
  try {
    const shell = getShellFn();
    if (!shell || typeof shell.getSlotState !== 'function') return false;
    return isNimiSlotReady(shell.getSlotState(slotId));
  } catch {
    return false;
  }
}

const CLEARING_SCOPE_REASONS = new Set([
  'signed-out',
  'revoked',
  'manual-disconnect',
  'session-changed',
]);

// Canonical revocation / pause reason codes from @nimiplatform/app-shell 0.27+.
const REVOCATION_REASON_CODES = new Set([
  'RUNTIME_CLIENT_SOURCE_PAUSED',
  'RUNTIME_CLIENT_NOT_ADMITTED',
  'SOURCE_NOT_ALLOWED',
  'RUNTIME_CLIENT_CONTEXT_INVALID',
  'PRIMARY_RUNTIME_BINDING_CHANGED',
  'RUNTIME_CLIENT_SOURCE_CHANGED',
]);

function readNonEmptyViewKey(value) {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function scopesMatch(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  const keyA = readNonEmptyViewKey(a.viewKey);
  const keyB = readNonEmptyViewKey(b.viewKey);
  return Boolean(keyA && keyB && keyA === keyB);
}

function isRevocationReasonCode(reasonCode) {
  return typeof reasonCode === 'string' && REVOCATION_REASON_CODES.has(reasonCode);
}

function isSnapshotRevoked(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return false;
  if (snapshot.pendingRevocation === true) return true;
  const reasonCode = snapshot.issue && snapshot.issue.reasonCode;
  return isRevocationReasonCode(reasonCode);
}

function isSnapshotExplicitSignedOut(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return false;
  const identityStatus = snapshot.identity && snapshot.identity.status;
  const runtime = snapshot.runtime;
  return (
    identityStatus === 'signed-out' &&
    Boolean(runtime && runtime.status === 'disconnected' && runtime.reason === 'signed-out')
  );
}

function readIdentityStatus(snapshot) {
  const status = snapshot && snapshot.identity && snapshot.identity.status;
  return typeof status === 'string' && status ? status : null;
}

function readSnapshotScope(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return null;
  if (snapshot.runtime && snapshot.runtime.status === 'connected' && snapshot.runtime.scope) {
    return snapshot.runtime.scope;
  }
  if (snapshot.webView && snapshot.webView.scope) {
    return snapshot.webView.scope;
  }
  return null;
}

function readViewKeyFromSnapshot(snapshot, explicitViewKey, scopeOverride) {
  const explicit = readNonEmptyViewKey(explicitViewKey);
  if (explicit) {
    return explicit;
  }
  const scope = scopeOverride !== undefined ? scopeOverride : readSnapshotScope(snapshot);
  const webView = snapshot && snapshot.webView ? snapshot.webView : null;
  const webViewKey = readNonEmptyViewKey(webView && webView.viewKey);
  const webViewScope = webView && webView.scope ? webView.scope : null;
  // Enforce @nimiplatform/app-shell 0.27+ precedence:
  // explicitViewKey ?? matchingWebViewViewKey ?? scope?.viewKey ?? null.
  // Never let a stale retained webView from another account bleed into a new live scope
  // when both scope and webView.scope exist and differ, and never fall back to identity.viewKey.
  const matchingWebViewViewKey =
    webViewKey && !(scope && webViewScope && !scopesMatch(scope, webViewScope))
      ? webViewKey
      : null;
  return matchingWebViewViewKey ?? readNonEmptyViewKey(scope && scope.viewKey) ?? null;
}

export function readShellViewKey(shell, explicitViewKey, scopeOverride) {
  const explicit = readNonEmptyViewKey(explicitViewKey);
  if (explicit) {
    return explicit;
  }
  try {
    const snapshot = shell && shell.snapshot ? shell.snapshot : null;
    const scope =
      scopeOverride !== undefined
        ? scopeOverride
        : shell && shell.scope !== undefined
          ? shell.scope
          : undefined;
    return readViewKeyFromSnapshot(snapshot, explicitViewKey, scope);
  } catch {
    return null;
  }
}

/**
 * Subscribes to shell revocation, disconnect, scope-change, and state-change
 * lifecycle events (@nimiplatform/app-shell 0.27+).
 * IMPORTANT:
 * - Transient disconnects (`retained: true` or `reason: 'transient-disconnect'`)
 *   abort in-flight calls but MUST NOT clear private caches or user work.
 * - Explicit sign-out (`nimi:scope-change` with `reason: 'signed-out', retained: false`,
 *   or `nimi:state-change`-only explicit sign-out after `manual-disconnect` / `revoked`),
 *   revocation (`nimi:revoked`, `reason: 'revoked'`, `pendingRevocation: true`, or
 *   revocation reason codes), manual disconnect (`retained: false`), session change,
 *   and cross-account `viewKey` switches MUST abort in-flight calls and clear private
 *   account caches.
 * - `snapshot.pendingRevocation` and revocation reason codes are evaluated BEFORE
 *   explicit `signed-out` so a same-tick revocation stays locked (`revoked = true`).
 */
export function subscribeNimiSessionLifecycle(handlers, options = {}) {
  let cancelled = false;
  let cleanup = () => {};
  const getShellFn = options.getShellFn || getNimiShell;

  const attach = shell => {
    if (!shell || cancelled) return;

    const initialSnapshot = shell.snapshot || null;
    let lastViewKey = readShellViewKey(shell);
    let revoked = isSnapshotRevoked(initialSnapshot);
    let lastIdentityStatus = readIdentityStatus(initialSnapshot);
    let hadSignedInIdentity = lastIdentityStatus === 'signed-in';
    let reconciledSignedOut = !revoked && isSnapshotExplicitSignedOut(initialSnapshot);
    let lastManualDisconnectCleared = false;

    const setRevoked = nextRevoked => {
      const normalized = Boolean(nextRevoked);
      if (revoked === normalized) return;
      revoked = normalized;
      if (handlers.onRevocationChange) {
        handlers.onRevocationChange(revoked);
      }
    };

    if (revoked && handlers.onRevocationChange) {
      handlers.onRevocationChange(true);
    }

    const abortInFlight = () => {
      if (handlers.onAbortInFlight) handlers.onAbortInFlight();
    };

    const clearPrivateCache = () => {
      if (handlers.onClearPrivateCache) handlers.onClearPrivateCache();
    };

    const handleRevoked = () => {
      lastViewKey = null;
      lastManualDisconnectCleared = false;
      reconciledSignedOut = false;
      const snapStatus = readIdentityStatus(shell.snapshot);
      if (snapStatus) {
        lastIdentityStatus = snapStatus;
      }
      hadSignedInIdentity = false;
      setRevoked(true);
      abortInFlight();
      clearPrivateCache();
    };

    const handleDisconnected = event => {
      abortInFlight();
      const detail = (event && event.detail) || {};
      const retained = detail.retained;
      if (retained === false) {
        if (detail.manual === true && lastManualDisconnectCleared) {
          lastManualDisconnectCleared = false;
          return;
        }
        lastManualDisconnectCleared = false;
        lastViewKey = null;
        clearPrivateCache();
      }
    };

    const handleScopeChange = event => {
      const detail = (event && event.detail) || {};
      const nextScope = detail.scope ?? null;
      const nextViewKey =
        detail.viewKey === null && nextScope === null
          ? null
          : readShellViewKey(shell, detail.viewKey, nextScope);
      const retained = detail.retained;
      const reason = detail.reason;
      lastManualDisconnectCleared = false;

      // Cross-account viewKey switch must clear previous account's private cache.
      if (lastViewKey && nextViewKey && nextViewKey !== lastViewKey) {
        lastViewKey = nextViewKey;
        reconciledSignedOut = false;
        if (!isSnapshotRevoked(shell.snapshot)) {
          setRevoked(false);
        }
        abortInFlight();
        clearPrivateCache();
        return;
      }

      if (reason === 'revoked') {
        const alreadyRevoked = revoked;
        lastViewKey = retained === true ? nextViewKey : null;
        reconciledSignedOut = false;
        hadSignedInIdentity = false;
        setRevoked(true);
        if (!alreadyRevoked) {
          abortInFlight();
          if (retained !== true) {
            clearPrivateCache();
          }
        }
        return;
      }

      if (reason === 'signed-out') {
        abortInFlight();
        hadSignedInIdentity = false;
        if (retained !== true) {
          lastViewKey = nextScope ? nextViewKey : null;
          if (!isSnapshotRevoked(shell.snapshot)) {
            setRevoked(false);
            reconciledSignedOut = true;
          } else {
            setRevoked(true);
            reconciledSignedOut = false;
          }
          clearPrivateCache();
        }
        return;
      }

      if (typeof reason === 'string' && CLEARING_SCOPE_REASONS.has(reason)) {
        abortInFlight();
        if (retained !== true) {
          lastViewKey = nextScope ? nextViewKey : null;
          if (reason === 'manual-disconnect') {
            lastManualDisconnectCleared = true;
          }
          clearPrivateCache();
        }
        return;
      }

      if (reason === 'transient-disconnect' || (nextScope === null && retained === true)) {
        abortInFlight();
        if (nextViewKey) {
          lastViewKey = nextViewKey;
        }
        return;
      }

      if (nextScope === null && retained === false) {
        lastViewKey = null;
        abortInFlight();
        clearPrivateCache();
        return;
      }

      if (nextScope !== null) {
        reconciledSignedOut = false;
        if (!isSnapshotRevoked(shell.snapshot)) {
          setRevoked(false);
        }
      }

      if (nextViewKey) {
        lastViewKey = nextViewKey;
      }
    };

    const handleStateChange = event => {
      const detail = (event && event.detail) || {};
      const snapshot = detail.snapshot || (shell && shell.snapshot) || null;
      if (!snapshot || typeof snapshot !== 'object') return;
      lastManualDisconnectCleared = false;

      const previousIdentityStatus = lastIdentityStatus;
      const identityStatus = readIdentityStatus(snapshot);
      lastIdentityStatus = identityStatus;

      // 1. Check pendingRevocation and @nimiplatform/app-shell revocation reason codes
      //    BEFORE explicit signed-out so a same-tick revocation stays locked.
      if (isSnapshotRevoked(snapshot)) {
        const alreadyRevoked = revoked;
        lastViewKey = null;
        reconciledSignedOut = false;
        hadSignedInIdentity = false;
        setRevoked(true);
        if (!alreadyRevoked) {
          abortInFlight();
          clearPrivateCache();
        }
        return;
      }

      // 2. Reconcile explicit signed-out (including state-change-only sign-out after
      //    manual-disconnect or revocation when nimi:scope-change does not re-fire).
      if (isSnapshotExplicitSignedOut(snapshot)) {
        const wasRevoked = revoked;
        const needsClear =
          !reconciledSignedOut || wasRevoked || Boolean(lastViewKey) || hadSignedInIdentity;
        lastViewKey = null;
        hadSignedInIdentity = false;
        setRevoked(false);
        reconciledSignedOut = true;
        if (needsClear) {
          abortInFlight();
          clearPrivateCache();
        }
        return;
      }

      if (identityStatus === 'signed-out') {
        // Non-explicit signed-out (e.g., unexpected session loss or cross-tab sign-out):
        // never clear an existing revocation lock; clear private state if a session was active.
        if (lastViewKey || hadSignedInIdentity) {
          lastViewKey = null;
          hadSignedInIdentity = false;
          abortInFlight();
          clearPrivateCache();
        }
        return;
      }

      const snapshotScope = readSnapshotScope(snapshot);
      const snapshotViewKey = readViewKeyFromSnapshot(snapshot, undefined, snapshotScope);

      if (identityStatus === 'signed-in') {
        const transitionedToSignedIn = previousIdentityStatus !== 'signed-in';
        hadSignedInIdentity = true;
        reconciledSignedOut = false;
        if (
          (snapshot.runtime && snapshot.runtime.status === 'connected') ||
          transitionedToSignedIn
        ) {
          setRevoked(false);
        }
      }

      if (lastViewKey && snapshotViewKey && snapshotViewKey !== lastViewKey) {
        lastViewKey = snapshotViewKey;
        reconciledSignedOut = false;
        abortInFlight();
        clearPrivateCache();
        return;
      }

      if (snapshotViewKey) {
        lastViewKey = snapshotViewKey;
      }
    };

    shell.addEventListener('nimi:revoked', handleRevoked);
    shell.addEventListener('nimi:disconnected', handleDisconnected);
    shell.addEventListener('nimi:scope-change', handleScopeChange);
    shell.addEventListener('nimi:state-change', handleStateChange);

    cleanup = () => {
      shell.removeEventListener('nimi:revoked', handleRevoked);
      shell.removeEventListener('nimi:disconnected', handleDisconnected);
      shell.removeEventListener('nimi:scope-change', handleScopeChange);
      shell.removeEventListener('nimi:state-change', handleStateChange);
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
