import Clutter from 'gi://Clutter';
import St from 'gi://St';

import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';

import {Kind} from './detector.js';

export class UninstallDialog {
  constructor(appName, pkg, onConfirm, options = {}) {
    this._appName = appName;
    this._pkg = pkg;
    this._onConfirm = onConfirm;
    this._options = options;
  }

  open() {
    if (this._pkg?.kind === Kind.PROTECTED) {
      this._openWarning();
      return;
    }

    const dialog = new ModalDialog.ModalDialog({
      styleClass: 'appgrid-uninstaller-dialog',
    });
    const content = new St.BoxLayout({
      vertical: true,
      style_class: 'appgrid-uninstaller-content',
    });

    const title = new St.Label({
      text: this._format(this._t(this._isStaleWine()
        ? 'Remove the menu entry for "%s"?'
        : 'Uninstall "%s"?'), this._appName),
      style_class: 'appgrid-uninstaller-title',
    });
    this._wrap(title);
    content.add_child(title);

    const detail = new St.Label({
      text: this._detailText(),
      style_class: 'appgrid-uninstaller-detail',
    });
    this._wrap(detail);
    content.add_child(detail);

    let deleteData = false;
    const dataLabel = this._dataLabel();
    if (dataLabel) {
      const toggle = new St.Button({
        label: '☐ ' + dataLabel,
        style_class: 'button appgrid-uninstaller-toggle',
      });
      toggle.connect('clicked', () => {
        deleteData = !deleteData;
        const label = (deleteData ? '☑ ' : '☐ ') + dataLabel;
        if (typeof toggle.set_label === 'function')
          toggle.set_label(label);
        else
          toggle.label = label;
      });
      content.add_child(toggle);
    }

    dialog.contentLayout.add_child(content);

    dialog.addButton({
      label: this._t('Cancel'),
      action: () => dialog.close(),
      key: Clutter.KEY_Escape,
    });
    dialog.addButton({
      label: this._t(this._isStaleWine() ? 'Remove menu entry' : 'Uninstall'),
      action: () => {
        dialog.close();
        this._onConfirm({deleteData});
      },
      key: Clutter.KEY_Return,
      default: true,
    });

    dialog.open();
  }

  _openWarning() {
    const dialog = new ModalDialog.ModalDialog({
      styleClass: 'appgrid-uninstaller-dialog',
    });
    const content = new St.BoxLayout({
      vertical: true,
      style_class: 'appgrid-uninstaller-content',
    });
    const title = new St.Label({
      text: this._format(this._t('Cannot uninstall "%s"'), this._appName),
      style_class: 'appgrid-uninstaller-title',
    });
    this._wrap(title);
    const detail = new St.Label({
      text: this._pkg?.detail ?? this._t('This is a core system application.'),
      style_class: 'appgrid-uninstaller-detail',
    });
    this._wrap(detail);
    content.add_child(title);
    content.add_child(detail);
    dialog.contentLayout.add_child(content);
    dialog.addButton({
      label: this._t('OK'),
      action: () => dialog.close(),
      key: Clutter.KEY_Return,
      default: true,
    });
    dialog.open();
  }

  _isStaleWine() {
    return this._pkg?.kind === Kind.WINE && !!this._pkg.staleWine;
  }

  _detailText() {
    const pkg = this._pkg;
    const lines = [];
    if (pkg.source)
      lines.push(pkg.source);
    if (pkg.id)
      lines.push(this._t('Package') + ': ' + pkg.id);
    if (pkg.version)
      lines.push(this._t('Version') + ': ' + pkg.version);
    if (pkg.installedSize)
      lines.push(this._t('Installed size') + ': ' + pkg.installedSize);

    if (pkg.kind === Kind.LAUNCHER || pkg.kind === Kind.WEBAPP ||
        (pkg.kind === Kind.UNKNOWN && pkg.canRemoveLauncher)) {
      lines.push('');
      lines.push(this._t('Only the menu entry will be removed. Application files stay on disk.'));
    } else if (pkg.kind === Kind.WINE) {
      lines.push('');
      if (pkg.staleWine) {
        lines.push(this._t('The Wine prefix for this launcher no longer exists.'));
        lines.push(this._t('Only the menu entry and shortcuts will be removed. Application files and data are not touched.'));
      } else if (pkg.canDirectUninstall && pkg.installDir) {
        lines.push(this._t('The application folder will be deleted:'));
        lines.push(pkg.installDir);
        lines.push('');
        lines.push(this._t('Menu shortcuts for this application will also be removed.'));
        lines.push(this._t('Your documents and account data stay in the Wine prefix.'));
      } else {
        lines.push(this._t('Wine will open its uninstaller. Choose the program there.'));
      }
    } else if (pkg.kind === Kind.STEAM) {
      lines.push('');
      lines.push(this._t('Steam will ask whether to uninstall this game.'));
    } else if (pkg.kind === Kind.UNKNOWN) {
      lines.push('');
      lines.push(this._t('The installer could not be identified. Software will be opened.'));
    }

    lines.push('');
    lines.push(this._t('This action cannot be undone.'));
    return lines.join('\n');
  }

  _dataLabel() {
    switch (this._pkg?.kind) {
    case Kind.FLATPAK:
      return this._t('Also delete app data and settings');
    case Kind.SNAP:
      return this._t('Also purge snap data');
    case Kind.APPIMAGE:
      return this._pkg.canDeleteFile
        ? this._t('Also delete the AppImage file')
        : null;
    default:
      return null;
    }
  }

  _wrap(label) {
    if (!label.clutter_text)
      return;
    label.clutter_text.set_line_wrap(true);
    label.clutter_text.set_ellipsize(0);
  }

  _t(text) {
    return typeof this._options.gettext === 'function'
      ? this._options.gettext(text)
      : text;
  }

  _format(message, ...args) {
    if (typeof message?.format === 'function')
      return message.format(...args);
    let index = 0;
    return String(message).replace(/%s/g, () => String(args[index++] ?? ''));
  }
}
