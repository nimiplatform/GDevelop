const originalPublicUrl = process.env.PUBLIC_URL;
afterEach(() => {
  if (originalPublicUrl === undefined) delete process.env.PUBLIC_URL;
  else process.env.PUBLIC_URL = originalPublicUrl;
});

test.each([
  ['/_releases/5.6.290', false],
  ['.', true],
])('View debugger action with PUBLIC_URL=%s', (publicUrl, enabled) => {
  process.env.PUBLIC_URL = publicUrl;
  jest.isolateModules(() => {
    const {
      buildMainMenuDeclarativeTemplate,
      adaptFromDeclarativeTemplate,
    } = require('./MainMenu');
    const onOpenDebugger = jest.fn();
    const menu = adaptFromDeclarativeTemplate(
      buildMainMenuDeclarativeTemplate({
        i18n: { _: message => message.id },
        project: {},
        recentProjectFiles: [],
        shortcutMap: require('../KeyboardShortcuts/DefaultShortcuts').default,
        isApplicationTopLevelMenu: false,
      }),
      { onOpenDebugger }
    );
    const view = menu.find(item => item.label === 'View');
    const action = view.submenu.find(item => item.label?.includes('Debugger'));
    expect(action.enabled).toBe(enabled);
    if (enabled) {
      expect(action.label).toBe('Open Debugger');
      action.click();
      expect(onOpenDebugger).toHaveBeenCalledTimes(1);
    } else {
      expect(action.label).toBe('Debugger (desktop only)');
      expect(action.click).toBeUndefined();
    }
  });
});
