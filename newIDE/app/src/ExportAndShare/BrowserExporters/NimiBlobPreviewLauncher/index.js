// @flow
import * as React from 'react';
import BrowserPreviewErrorDialog from '../BrowserPreview/BrowserPreviewErrorDialog';
import BrowserBlobFileSystem from './BrowserBlobFileSystem';
import { getNimiShell } from '@nimiplatform/app-shell';
import { hostedAssetRoot } from '../../../Utils/EditorAssetPath';
import { buildHostedPreview, showHostedPreview } from './HostedPreview';
import { findGDJS } from '../../../GameEngineFinder/BrowserS3GDJSFinder';
import assignIn from 'lodash/assignIn';
import {
  type PreviewOptions,
  type PreparePreviewWindowsOptions,
  type PreviewLauncherProps,
} from '../../PreviewLauncher.flow';
import {
  browserPreviewDebuggerServer,
  registerNewPreviewWindow,
  getExistingPreviewWindowForDebuggerId,
} from '../BrowserPreview/BrowserPreviewDebuggerServer';
import Window from '../../../Utils/Window';
import { getGDevelopResourceJwtToken } from '../../../Utils/GDevelopServices/Project';
import { isNativeMobileApp } from '../../../Utils/Platform';
import { getIDEVersionWithHash } from '../../../Version';
import { setEmbeddedGameFramePreviewLocation } from '../../../EmbeddedGame/EmbeddedGameFrame';
import { setGameplayTestFramePreviewLocation } from '../../../GameplayTests/GameplayTestFrame';
import { immediatelyOpenNewPreviewWindow } from '../BrowserPreview/BrowserPreviewWindow';

const gd: libGDevelop = global.gd;

let nextPreviewId = 1;

const prepareExporter = async ({
  isForInGameEdition,
  isForGameplayTest,
}: {|
  isForInGameEdition: boolean,
  isForGameplayTest: boolean,
|}): Promise<{|
  outputDir: string,
  exporter: gdjsExporter,
  browserBlobFileSystem: any,
|}> => {
  const { gdjsRoot, filesContent } = await findGDJS('preview');
  console.info('[NimiBlobPreviewLauncher] GDJS found in', gdjsRoot);

  const outputDir = `/nimi-preview/${
    isForGameplayTest
      ? 'gameplay-test-preview'
      : isForInGameEdition
      ? 'in-game-editor-preview'
      : 'preview'
  }`;

  const browserBlobFileSystem = new BrowserBlobFileSystem({
    filesContent,
    outputDir,
  });
  const fileSystem = assignIn(
    new gd.AbstractFileSystemJS(),
    browserBlobFileSystem
  );
  const exporter = new gd.Exporter(fileSystem, gdjsRoot);
  exporter.setCodeOutputDirectory(outputDir);

  return {
    exporter,
    outputDir,
    browserBlobFileSystem,
  };
};

type State = {|
  error: ?Error,
|};

export default class NimiBlobPreviewLauncher extends React.Component<
  PreviewLauncherProps,
  State
