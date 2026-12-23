// @flow
import * as React from 'react';
import renderer from 'react-test-renderer';
import { I18n, I18nProvider } from '@lingui/react';
import InstalledPreviewDialog from './InstalledPreviewDialog';
import FlatButton from '../UI/FlatButton';

// The portal requires a browser. Keep the dialog content and actions.
jest.mock('../UI/Dialog', () => ({ children, actions }) => [children, actions]);

it.each([
  ['en', 'Save your project separately'],
  ['zh-CN', '请单独保存当前项目'],
])('offers a manual web link and keeps the project separate (%s)', (language, notice) => {
  const onClose = jest.fn();
  const view = renderer.create(
    <I18nProvider language={language} catalogs={{ [language]: { messages: {} } }}>
      <I18n>
        {({ i18n }) => <InstalledPreviewDialog i18n={i18n} onClose={onClose} />}
      </I18n>
    </I18nProvider>
  );
  expect(JSON.stringify(view.toJSON())).toContain(notice);
  const link = view.root.findByType('a');
  expect(link.props.href).toBe('https://gdevelop.nimi.xyz/');
  expect(link.props.target).toBe('_blank');
  expect(link.props.rel).toBe('noopener noreferrer');
  expect(link.props.onClick).toBeUndefined();
  expect(onClose).not.toHaveBeenCalled();
  view.root.findByType(FlatButton).props.onClick();
  expect(onClose).toHaveBeenCalledTimes(1);
  view.unmount();
});
