// Structured game blueprint parsing, validation, and GDevelop project construction.

const SAFE_IDENTIFIER_RE = /[^a-zA-Z0-9_ ]/g;

export function sanitizeIdentifier(raw, fallback) {
  const cleaned = String(raw || '')
    .replace(SAFE_IDENTIFIER_RE, '')
    .trim()
    .replace(/\s+/g, '_');
  if (!cleaned) return fallback;
  return /^[0-9]/.test(cleaned) ? `GD_${cleaned}` : cleaned.slice(0, 48);
}

function clampColorChannel(value, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(255, Math.round(num)));
}

function normalizeColor(raw, fallback) {
  if (Array.isArray(raw) && raw.length >= 3) {
    return [
      clampColorChannel(raw[0], fallback[0]),
      clampColorChannel(raw[1], fallback[1]),
      clampColorChannel(raw[2], fallback[2]),
    ];
  }
  return fallback;
}

function deriveFallbackTitle(prompt) {
  const trimmed = String(prompt || '').trim();
  if (!trimmed) return 'Nimi Starter Game';
  const firstLine = trimmed.split(/\r?\n/)[0].replace(/^#+\s*/, '').trim();
  const words = firstLine.split(/\s+/).slice(0, 5).join(' ');
  return words.slice(0, 48) || 'Nimi Starter Game';
}

function extractEmbeddedJson(rawText) {
  if (!rawText) return null;
  const fencedMatches = [...rawText.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)];
  for (const match of fencedMatches) {
    const candidate = (match[1] || '').trim();
    if (!candidate.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      // Try next block.
    }
  }
  const firstBrace = rawText.indexOf('{');
  const lastBrace = rawText.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      const parsed = JSON.parse(rawText.slice(firstBrace, lastBrace + 1));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      // Fall back to heuristic parsing.
    }
  }
  return null;
}

function buildDefaultScenes(title, summary, genre) {
  return [
    {
      name: 'MainScene',
      backgroundColor: [24, 30, 46],
      objects: [
        {
          name: 'TitleText',
          type: 'TextObject::Text',
          text: title,
          x: 120,
          y: 72,
        },
        {
          name: 'StatusHud',
          type: 'TextObject::Text',
          text: `${genre} — Score: 0`,
          x: 120,
          y: 132,
        },
        {
          name: 'Player',
          type: 'Sprite',
          x: 240,
          y: 360,
        },
        {
          name: 'GoalBeacon',
          type: 'Sprite',
          x: 920,
          y: 360,
        },
      ],
      events: [
        {
          title: 'Scene Initialization',
          when: 'At the beginning of the scene',
          then: `Initialize game state for ${title} (${summary.slice(0, 80)})`,
        },
        {
          title: 'Player Controls & Core Loop',
          when: 'Arrow keys or WASD are pressed',
          then: 'Move Player across the scene and update StatusHud',
        },
        {
          title: 'Objective & Win Condition',
          when: 'Player is in collision with GoalBeacon',
          then: 'Increment Score variable and trigger victory feedback',
        },
      ],
    },
  ];
}

