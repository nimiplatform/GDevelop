# GDevelop

GDevelop is an open-source, no-code 2D/3D game and interactive story creation studio powered by visual scene editors, object behaviors, and GDevelop event sheets.

## What You Can Do Right Away

- **Start a project** without signing in. Arrange objects in a 2D scene, add events and click Preview to run the game in a separate window.
- **In the browser**, previews run in isolation with a size limit. They cannot use network services or save game progress. Use the desktop app for live 3D editing, debugging and recording.
- **Design games with AI Game Studio**: Open **AI Game Studio** from the top titlebar to stream structured game design briefs, scene object lists, GDevelop event-sheet blueprints, dialogue trees, and ready-to-open starter GDevelop projects using your configured Nimi AI models.
- **Generate optional game art and SFX**: Use the optional **Sprites** (`image.generate`) and **SFX** (`audio.sound_effect.generate`) tabs inside AI Game Studio to create 2D character concepts, tiles, backgrounds, and game sound effects, and download them for your project.
- **Save and restore projects on your Nimi PC**: Save your active GDevelop project or AI starter blueprint to Nimi Runtime managed storage (`gdevelop/v1/projects.json`, with large project JSON files stored as binary assets) and reopen it later from the Studio panel.

## Setup and AI Models

No account is required to launch the editor and work locally. When you trigger an AI generation or Nimi PC storage action, Nimi opens Nimi Center on demand if you are not yet connected or if the required model slot is not configured:

- **AI Game Designer & Event Architect** (`designer`, `text.generate`, required for text blueprints and starter game generation)
- **AI 2D Sprite & Concept Artist** (`sprites`, `image.generate`, optional)
- **AI Game Sound Designer** (`sfx`, `audio.sound_effect.generate`, optional)

## Data Handling and Limits

- Editor preferences and local downloads stay in your browser or on your device.
- Projects explicitly saved with **Save Project to Nimi PC** are stored in your connected Nimi PC Runtime app storage (JSON index under `gdevelop/v1/projects.json`; projects larger than 200 KiB are stored under `gdevelop/v1/blobs/`).
- Upstream GDevelop Cloud analytics and Service Worker caching are disabled in this Nimi build. Online GDevelop Cloud services (such as remote store downloads or cloud builds) remain optional upstream services and require separate external connectivity if used.

## Support and Source

- Source repository: https://github.com/nimiplatform/GDevelop
- Upstream project: https://github.com/4ian/GDevelop
- Issue tracker: https://github.com/nimiplatform/GDevelop/issues
