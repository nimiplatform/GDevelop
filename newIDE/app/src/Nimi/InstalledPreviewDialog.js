// @flow
import * as React from 'react';
import { type I18n } from '@lingui/core';
import { Trans } from '@lingui/macro';
import Dialog from '../UI/Dialog';
import FlatButton from '../UI/FlatButton';
import Text from '../UI/Text';
import { selectMessageByLocale } from '../Utils/i18n/MessageByLocale';

export default function InstalledPreviewDialog({
  i18n,
  onClose,
}: {|
  i18n: I18n,
  onClose: () => void,
|}): React.Node {
  return (
    <Dialog
      open
      maxWidth="xs"
      title={selectMessageByLocale(i18n, {
        en: 'Preview in a browser',
        zh: '在浏览器中预览',
      })}
      onRequestClose={onClose}
      actions={[
        <FlatButton
          key="close"
          label={<Trans>Close</Trans>}
          onClick={onClose}
        />,
      ]}
    >
      <Text>
        {selectMessageByLocale(i18n, {
          en: 'You can edit 2D scenes and events in Nimi Home. To run a preview, use the web editor.',
          zh: '在 Nimi Home 中可以编辑 2D 场景和事件。运行游戏预览需要使用网页版。',
        })}
      </Text>
      <Text>
        {selectMessageByLocale(i18n, {
          en: 'Save your project separately. Opening the web editor does not upload or transfer this project.',
          zh: '请单独保存当前项目。打开网页版不会上传或转移项目。',
        })}
      </Text>
      <Text>
        <a
          href="https://gdevelop.nimi.xyz/"
          target="_blank"
          rel="noopener noreferrer"
          style={{ color: 'inherit', textDecoration: 'underline' }}
        >
          {selectMessageByLocale(i18n, {
            en: 'Open GDevelop on the web',
            zh: '打开 GDevelop 网页版',
          })}
        </a>
      </Text>
    </Dialog>
  );
}
