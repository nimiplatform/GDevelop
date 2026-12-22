// @flow
import * as React from 'react';
import GDevelopThemeContext from '../UI/Theme/GDevelopThemeContext';
import NimiProjectHostContext from './NimiProjectHostContext';
import {
  buildPortableGDevelopProjectJson,
  parseGameBlueprintFromText,
  populateGdProjectFromBlueprint,
  type GameBlueprint,
} from './gameBlueprint';
import {
  generateGameSfx,
  generateGameSprite,
  streamGameDesignBlueprint,
  subscribeNimiSessionLifecycle,
} from './nimiRuntime';
import {
  listProjectsFromNimiPc,
  loadProjectFromNimiPc,
  saveProjectToNimiPc,
  type SavedNimiProjectEntry,
} from './nimiProjectStorage';
import { serializeToJSObject } from '../Utils/Serializer';

const QUICK_STARTER_PROMPTS = [
  {
    label: '2D Pixel Platformer',
    prompt:
      'Design a 2D pixel platformer set in a floating clockwork tower with a double-jump hero, collectible gears, moving platforms, and a gear-gate boss room.',
  },
  {
    label: 'Branching Interactive Story',
    prompt:
      'Design a cozy interactive visual novel set in a seaside lighthouse cafe with dialogue choices, character affinity variables, and 3 distinct endings.',
  },
  {
    label: 'Top-Down Dungeon Crawler',
    prompt:
      'Design a top-down 2D dungeon crawler with room transitions, lantern stamina management, enemy patrol behaviors, and a treasure relic objective.',
  },
];

type StudioTab = 'designer' | 'sprites' | 'sfx';

type Props = {|
  project: ?gdProject,
  setToolbar?: (?React.Node) => void,
  isActive?: boolean,
  paneIdentifier?: string,
  onOpenLayout?: (
    sceneName: string,
    options?: {|
      openEventsEditor: boolean,
      openSceneEditor: boolean,
      focusWhenOpened: 'scene-or-events-otherwise' | 'scene' | 'events' | 'none',
    |}
  ) => void,
|};

function summarizeOpenProject(project: ?gdProject): string {
  if (!project) return '';
  try {
    const name = typeof project.getName === 'function' ? project.getName() : 'Untitled';
    const sceneNames = [];
    const layoutsCount =
      typeof project.getLayoutsCount === 'function' ? project.getLayoutsCount() : 0;
    for (let i = 0; i < Math.min(layoutsCount, 8); i += 1) {
      sceneNames.push(project.getLayoutAt(i).getName());
    }
    return `Project "${name}" with ${layoutsCount} scene(s): ${sceneNames.join(', ') || 'none'}`;
  } catch {
    return '';
  }
}