export function normalizeBlueprint(raw, fallbackPrompt = '') {
  const source = raw && typeof raw === 'object' ? raw : {};
  const title =
    typeof source.title === 'string' && source.title.trim()
      ? source.title.trim().slice(0, 64)
      : deriveFallbackTitle(fallbackPrompt);
  const genre =
    typeof source.genre === 'string' && source.genre.trim()
      ? source.genre.trim().slice(0, 48)
      : '2D Adventure';
  const summary =
    typeof source.summary === 'string' && source.summary.trim()
      ? source.summary.trim().slice(0, 280)
      : String(fallbackPrompt || 'Interactive starter game created in GDevelop.')
          .trim()
          .slice(0, 280);

  const windowWidth = Number.isFinite(Number(source.windowWidth))
    ? Math.max(320, Math.min(3840, Math.round(Number(source.windowWidth))))
    : 1280;
  const windowHeight = Number.isFinite(Number(source.windowHeight))
    ? Math.max(240, Math.min(2160, Math.round(Number(source.windowHeight))))
    : 720;
  const orientation =
    source.orientation === 'portrait' || source.orientation === 'landscape'
      ? source.orientation
      : windowHeight > windowWidth
      ? 'portrait'
      : 'landscape';

  const seenScenes = new Set();
  const rawScenes = Array.isArray(source.scenes) ? source.scenes : [];
  const scenes = [];

  for (let i = 0; i < rawScenes.length && scenes.length < 6; i += 1) {
    const sc = rawScenes[i];
    if (!sc || typeof sc !== 'object') continue;
    let sceneName = sanitizeIdentifier(sc.name, `Scene_${i + 1}`);
    if (seenScenes.has(sceneName)) {
      sceneName = `${sceneName}_${i + 1}`;
    }
    seenScenes.add(sceneName);

    const seenObjects = new Set();
    const rawObjects = Array.isArray(sc.objects) ? sc.objects : [];
    const objects = [];
    for (let j = 0; j < rawObjects.length && objects.length < 16; j += 1) {
      const obj = rawObjects[j];
      if (!obj || typeof obj !== 'object') continue;
      let objName = sanitizeIdentifier(obj.name, `Object_${j + 1}`);
      if (seenObjects.has(objName)) {
        objName = `${objName}_${j + 1}`;
      }
      seenObjects.add(objName);
      const rawType = String(obj.type || '').toLowerCase();
      const objType = rawType.includes('text') ? 'TextObject::Text' : 'Sprite';
      objects.push({
        name: objName,
        type: objType,
        ...(objType === 'TextObject::Text'
          ? { text: String(obj.text || obj.name || title).slice(0, 140) }
          : {}),
        x: Number.isFinite(Number(obj.x)) ? Math.round(Number(obj.x)) : 120 + j * 140,
        y: Number.isFinite(Number(obj.y))
          ? Math.round(Number(obj.y))
          : 160 + (j % 3) * 110,
      });
    }

    if (objects.length === 0) {
      objects.push(
        {
          name: 'SceneTitle',
          type: 'TextObject::Text',
          text: `${title} — ${sceneName}`,
          x: 100,
          y: 80,
        },
        {
          name: 'Player',
          type: 'Sprite',
          x: 260,
          y: 360,
        }
      );
    }

    const rawEvents = Array.isArray(sc.events) ? sc.events : [];
    const events = [];
    for (let k = 0; k < rawEvents.length && events.length < 12; k += 1) {
      const ev = rawEvents[k];
      if (!ev || typeof ev !== 'object') continue;
      events.push({
        title: String(ev.title || `Rule ${k + 1}`).trim().slice(0, 80),
        when: String(ev.when || ev.condition || 'Every frame / event trigger')
          .trim()
          .slice(0, 200),
        then: String(ev.then || ev.action || 'Update game objects and state')
          .trim()
          .slice(0, 200),
      });
    }
    if (events.length === 0) {
      events.push({
        title: 'Scene Setup',
        when: 'At the beginning of the scene',
        then: `Initialize ${sceneName} objects and HUD`,
      });
    }

    scenes.push({
      name: sceneName,
      backgroundColor: normalizeColor(sc.backgroundColor, [24, 30, 46]),
      objects,
      events,
    });
  }

  const finalScenes =
    scenes.length > 0 ? scenes : buildDefaultScenes(title, summary, genre);

  const rawDialogue = Array.isArray(source.dialogueNodes)
    ? source.dialogueNodes
    : [];
  const dialogueNodes = rawDialogue
    .slice(0, 8)
    .filter(node => node && typeof node === 'object')
    .map((node, index) => ({
      id: sanitizeIdentifier(node.id, `node_${index + 1}`),
      speaker: String(node.speaker || 'Narrator').trim().slice(0, 40),
      text: String(node.text || '').trim().slice(0, 240),
      choices: Array.isArray(node.choices)
        ? node.choices.slice(0, 4).map(c => String(c).trim().slice(0, 80))
        : [],
    }))
    .filter(node => node.text.length > 0);

  return {
    title,
    genre,
    summary,
    windowWidth,
    windowHeight,
    orientation,
    scenes: finalScenes,
    dialogueNodes,
  };
}