> {
  canDoNetworkPreview = (): any => false;
  _activeBlobUrls: Array<string> = [];
  _hostedWindows: Set<WindowProxy> = new Set();

  // $FlowFixMe[missing-local-annot]
  state = {
    error: null,
  };

  _revokeTrackedBlobUrls = () => {
    if (typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') {
      this._activeBlobUrls = [];
      return;
    }
    this._activeBlobUrls.forEach(url => {
      try {
        URL.revokeObjectURL(url);
      } catch (e) {}
    });
    this._activeBlobUrls = [];
  };

  componentWillUnmount() {
    this._closeHostedPreviews();
    this._revokeTrackedBlobUrls();
  }

  _closeHostedPreviews = () => {
    this._hostedWindows.forEach(popup => popup.close());
    this._hostedWindows.clear();
  };

  closeAllPreviews = () => {
    this._closeHostedPreviews();
    browserPreviewDebuggerServer.closeAllConnections();
    this._revokeTrackedBlobUrls();
  };

  immediatelyPreparePreviewWindows = (
    options: PreparePreviewWindowsOptions
  ): any => {
    const debuggerIds = options.isForInGameEdition
      ? this.getPreviewDebuggerServer().getExistingEmbeddedGameFrameDebuggerIds()
      : this.getPreviewDebuggerServer().getExistingPreviewDebuggerIds();
    const shouldHotReload = options.hotReload && !!debuggerIds.length;

    const previewWindows =
      shouldHotReload || options.isForInGameEdition
        ? []
        : Array.from({ length: options.numberOfWindows }, () => {
            try {
              return immediatelyOpenNewPreviewWindow(options.project);
            } catch (error) {
              console.error(
                '[NimiBlobPreviewLauncher] Unable to open a new preview window - this window will be ignored:',
                error
              );
              return null;
            }
          }).filter(Boolean);

    return previewWindows;
  };

  launchPreview = async (previewOptions: PreviewOptions): Promise<any> => {
    const {
      project,
      sceneName,
      externalLayoutName,
      eventsBasedObjectType,
      eventsBasedObjectVariantName,
      previewWindows,
    } = previewOptions;
    const previewStartTime = Date.now();
    this.setState({
      error: null,
    });

    const previewId = nextPreviewId++;
    console.log(
      `[NimiBlobPreviewLauncher] Launching preview #${previewId} with options:`,
      previewOptions
    );

    const debuggerIds = previewOptions.isForInGameEdition
      ? this.getPreviewDebuggerServer().getExistingEmbeddedGameFrameDebuggerIds()
      : this.getPreviewDebuggerServer().getExistingPreviewDebuggerIds();
    const shouldHotReload =
      previewOptions.hotReload &&
      !previewOptions.isForGameplayTest &&
      !!debuggerIds.length;

    if (!hostedAssetRoot) {
      try {
        await this.getPreviewDebuggerServer().startServer({
          origin: window.location.origin,
        });
      } catch (err) {
        console.error(
          '[NimiBlobPreviewLauncher] Unable to start the Debugger Server for the preview:',
          err
        );
      }
    }

    try {
      if (hostedAssetRoot && previewOptions.isForGameplayTest) {
        throw new Error('Gameplay tests require a live connection to the game. Use GDevelop for desktop.');
      }
      if (hostedAssetRoot && (!previewWindows || !previewWindows.length)) {
        throw new Error('Allow pop-ups to open a game preview.');
      }
      const {
        exporter,
        outputDir,
        browserBlobFileSystem,
      } = await prepareExporter({
        isForInGameEdition: previewOptions.isForInGameEdition,
        isForGameplayTest: !!previewOptions.isForGameplayTest,
      });

      const previewExportOptions = new gd.PreviewExportOptions(
        project,
        outputDir
      );
      previewExportOptions.setLayoutName(sceneName);
      previewExportOptions.setIsDevelopmentEnvironment(Window.isDev());
      previewExportOptions.setIsInGameEdition(
        previewOptions.isForInGameEdition
      );
      previewExportOptions.setEditorId(previewOptions.editorId || '');
      if (externalLayoutName) {
        previewExportOptions.setExternalLayoutName(externalLayoutName);
      }
      if (eventsBasedObjectType) {
        previewExportOptions.setEventsBasedObjectType(eventsBasedObjectType);
        previewExportOptions.setEventsBasedObjectVariantName(
          eventsBasedObjectVariantName || ''
        );
      }

      if (!hostedAssetRoot) previewExportOptions.useWindowMessageDebuggerClient();

      const includeFileHashs = this.props.getIncludeFileHashs();
      for (const includeFile in includeFileHashs) {
        const hash = includeFileHashs[includeFile];
        previewExportOptions.setIncludeFileHash(includeFile, hash);
      }

      if (shouldHotReload) {
        previewExportOptions.setShouldClearExportFolder(
          previewOptions.shouldHardReload
        );
        previewExportOptions.setShouldReloadProjectData(false);
        previewExportOptions.setShouldReloadLibraries(
          previewOptions.shouldReloadLibraries ||
            previewOptions.shouldGenerateScenesEventsCode
        );
        previewExportOptions.setShouldGenerateScenesEventsCode(
          previewOptions.shouldGenerateScenesEventsCode
        );
      }

      previewExportOptions.setFullLoadingScreen(
        previewOptions.fullLoadingScreen
      );
      previewExportOptions.setNativeMobileApp(isNativeMobileApp());
      previewExportOptions.setGDevelopVersionWithHash(getIDEVersionWithHash());
      previewExportOptions.setCrashReportUploadLevel(
        this.props.crashReportUploadLevel
      );
      previewExportOptions.setPreviewContext('preview');
      previewExportOptions.setProjectTemplateSlug(project.getTemplateSlug());

      if (previewOptions.inAppTutorialMessageInPreview) {
        previewExportOptions.setInAppTutorialMessageInPreview(
          previewOptions.inAppTutorialMessageInPreview,
          previewOptions.inAppTutorialMessagePositionInPreview
        );
      }
      if (previewOptions.fallbackAuthor) {
        previewExportOptions.setFallbackAuthor(
          previewOptions.fallbackAuthor.id,
          previewOptions.fallbackAuthor.username
        );
      }
      if (previewOptions.authenticatedPlayer) {
        previewExportOptions.setAuthenticatedPlayer(
          previewOptions.authenticatedPlayer.playerId,
          previewOptions.authenticatedPlayer.playerUsername,
          previewOptions.authenticatedPlayer.playerToken
        );
      }
      if (
        previewOptions.captureOptions &&
        previewOptions.captureOptions.screenshots
      ) {
        previewOptions.captureOptions.screenshots.forEach(screenshot => {
          previewExportOptions.addScreenshotCapture(
            screenshot.delayTimeInSeconds,
            screenshot.signedUrl,
            screenshot.publicUrl
          );
        });
      }
      if (
        previewOptions.captureOptions &&
        previewOptions.captureOptions.previewVideo
      ) {
        previewExportOptions.setPreviewVideoCapture(
          previewOptions.captureOptions.previewVideo.signedUrl,
          previewOptions.captureOptions.previewVideo.publicUrl,
          previewOptions.captureOptions.previewVideo.isRecordedByUser
        );
      }
      const editorCameraState = previewOptions.editorCameraState;
      if (editorCameraState) {
        previewExportOptions.setEditorCameraState3D(
          editorCameraState.camera3D.cameraMode,
          editorCameraState.camera3D.positionX,
          editorCameraState.camera3D.positionY,
          editorCameraState.camera3D.positionZ,
          editorCameraState.camera3D.rotationAngle,
          editorCameraState.camera3D.elevationAngle,
          editorCameraState.camera3D.distance
        );
        previewExportOptions.setEditorCameraState2D(
          editorCameraState.camera2D.centerX,
          editorCameraState.camera2D.centerY,
          editorCameraState.camera2D.zoom
        );
      }
      if (previewOptions.inGameEditorSettings) {
        previewExportOptions.setInGameEditorSettingsJson(
          JSON.stringify(previewOptions.inGameEditorSettings)
        );
      }

      const gdevelopResourceToken = !hostedAssetRoot && getGDevelopResourceJwtToken();
      if (gdevelopResourceToken) {
        previewExportOptions.setGDevelopResourceToken(gdevelopResourceToken);
      }

      exporter.exportProjectForPixiPreview(previewExportOptions);

      if (hostedAssetRoot && previewWindows) {
        previewExportOptions.delete();
        exporter.delete();
        const html = await buildHostedPreview(
          browserBlobFileSystem.getWrittenFiles(),
          window.location.origin + hostedAssetRoot + '/GDJS/Runtime/'
        );
        const sandboxUrl = getNimiShell()?.bootstrap.previewSandboxUrl;
        await Promise.all(
          previewWindows.map(popup => showHostedPreview(popup, sandboxUrl, html))
        );
        this._hostedWindows.forEach(popup => {
          if (popup.closed) this._hostedWindows.delete(popup);
        });
        previewWindows.forEach(popup => this._hostedWindows.add(popup));
        return;
      }

      const {
        previewIndexHtmlUrl,
        blobUrlsByKey,
        createdUrls,
      } = browserBlobFileSystem.buildPreviewBundle();
      this._activeBlobUrls.push(...createdUrls);

      if (previewOptions.isForInGameEdition && previewIndexHtmlUrl) {
        setEmbeddedGameFramePreviewLocation({
          previewIndexHtmlLocation: previewIndexHtmlUrl,
        });
      }

      if (previewOptions.isForGameplayTest) {
        if (!previewIndexHtmlUrl) {
          throw new Error('Preview export did not produce an index.html file.');
        }
        setGameplayTestFramePreviewLocation({
          previewIndexHtmlLocation: previewIndexHtmlUrl,
          gameResolution: {
            width: project.getGameResolutionWidth(),
            height: project.getGameResolutionHeight(),
          },
        });
      } else if (shouldHotReload) {
        const projectDataElement = new gd.SerializerElement();
        exporter.serializeProjectData(
          project,
          previewExportOptions,
          projectDataElement
        );
        const projectData = JSON.parse(
          gd.Serializer.toJSON(projectDataElement)
        );
        projectDataElement.delete();

        const runtimeGameOptionsElement = new gd.SerializerElement();
        exporter.serializeRuntimeGameOptions(
          previewExportOptions,
          runtimeGameOptionsElement
        );
        const rawRuntimeGameOptions = JSON.parse(
          gd.Serializer.toJSON(runtimeGameOptionsElement)
        );
        runtimeGameOptionsElement.delete();

        const runtimeGameOptions = browserBlobFileSystem.rewriteRuntimeGameOptions(
          rawRuntimeGameOptions,
          blobUrlsByKey
        );

        if (previewOptions.shouldHardReload && previewIndexHtmlUrl) {
          if (previewOptions.isForInGameEdition) {
            setEmbeddedGameFramePreviewLocation({
              previewIndexHtmlLocation: previewIndexHtmlUrl,
            });
          } else {
            debuggerIds.forEach(debuggerId => {
              const previewWindow = getExistingPreviewWindowForDebuggerId(
                debuggerId
              );
              if (previewWindow && !previewWindow.closed) {
                previewWindow.location = previewIndexHtmlUrl;
              }
            });
          }
        } else {
          debuggerIds.forEach(debuggerId => {
            this.getPreviewDebuggerServer().sendMessage(debuggerId, {
              command: 'hotReload',
              payload: {
                shouldReloadResources: previewOptions.shouldReloadResources,
                projectData,
                runtimeGameOptions,
              },
            });
          });
        }

        debuggerIds.forEach(debuggerId => {
          const previewWindow = getExistingPreviewWindowForDebuggerId(
            debuggerId
          );
          if (previewWindow && !previewWindow.closed) {
            try {
              previewWindow.focus();
            } catch (e) {}
          }
        });
      } else if (previewWindows) {
        if (!previewIndexHtmlUrl) {
          throw new Error('Preview export did not produce an index.html file.');
        }
        previewWindows.forEach((previewWindow: WindowProxy) => {
          previewWindow.location = previewIndexHtmlUrl;
          try {
            previewWindow.focus();
          } catch (e) {}

          const debuggerId = registerNewPreviewWindow(previewWindow);
          browserPreviewDebuggerServer.registerCallbacks({
            onErrorReceived: () => {},
            onServerStateChanged: () => {},
            onConnectionClosed: async ({ id }) => {
              if (id !== debuggerId) return;
              if (previewOptions.captureOptions) {
                await this.props.onCaptureFinished(
                  previewOptions.captureOptions
                );
              }
            },
            onConnectionOpened: () => {},
            onConnectionErrored: () => {},
            onHandleParsedMessage: () => {},
          });
        });
      } else if (!previewOptions.isForInGameEdition) {
        throw new Error(
          'Internal error: no preview windows to open and no hot reload to trigger.'
        );
      }

      previewExportOptions.delete();
      exporter.delete();

      console.log(
        `[NimiBlobPreviewLauncher] Preview ${previewId} launched locally in ${Math.ceil(
          Date.now() - previewStartTime
        )}ms.`
      );
    } catch (error) {
      if (hostedAssetRoot && previewWindows) {
        previewWindows.forEach(popup => popup.close());
      }
      console.error(
        `[NimiBlobPreviewLauncher] Error launching preview ${previewId}:`,
        error
      );
      this.setState({
        error,
      });
      if (previewOptions.isForGameplayTest) throw error;
    }
  };

  getPreviewDebuggerServer(): any {
    return browserPreviewDebuggerServer;
  }

  render(): any {
    const { error } = this.state;

    if (error) {
      return (
        <BrowserPreviewErrorDialog
          error={error}
          onClose={() =>
            this.setState({
              error: null,
            })
          }
        />
      );
    }

    return null;
  }
}