function downloadBlobBytes(bytes: Uint8Array, mimeType: string, filename: string) {
  const blob = new Blob([bytes], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const NimiGameStudioPanel: any = React.forwardRef<Props, any>(
  ({ project, setToolbar, isActive, onOpenLayout }: Props, ref) => {
    const theme = React.useContext(GDevelopThemeContext);
    const projectHost = React.useContext(NimiProjectHostContext);

    const [activeTab, setActiveTab] = React.useState<StudioTab>('designer');

    // Designer tab state
    const [designerPrompt, setDesignerPrompt] = React.useState<string>('');
    const [designerOutput, setDesignerOutput] = React.useState<string>('');
    const [parsedBlueprint, setParsedBlueprint] = React.useState<?GameBlueprint>(null);
    const [isDesigning, setIsDesigning] = React.useState<boolean>(false);
    const [designerNotice, setDesignerNotice] = React.useState<string>('');
    const designerAbortRef = React.useRef<?AbortController>(null);

    // Project creation & Nimi PC storage state
    const [isCreatingGame, setIsCreatingGame] = React.useState<boolean>(false);
    const [isSavingPc, setIsSavingPc] = React.useState<boolean>(false);
    const [isLoadingPcList, setIsLoadingPcList] = React.useState<boolean>(false);
    const [savedPcProjects, setSavedPcProjects] = React.useState<?Array<SavedNimiProjectEntry>>(null);
    const [storageNotice, setStorageNotice] = React.useState<string>('');
    const sessionEpochRef = React.useRef<number>(0);

    // Sprite generator state
    const [spritePrompt, setSpritePrompt] = React.useState<string>('');
    const [spriteSize, setSpriteSize] = React.useState<string>('512x512');
    const [spriteStyle, setSpriteStyle] = React.useState<string>('pixel-art');
    const [isGeneratingSprite, setIsGeneratingSprite] = React.useState<boolean>(false);
    const [spriteResult, setSpriteResult] = React.useState<?{|
      url: string,
      bytes: Uint8Array,
      mimeType: string,
    |}>(null);
    const [spriteNotice, setSpriteNotice] = React.useState<string>('');
    const spriteAbortRef = React.useRef<?AbortController>(null);

    // SFX generator state
    const [sfxPrompt, setSfxPrompt] = React.useState<string>('');
    const [sfxDuration, setSfxDuration] = React.useState<number>(2.5);
    const [sfxLoop, setSfxLoop] = React.useState<boolean>(false);
    const [isGeneratingSfx, setIsGeneratingSfx] = React.useState<boolean>(false);
    const [sfxResult, setSfxResult] = React.useState<?{|
      url: string,
      bytes: Uint8Array,
      mimeType: string,
    |}>(null);
    const [sfxNotice, setSfxNotice] = React.useState<string>('');
    const sfxAbortRef = React.useRef<?AbortController>(null);

    const abortAllInFlight = React.useCallback(() => {
      if (designerAbortRef.current) {
        designerAbortRef.current.abort();
        designerAbortRef.current = null;
      }
      if (spriteAbortRef.current) {
        spriteAbortRef.current.abort();
        spriteAbortRef.current = null;
      }
      if (sfxAbortRef.current) {
        sfxAbortRef.current.abort();
        sfxAbortRef.current = null;
      }
    }, []);

    React.useImperativeHandle(
      ref,
      () => ({
        getProject: () => undefined,
        updateToolbar: () => {
          if (setToolbar) setToolbar(null);
        },
        forceUpdateEditor: () => {},
        onEventsBasedObjectChildrenEdited: () => {},
        onSceneObjectEdited: () => {},
        onSceneObjectsDeleted: () => {},
        onSceneEventsModifiedOutsideEditor: () => {},
        onInstancesModifiedOutsideEditor: () => {},
        onObjectsModifiedOutsideEditor: () => {},
        onEffectsModifiedOutsideEditor: () => {},
        onObjectGroupsModifiedOutsideEditor: () => {},
        onWillDeleteObject: () => {},
        onExtensionsModifiedOutsideEditor: () => {},
        selectAllInsideEditor: () => {},
        notifyChangesToInGameEditor: () => {},
        switchInGameEditorIfNoHotReloadIsNeeded: () => {},
        requestClose: () => {},
        startOrOpenChat: (options: any) => {
          if (options && typeof options.prefilledUserRequest === 'string') {
            setDesignerPrompt(options.prefilledUserRequest);
            setActiveTab('designer');
          }
        },
      }),
      [setToolbar]
    );

    React.useEffect(() => {
      if (isActive && setToolbar) {
        setToolbar(null);
      }
    }, [isActive, setToolbar]);

    // Subscribe to genuine revocation, explicit sign-out, manual disconnect, and
    // cross-account viewKey switches to abort streams and clear authenticated PC
    // project listings without disturbing open local projects.
    React.useEffect(() => {
      const unsubscribe = subscribeNimiSessionLifecycle({
        onAbortInFlight: abortAllInFlight,
        onClearPrivateCache: () => {
          sessionEpochRef.current += 1;
          setSavedPcProjects(null);
          setStorageNotice('');
        },
      });
      return () => {
        unsubscribe();
        abortAllInFlight();
      };
    }, [abortAllInFlight]);

    React.useEffect(() => {
      return () => {
        if (spriteResult && spriteResult.url) URL.revokeObjectURL(spriteResult.url);
      };
    }, [spriteResult]);

    React.useEffect(() => {
      return () => {
        if (sfxResult && sfxResult.url) URL.revokeObjectURL(sfxResult.url);
      };
    }, [sfxResult]);

    const handleGenerateDesign = React.useCallback(async () => {
      const prompt = designerPrompt.trim();
      if (!prompt) {
        setDesignerNotice('Describe your game idea, scene, or event-sheet mechanics first.');
        return;
      }

      if (designerAbortRef.current) {
        designerAbortRef.current.abort();
      }
      const controller = new AbortController();
      designerAbortRef.current = controller;
      setIsDesigning(true);
      setDesignerNotice('');
      let hasStartedStreaming = false;

      try {
        const result = await streamGameDesignBlueprint({
          prompt,
          currentProjectSummary: summarizeOpenProject(project),
          signal: controller.signal,
          onDelta: (_delta, fullText) => {
            if (!hasStartedStreaming) {
              hasStartedStreaming = true;
              setParsedBlueprint(null);
            }
            setDesignerOutput(fullText);
          },
        });

        if (result.status === 'completed') {
          setDesignerOutput(result.text);
          setParsedBlueprint(result.blueprint);
        } else if (result.status === 'cancelled') {
          if (result.partialText) {
            setDesignerOutput(result.partialText);
            setParsedBlueprint(parseGameBlueprintFromText(result.partialText, prompt));
          }
          setDesignerNotice('Generation stopped.');
        } else if (result.status === 'connection-required') {
          // Nimi Shell presents contextual Nimi Center guidance; keep UI clean.
          setDesignerNotice('');
        } else {
          setDesignerNotice(result.message || 'Design generation failed.');
        }
      } finally {
        if (designerAbortRef.current === controller) {
          designerAbortRef.current = null;
        }
        setIsDesigning(false);
      }
    }, [designerPrompt, project]);

    const handleStopDesign = React.useCallback(() => {
      if (designerAbortRef.current) {
        designerAbortRef.current.abort();
        designerAbortRef.current = null;
      }
    }, []);

    const getEffectiveBlueprint = React.useCallback((): GameBlueprint => {
      if (parsedBlueprint) return parsedBlueprint;
      return parseGameBlueprintFromText(
        designerOutput,
        designerPrompt || 'Nimi 2D Starter Adventure'
      );
    }, [parsedBlueprint, designerOutput, designerPrompt]);

    const handleCreateStarterGame = React.useCallback(async () => {
      const gd = global.gd;
      if (!gd || !projectHost) {
        setStorageNotice('GDevelop engine is still initializing. Try again in a moment.');
        return;
      }
      setIsCreatingGame(true);
      setStorageNotice('');
      try {
        const blueprint = getEffectiveBlueprint();
        const starterProject = gd.ProjectHelper.createNewGDJSProject();
        populateGdProjectFromBlueprint(gd, starterProject, blueprint);
        await projectHost.openGdProject(starterProject);
        const firstSceneName =
          blueprint.scenes[0] && blueprint.scenes[0].name
            ? blueprint.scenes[0].name
            : 'MainScene';
        if (onOpenLayout) {
          onOpenLayout(firstSceneName, {
            openSceneEditor: true,
            openEventsEditor: true,
            focusWhenOpened: 'scene',
          });
        }
        setStorageNotice(
          `Created "${blueprint.title}" (${blueprint.scenes.length} scene, ${
            blueprint.scenes[0].objects.length
          } objects, ${blueprint.scenes[0].events.length} event rules).`
        );
      } catch (err) {
        setStorageNotice(
          `Unable to create starter project: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
      } finally {
        setIsCreatingGame(false);
      }
    }, [getEffectiveBlueprint, projectHost, onOpenLayout]);

    const handleSaveToNimiPc = React.useCallback(async () => {
      const requestEpoch = sessionEpochRef.current;
      setIsSavingPc(true);
      setStorageNotice('');
      try {
        let projectJson = null;
        let projectName = 'Nimi Starter Game';
        let projectSummary = '';
        let projectGenre = 'GDevelop Project';
        let projectId = undefined;

        if (project) {
          projectJson = serializeToJSObject(project);
          projectName =
            (typeof project.getName === 'function' && project.getName()) ||
            (projectJson.properties && projectJson.properties.name) ||
            'Untitled Game';
          projectSummary =
            (typeof project.getDescription === 'function' && project.getDescription()) ||
            '';
          projectId =
            (typeof project.getProjectUuid === 'function' && project.getProjectUuid()) ||
            undefined;
        } else {
          const blueprint = getEffectiveBlueprint();
          projectJson = buildPortableGDevelopProjectJson(blueprint);
          projectName = blueprint.title;
          projectSummary = blueprint.summary;
          projectGenre = blueprint.genre;
        }

        const result = await saveProjectToNimiPc({
          id: projectId,
          name: projectName,
          genre: projectGenre,
          summary: projectSummary,
          projectJson,
        });

        if (sessionEpochRef.current !== requestEpoch) return;

        if (result.status === 'saved') {
          setStorageNotice(
            `Saved "${result.entry.name}" (${Math.max(
              1,
              Math.round(result.entry.sizeBytes / 1024)
            )} KiB) to Nimi PC.`
          );
          setSavedPcProjects(prev =>
            prev
              ? [result.entry, ...prev.filter(item => item.id !== result.entry.id)]
              : [result.entry]
          );
        } else if (result.status === 'connection-required') {
          setStorageNotice('');
        } else {
          setStorageNotice(result.message || 'Could not save project.');
        }
      } catch (err) {
        if (sessionEpochRef.current === requestEpoch) {
          setStorageNotice(
            `Save failed: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      } finally {
        setIsSavingPc(false);
      }
    }, [project, getEffectiveBlueprint]);

    const handleLoadPcList = React.useCallback(async () => {
      const requestEpoch = sessionEpochRef.current;
      setIsLoadingPcList(true);
      setStorageNotice('');
      try {
        const result = await listProjectsFromNimiPc();
        if (sessionEpochRef.current !== requestEpoch) return;
        if (result.status === 'ok') {
          setSavedPcProjects(result.projects);
          if (result.projects.length === 0) {
            setStorageNotice('No projects saved on Nimi PC yet.');
          }
        } else if (result.status === 'failed') {
          setStorageNotice(result.message);
        }
      } finally {
        setIsLoadingPcList(false);
      }
    }, []);

    const handleOpenPcProject = React.useCallback(
      async (entry: SavedNimiProjectEntry) => {
        if (!projectHost) return;
        const requestEpoch = sessionEpochRef.current;
        setStorageNotice('');
        const loaded = await loadProjectFromNimiPc({ id: entry.id });
        if (sessionEpochRef.current !== requestEpoch) return;
        if (loaded.status === 'ok') {
          try {
            if (loaded.projectJson && loaded.projectJson.nimiBlueprint && global.gd) {
              const gd = global.gd;
              const starterProject = gd.ProjectHelper.createNewGDJSProject();
              populateGdProjectFromBlueprint(
                gd,
                starterProject,
                loaded.projectJson.nimiBlueprint
              );
              await projectHost.openGdProject(starterProject);
            } else {
              await projectHost.openSerializedProjectObject(loaded.projectJson);
            }
            setStorageNotice(`Opened "${loaded.entry.name}" from Nimi PC.`);
          } catch (err) {
            setStorageNotice(
              `Unable to open project: ${
                err instanceof Error ? err.message : String(err)
              }`
            );
          }
        } else if (loaded.status === 'not-found') {
          setStorageNotice('Saved project was not found in Nimi PC storage.');
        } else if (loaded.status === 'failed') {
          setStorageNotice(loaded.message);
        }
      },
      [projectHost]
    );

    const handleGenerateSprite = React.useCallback(async () => {
      const prompt = spritePrompt.trim();
      if (!prompt) {
        setSpriteNotice('Describe the 2D sprite, tileset, or concept art to generate.');
        return;
      }
      if (spriteAbortRef.current) spriteAbortRef.current.abort();
      const controller = new AbortController();
      spriteAbortRef.current = controller;
      setIsGeneratingSprite(true);
      setSpriteNotice('');

      try {
        const result = await generateGameSprite({
          prompt,
          size: spriteSize,
          style: spriteStyle,
          signal: controller.signal,
        });
        if (result.status === 'completed') {
          const url = URL.createObjectURL(
            new Blob([result.bytes], { type: result.mimeType })
          );
          setSpriteResult({
            url,
            bytes: result.bytes,
            mimeType: result.mimeType,
          });
        } else if (result.status === 'cancelled') {
          setSpriteNotice('Sprite generation stopped.');
        } else if (result.status === 'failed') {
          setSpriteNotice(result.message);
        }
      } finally {
        if (spriteAbortRef.current === controller) spriteAbortRef.current = null;
        setIsGeneratingSprite(false);
      }
    }, [spritePrompt, spriteSize, spriteStyle]);

    const handleGenerateSfx = React.useCallback(async () => {
      const prompt = sfxPrompt.trim();
      if (!prompt) {
        setSfxNotice('Describe the sound effect or ambient cue to generate.');
        return;
      }
      if (sfxAbortRef.current) sfxAbortRef.current.abort();
      const controller = new AbortController();
      sfxAbortRef.current = controller;
      setIsGeneratingSfx(true);
      setSfxNotice('');

      try {
        const result = await generateGameSfx({
          prompt,
          durationSeconds: sfxDuration,
          loop: sfxLoop,
          signal: controller.signal,
        });
        if (result.status === 'completed') {
          const url = URL.createObjectURL(
            new Blob([result.bytes], { type: result.mimeType })
          );
          setSfxResult({
            url,
            bytes: result.bytes,
            mimeType: result.mimeType,
          });
        } else if (result.status === 'cancelled') {
          setSfxNotice('Sound generation stopped.');
        } else if (result.status === 'failed') {
          setSfxNotice(result.message);
        }
      } finally {
        if (sfxAbortRef.current === controller) sfxAbortRef.current = null;
        setIsGeneratingSfx(false);
      }
    }, [sfxPrompt, sfxDuration, sfxLoop]);

    const bgDark =
      (theme && theme.paper && theme.paper.backgroundColor && theme.paper.backgroundColor.dark) ||
      '#1d1d26';
    const bgMedium =
      (theme && theme.paper && theme.paper.backgroundColor && theme.paper.backgroundColor.medium) ||
      '#252532';
    const bgLight =
      (theme && theme.paper && theme.paper.backgroundColor && theme.paper.backgroundColor.light) ||
      '#2e2e3e';
    const textPrimary =
      (theme && theme.text && theme.text.color && theme.text.color.primary) || '#f4f4f6';
    const textSecondary =
      (theme && theme.text && theme.text.color && theme.text.color.secondary) || '#a9adc1';
    const borderColor =
      (theme && theme.toolbar && theme.toolbar.separatorColor) || 'rgba(255,255,255,0.12)';
    const accentColor = '#6c63ff';

    const buttonStyle = (primary: boolean, disabled?: boolean) => ({
      padding: '8px 14px',
      borderRadius: 6,
      border: primary ? 'none' : `1px solid ${borderColor}`,
      backgroundColor: primary ? accentColor : bgLight,
      color: primary ? '#ffffff' : textPrimary,
      fontWeight: 600,
      fontSize: 13,
      cursor: disabled ? 'not-allowed' : 'pointer',
      opacity: disabled ? 0.6 : 1,
      display: 'inline-flex',
      alignItems: 'center',
      gap: 6,
    });

    const tabButtonStyle = (selected: boolean) => ({
      padding: '7px 14px',
      borderRadius: 6,
      border: selected ? `1px solid ${accentColor}` : `1px solid transparent`,
      backgroundColor: selected ? 'rgba(108, 99, 255, 0.18)' : 'transparent',
      color: selected ? textPrimary : textSecondary,
      fontWeight: 600,
      fontSize: 13,
      cursor: 'pointer',
    });

    const inputStyle = {
      width: '100%',
      boxSizing: 'border-box',
      borderRadius: 6,
      border: `1px solid ${borderColor}`,
      backgroundColor: bgDark,
      color: textPrimary,
      padding: '10px 12px',
      fontSize: 13,
      fontFamily: 'inherit',
      resize: 'vertical',
    };

    return (
      <div
        data-testid="nimi-game-studio-panel"
        style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          minWidth: 0,
          minHeight: 0,
          backgroundColor: bgDark,
          color: textPrimary,
          overflowY: 'auto',
          padding: 16,
          boxSizing: 'border-box',
        }}
      >
        <div
          style={{
            width: '100%',
            maxWidth: 860,
            margin: '0 auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
          }}
        >
          {/* Studio Header & Tabs */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 10,
              borderBottom: `1px solid ${borderColor}`,
              paddingBottom: 10,
            }}
          >
            <div>
              <div style={{ fontSize: 18, fontWeight: 700 }}>AI Game Studio</div>
              <div style={{ fontSize: 12, color: textSecondary, marginTop: 2 }}>
                Design 2D/3D scenes, event-sheet logic, sprites, and sound effects for GDevelop.
              </div>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                data-testid="nimi-studio-tab-designer"
                style={tabButtonStyle(activeTab === 'designer')}
                onClick={() => setActiveTab('designer')}
              >
                Game Designer
              </button>
              <button
                type="button"
                data-testid="nimi-studio-tab-sprites"
                style={tabButtonStyle(activeTab === 'sprites')}
                onClick={() => setActiveTab('sprites')}
              >
                Sprites
              </button>
              <button
                type="button"
                data-testid="nimi-studio-tab-sfx"
                style={tabButtonStyle(activeTab === 'sfx')}
                onClick={() => setActiveTab('sfx')}
              >
                SFX
              </button>
            </div>
          </div>

          {/* TAB 1: AI Game Designer & Event Architect */}
          {activeTab === 'designer' && (
            <div
              style={{
                backgroundColor: bgMedium,
                border: `1px solid ${borderColor}`,
                borderRadius: 8,
                padding: 14,
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 8,
                }}
              >
                <span style={{ fontWeight: 600, fontSize: 14 }}>
                  AI Game Designer &amp; Event Architect
                </span>
                {/* $FlowFixMe[incompatible-type] Custom element provided by @nimiplatform/app-shell */}
                <nimi-model-pill slot-id="designer" />
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {QUICK_STARTER_PROMPTS.map(item => (
                  <button
                    key={item.label}
                    type="button"
                    style={{
                      padding: '4px 10px',
                      borderRadius: 999,
                      border: `1px solid ${borderColor}`,
                      backgroundColor: bgLight,
                      color: textSecondary,
                      fontSize: 12,
                      cursor: 'pointer',
                    }}
                    onClick={() => setDesignerPrompt(item.prompt)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <textarea
                data-testid="nimi-designer-prompt"
                rows={4}
                style={inputStyle}
                value={designerPrompt}
                onChange={e => setDesignerPrompt(e.target.value)}
                placeholder="Describe your 2D/3D game concept, scene layout, player controls, or branching dialogue story..."
              />

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                <button
                  type="button"
                  data-testid="nimi-designer-generate-btn"
                  disabled={isDesigning}
                  style={buttonStyle(true, isDesigning)}
                  onClick={handleGenerateDesign}
                >
                  {isDesigning ? 'Generating Blueprint...' : 'Generate Design & Blueprint'}
                </button>
                {isDesigning && (
                  <button
                    type="button"
                    data-testid="nimi-designer-cancel-btn"
                    style={buttonStyle(false, false)}
                    onClick={handleStopDesign}
                  >
                    Stop
                  </button>
                )}
                <button
                  type="button"
                  data-testid="nimi-create-starter-game-btn"
                  disabled={isCreatingGame}
                  style={buttonStyle(false, isCreatingGame)}
                  onClick={handleCreateStarterGame}
                >
                  {isCreatingGame ? 'Creating Project...' : 'Create Starter Game'}
                </button>
                <button
                  type="button"
                  data-testid="nimi-pc-save-project-btn"
                  disabled={isSavingPc}
                  style={buttonStyle(false, isSavingPc)}
                  onClick={handleSaveToNimiPc}
                >
                  {isSavingPc ? 'Saving...' : 'Save Project to Nimi PC'}
                </button>
                <button
                  type="button"
                  data-testid="nimi-pc-load-list-btn"
                  disabled={isLoadingPcList}
                  style={buttonStyle(false, isLoadingPcList)}
                  onClick={handleLoadPcList}
                >
                  {isLoadingPcList ? 'Loading...' : 'Open Saved Projects'}
                </button>
              </div>

              {designerNotice ? (
                <div style={{ fontSize: 12, color: textSecondary }}>{designerNotice}</div>
              ) : null}
              {storageNotice ? (
                <div
                  data-testid="nimi-storage-feedback"
                  style={{ fontSize: 12, color: textPrimary }}
                >
                  {storageNotice}
                </div>
              ) : null}

              <pre
                data-testid="nimi-designer-output"
                style={{
                  margin: 0,
                  minHeight: 160,
                  maxHeight: 380,
                  overflowY: 'auto',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  padding: 12,
                  borderRadius: 6,
                  border: `1px solid ${borderColor}`,
                  backgroundColor: bgDark,
                  color: designerOutput ? textPrimary : textSecondary,
                  fontSize: 12.5,
                  lineHeight: 1.5,
                  fontFamily:
                    'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                }}
              >
                {designerOutput ||
                  'Generated game design brief, scene object list, GDevelop event-sheet logic, and starter JSON blueprint will stream here.'}
              </pre>

              {parsedBlueprint && (
                <div
                  style={{
                    fontSize: 12,
                    color: textSecondary,
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: 12,
                  }}
                >
                  <span>
                    <strong>Title:</strong> {parsedBlueprint.title}
                  </span>
                  <span>
                    <strong>Genre:</strong> {parsedBlueprint.genre}
                  </span>
                  <span>
                    <strong>Scenes:</strong> {parsedBlueprint.scenes.map(s => s.name).join(', ')}
                  </span>
                </div>
              )}

              {Array.isArray(savedPcProjects) && savedPcProjects.length > 0 && (
                <div
                  data-testid="nimi-pc-projects-list"
                  style={{
                    borderTop: `1px solid ${borderColor}`,
                    paddingTop: 10,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div style={{ fontSize: 12, fontWeight: 600, color: textSecondary }}>
                    Saved GDevelop Projects
                  </div>
                  {savedPcProjects.map(item => (
                    <div
                      key={item.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '8px 10px',
                        borderRadius: 6,
                        backgroundColor: bgDark,
                        border: `1px solid ${borderColor}`,
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 13, fontWeight: 600 }}>{item.name}</div>
                        <div style={{ fontSize: 11, color: textSecondary }}>
                          {item.sceneCount} scene(s) •{' '}
                          {Math.max(1, Math.round(item.sizeBytes / 1024))} KiB •{' '}
                          {new Date(item.updatedAt).toLocaleString()}
                        </div>
                      </div>
                      <button
                        type="button"
                        style={buttonStyle(false, false)}
                        onClick={() => handleOpenPcProject(item)}
                      >
                        Open
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB 2: AI 2D Sprite & Concept Artist */}
          {activeTab === 'sprites' && (
            <div
              style={{
                backgroundColor: bgMedium,
                border: `1px solid ${borderColor}`,
                borderRadius: 8,
                padding: 14,
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 8,
                }}
              >
                <span style={{ fontWeight: 600, fontSize: 14 }}>
                  AI 2D Sprite &amp; Concept Artist
                </span>
                {/* $FlowFixMe[incompatible-type] Custom element provided by @nimiplatform/app-shell */}
                <nimi-model-pill slot-id="sprites" />
              </div>

              <textarea
                data-testid="nimi-sprite-prompt"
                rows={3}
                style={inputStyle}
                value={spritePrompt}
                onChange={e => setSpritePrompt(e.target.value)}
                placeholder="e.g. 2D pixel-art clockwork knight character sprite on transparent background, crisp edges, side view..."
              />

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                <select
                  value={spriteSize}
                  onChange={e => setSpriteSize(e.target.value)}
                  style={{ ...inputStyle, width: 'auto' }}
                >
                  <option value="512x512">512×512</option>
                  <option value="1024x1024">1024×1024</option>
                </select>
                <select
                  value={spriteStyle}
                  onChange={e => setSpriteStyle(e.target.value)}
                  style={{ ...inputStyle, width: 'auto' }}
                >
                  <option value="pixel-art">Pixel Art</option>
                  <option value="hand-painted">Hand-Painted 2D</option>
                  <option value="isometric-tile">Isometric Tile</option>
                  <option value="concept-art">Environment Concept</option>
                </select>
                <button
                  type="button"
                  data-testid="nimi-sprite-generate-btn"
                  disabled={isGeneratingSprite}
                  style={buttonStyle(true, isGeneratingSprite)}
                  onClick={handleGenerateSprite}
                >
                  {isGeneratingSprite ? 'Generating Sprite...' : 'Generate Sprite'}
                </button>
                {isGeneratingSprite && (
                  <button
                    type="button"
                    style={buttonStyle(false, false)}
                    onClick={() => spriteAbortRef.current && spriteAbortRef.current.abort()}
                  >
                    Stop
                  </button>
                )}
              </div>

              {spriteNotice ? (
                <div style={{ fontSize: 12, color: textSecondary }}>{spriteNotice}</div>
              ) : null}

              {spriteResult && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <img
                    src={spriteResult.url}
                    alt="Generated game sprite"
                    style={{
                      maxWidth: '100%',
                      maxHeight: 360,
                      objectFit: 'contain',
                      borderRadius: 6,
                      border: `1px solid ${borderColor}`,
                      backgroundColor: bgDark,
                    }}
                  />
                  <div>
                    <button
                      type="button"
                      style={buttonStyle(false, false)}
                      onClick={() =>
                        downloadBlobBytes(
                          spriteResult.bytes,
                          spriteResult.mimeType,
                          'gdevelop-sprite.png'
                        )
                      }
                    >
                      Download Sprite PNG
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: AI Game Sound Designer */}
          {activeTab === 'sfx' && (
            <div
              style={{
                backgroundColor: bgMedium,
                border: `1px solid ${borderColor}`,
                borderRadius: 8,
                padding: 14,
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 8,
                }}
              >
                <span style={{ fontWeight: 600, fontSize: 14 }}>
                  AI Game Sound Designer
                </span>
                {/* $FlowFixMe[incompatible-type] Custom element provided by @nimiplatform/app-shell */}
                <nimi-model-pill slot-id="sfx" />
              </div>

              <textarea
                data-testid="nimi-sfx-prompt"
                rows={3}
                style={inputStyle}
                value={sfxPrompt}
                onChange={e => setSfxPrompt(e.target.value)}
                placeholder="e.g. Retro 8-bit coin pickup chime with bright crystalline sparkle..."
              />

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
                <label style={{ fontSize: 12, color: textSecondary, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  Duration (s):
                  <input
                    type="number"
                    min={0.5}
                    max={15}
                    step={0.5}
                    value={sfxDuration}
                    onChange={e => setSfxDuration(Number(e.target.value) || 2.5)}
                    style={{ ...inputStyle, width: 72, padding: '6px 8px' }}
                  />
                </label>
                <label style={{ fontSize: 12, color: textSecondary, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <input
                    type="checkbox"
                    checked={sfxLoop}
                    onChange={e => setSfxLoop(e.target.checked)}
                  />
                  Loopable
                </label>
                <button
                  type="button"
                  data-testid="nimi-sfx-generate-btn"
                  disabled={isGeneratingSfx}
                  style={buttonStyle(true, isGeneratingSfx)}
                  onClick={handleGenerateSfx}
                >
                  {isGeneratingSfx ? 'Generating Sound...' : 'Generate Sound Effect'}
                </button>
                {isGeneratingSfx && (
                  <button
                    type="button"
                    style={buttonStyle(false, false)}
                    onClick={() => sfxAbortRef.current && sfxAbortRef.current.abort()}
                  >
                    Stop
                  </button>
                )}
              </div>

              {sfxNotice ? (
                <div style={{ fontSize: 12, color: textSecondary }}>{sfxNotice}</div>
              ) : null}

              {sfxResult && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <audio controls src={sfxResult.url} style={{ width: '100%' }} />
                  <div>
                    <button
                      type="button"
                      style={buttonStyle(false, false)}
                      onClick={() =>
                        downloadBlobBytes(
                          sfxResult.bytes,
                          sfxResult.mimeType,
                          'gdevelop-sfx.wav'
                        )
                      }
                    >
                      Download Sound Effect
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }
);

export default NimiGameStudioPanel;