export function parseGameBlueprintFromText(rawText, fallbackPrompt = '') {
  const embedded = extractEmbeddedJson(rawText);
  if (embedded) {
    return normalizeBlueprint(embedded, fallbackPrompt);
  }
  const headingMatch = String(rawText || '').match(/^#{1,3}\s+(.+)$/m);
  const title = headingMatch
    ? headingMatch[1].trim().slice(0, 64)
    : deriveFallbackTitle(fallbackPrompt);
  return normalizeBlueprint(
    {
      title,
      summary: (fallbackPrompt || rawText || '').trim().slice(0, 240),
    },
    fallbackPrompt
  );
}

/**
 * Populates a freshly created libGD `gdProject` using official GDevelop C++ WASM APIs
 * so the project opens cleanly in the Scene Editor and Events Sheet with zero schema drift.
 */
export function populateGdProjectFromBlueprint(gd, project, blueprint) {
  const safeBlueprint = normalizeBlueprint(blueprint, blueprint && blueprint.title);
  if (typeof project.resetProjectUuid === 'function') {
    project.resetProjectUuid();
  }
  if (typeof project.setVersion === 'function') {
    project.setVersion('1.0.0');
  }
  if (typeof project.setName === 'function') {
    project.setName(safeBlueprint.title);
  }
  if (typeof project.setDescription === 'function') {
    project.setDescription(safeBlueprint.summary);
  }
  if (typeof project.setGameResolutionSize === 'function') {
    project.setGameResolutionSize(
      safeBlueprint.windowWidth,
      safeBlueprint.windowHeight
    );
  }
  if (typeof project.setOrientation === 'function') {
    project.setOrientation(safeBlueprint.orientation);
  }
  if (typeof project.addDefaultEventsFunctionsExtensionsFolders === 'function') {
    project.addDefaultEventsFunctionsExtensionsFolders();
  }

  if (typeof project.getVariables === 'function') {
    const vars = project.getVariables();
    if (vars && typeof vars.insertNew === 'function') {
      vars.insertNew('GameTitle', 0).setString(safeBlueprint.title);
      vars.insertNew('Score', 1).setValue(0);
    }
  }

  safeBlueprint.scenes.forEach((sceneSpec, sceneIdx) => {
    const layout = project.insertNewLayout(sceneSpec.name, sceneIdx);
    const [r, g, b] = sceneSpec.backgroundColor;
    if (typeof layout.setBackgroundColor === 'function') {
      layout.setBackgroundColor(r, g, b);
    }

    const objectsContainer = layout.getObjects();
    const initialInstances = layout.getInitialInstances();

    sceneSpec.objects.forEach((objSpec, objIdx) => {
      try {
        const obj = objectsContainer.insertNewObject(
          project,
          objSpec.type,
          objSpec.name,
          objIdx
        );
        if (
          objSpec.type === 'TextObject::Text' &&
          objSpec.text &&
          obj &&
          typeof obj.getConfiguration === 'function'
        ) {
          const config = obj.getConfiguration();
          if (config && typeof config.updateProperty === 'function') {
            config.updateProperty('text', objSpec.text);
            config.updateProperty('characterSize', '28');
          }
        }
        const instance = initialInstances.insertNewInitialInstance();
        instance.setObjectName(objSpec.name);
        instance.setX(objSpec.x);
        instance.setY(objSpec.y);
      } catch (err) {
        console.warn('[Nimi] Skipped starter object:', objSpec.name, err);
      }
    });

    const eventsList = layout.getEvents();
    let eventIndex = 0;

    sceneSpec.events.forEach(rule => {
      try {
        const rawEvent = eventsList.insertNewEvent(
          project,
          'BuiltinCommonInstructions::Comment',
          eventIndex++
        );
        const commentEvent = gd.asCommentEvent(rawEvent);
        commentEvent.setComment(
          `[${rule.title}]\nWhen: ${rule.when}\nThen: ${rule.then}`
        );
      } catch (err) {
        console.warn('[Nimi] Skipped starter event comment:', rule.title, err);
      }
    });

    if (sceneIdx === 0 && safeBlueprint.dialogueNodes.length > 0) {
      safeBlueprint.dialogueNodes.forEach(node => {
        try {
          const rawEvent = eventsList.insertNewEvent(
            project,
            'BuiltinCommonInstructions::Comment',
            eventIndex++
          );
          const commentEvent = gd.asCommentEvent(rawEvent);
          const choicesLine =
            node.choices.length > 0
              ? `\nChoices: ${node.choices.join(' | ')}`
              : '';
          commentEvent.setComment(
            `[Dialogue: ${node.id}] ${node.speaker}: "${node.text}"${choicesLine}`
          );
        } catch (err) {
          console.warn('[Nimi] Skipped dialogue event comment:', node.id, err);
        }
      });
    }
  });

  return project;
}

/**
 * Builds a clean portable GDevelop project JSON payload (for serialization, export,
 * and unit testing even when libGD.wasm is not loaded).
 */
export function buildPortableGDevelopProjectJson(blueprint) {
  const safe = normalizeBlueprint(blueprint, blueprint && blueprint.title);
  return {
    firstLayout: safe.scenes[0].name,
    gdVersion: {
      build: 99,
      major: 5,
      minor: 6,
      revision: 0,
    },
    properties: {
      name: safe.title,
      description: safe.summary,
      version: '1.0.0',
      orientation: safe.orientation,
      sizeOnStartupMode: 'adaptWidth',
      windowWidth: safe.windowWidth,
      windowHeight: safe.windowHeight,
      packageName: `io.github.nimiplatform.gdevelop.${sanitizeIdentifier(
        safe.title,
        'game'
      ).toLowerCase()}`,
    },
    resources: {
      resources: [],
      resourceFolders: [],
    },
    objects: [],
    objectsGroups: [],
    variables: [
      { name: 'GameTitle', type: 'string', value: safe.title },
      { name: 'Score', type: 'number', value: 0 },
    ],
    layouts: safe.scenes.map(scene => ({
      name: scene.name,
      r: scene.backgroundColor[0],
      v: scene.backgroundColor[1],
      b: scene.backgroundColor[2],
      objects: scene.objects.map(obj => ({
        name: obj.name,
        type: obj.type,
        ...(obj.type === 'TextObject::Text'
          ? { text: obj.text || obj.name, characterSize: 28 }
          : { animations: [] }),
      })),
      instances: scene.objects.map((obj, idx) => ({
        name: obj.name,
        x: obj.x,
        y: obj.y,
        zOrder: idx + 1,
        layer: '',
      })),
      events: scene.events.map(rule => ({
        type: 'BuiltinCommonInstructions::Comment',
        comment: `[${rule.title}]\nWhen: ${rule.when}\nThen: ${rule.then}`,
      })),
      layers: [{ name: '', visibility: true, effects: [] }],
      variables: [],
    })),
    externalEvents: [],
    eventsFunctionsExtensions: [],
    externalLayouts: [],
    externalSourceFiles: [],
    nimiBlueprint: safe,
  };
}

export function validateGDevelopProjectJson(projectJson) {
  const errors = [];
  if (!projectJson || typeof projectJson !== 'object' || Array.isArray(projectJson)) {
    return { valid: false, errors: ['Project payload must be a JSON object.'] };
  }
  if (
    !projectJson.properties ||
    typeof projectJson.properties.name !== 'string' ||
    !projectJson.properties.name.trim()
  ) {
    errors.push('Missing properties.name.');
  }
  if (!Array.isArray(projectJson.layouts) || projectJson.layouts.length === 0) {
    errors.push('Project must define at least one scene in layouts.');
  } else {
    projectJson.layouts.forEach((layout, index) => {
      if (!layout || typeof layout.name !== 'string' || !layout.name.trim()) {
        errors.push(`Layout at index ${index} is missing a valid name.`);
      }
      if (!Array.isArray(layout.objects)) {
        errors.push(
          `Layout "${String(layout && layout.name)}" must have an objects array.`
        );
      }
      if (!Array.isArray(layout.events)) {
        errors.push(
          `Layout "${String(layout && layout.name)}" must have an events array.`
        );
      }
    });
  }
  return { valid: errors.length === 0, errors };
}
