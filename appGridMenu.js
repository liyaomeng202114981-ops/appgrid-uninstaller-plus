import * as AppDisplay from 'resource:///org/gnome/shell/ui/appDisplay.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {Detector, Kind} from './detector.js';
import {UninstallDialog} from './dialog.js';
import {Uninstaller, notifyProgress, notifyResult} from './uninstaller.js';
import {openSoftware} from './util.js';

const MENU_METHODS = ['popupMenu', '_buildMenu', '_createMenu'];

export class AppGridMenuPatcher {
  constructor(extension) {
    this._extension = extension;
    this._patchedMethod = null;
    this._originalMethod = null;
    this._entries = [];
  }

  patch() {
    const proto = AppDisplay.AppIcon?.prototype;
    if (!proto)
      return;

    const method = MENU_METHODS.find(name => typeof proto[name] === 'function');
    if (!method)
      return;

    this._patchedMethod = method;
    this._originalMethod = proto[method];
    const patcher = this;
    proto[method] = function (...args) {
      const result = patcher._originalMethod.apply(this, args);
      patcher._inject(this);
      return result;
    };
  }

  unpatch() {
    const proto = AppDisplay.AppIcon?.prototype;
    if (proto && this._patchedMethod && this._originalMethod)
      proto[this._patchedMethod] = this._originalMethod;

    for (const entry of [...this._entries]) {
      try {
        entry.item?.destroy();
      } catch (_) {
        // The menu may already be gone.
      }
      try {
        entry.separator?.destroy();
      } catch (_) {
        // The menu may already be gone.
      }
      if (entry.menu?._appGridUninstallerPlus?.patcher === this)
        delete entry.menu._appGridUninstallerPlus;
      if (entry.menu)
        delete entry.menu._appGridUninstallerPlusInjected;
    }

    this._entries = [];
    this._patchedMethod = null;
    this._originalMethod = null;
  }

  _inject(appIcon) {
    if (!appIcon?._menu)
      return;

    const menu = appIcon._menu;
    this._removeExisting(menu);

    const separator = new PopupMenu.PopupSeparatorMenuItem();
    menu.addMenuItem(separator);

    const item = new PopupMenu.PopupMenuItem(this._t('Uninstall…'));
    item._appGridUninstallerPlusItem = true;
    item.connect('activate', () => {
      this._start(appIcon.app).catch(error => {
        logError(error, 'UninstallHub: uninstall flow failed');
        notifyResult(false, this._t('Uninstall failed'), error.message);
      });
    });
    menu.addMenuItem(item);

    menu._appGridUninstallerPlus = {patcher: this, separator, item};
    const entry = {menu, separator, item};
    this._entries.push(entry);
    menu.connect('destroy', () => {
      const index = this._entries.indexOf(entry);
      if (index >= 0)
        this._entries.splice(index, 1);
    });
  }

  _removeExisting(menu) {
    const existing = menu._appGridUninstallerPlus;
    try {
      existing?.item?.destroy();
    } catch (_) {
      // The menu may already be gone.
    }
    try {
      existing?.separator?.destroy();
    } catch (_) {
      // The menu may already be gone.
    }
    if (existing)
      delete menu._appGridUninstallerPlus;

    // Older builds used a boolean and left their item behind when the
    // extension was toggled without a Shell restart. Remove that item too.
    const labels = new Set([this._t('Uninstall…'), 'Uninstall…', '卸载…']);
    for (const item of menu._getMenuItems?.() ?? []) {
      if (item._appGridUninstallerPlusItem)
        continue;
      if (labels.has(item.label?.text))
        item.destroy();
    }

    delete menu._appGridUninstallerPlusInjected;
  }

  async _start(app) {
    if (!app)
      return;

    const name = app.get_name?.() ??
      app.get_app_info?.()?.get_name?.() ??
      this._t('Application');
    const detector = new Detector(text => this._t(text));
    const pkg = await detector.detect(app);

    if (pkg.kind === Kind.PROTECTED) {
      new UninstallDialog(name, pkg, () => {}, {
        gettext: text => this._t(text),
      }).open();
      return;
    }

    if (pkg.kind === Kind.UNKNOWN && !pkg.canRemoveLauncher) {
      if (!openSoftware(name, pkg.appId)) {
        notifyResult(false, this._t('Uninstall failed'), this._t('Could not open Software.'));
        return;
      }
      notifyProgress(this._t('Software'), this._t('Opened Software for this application.'));
      return;
    }

    const dialog = new UninstallDialog(name, pkg, ({deleteData}) => {
      this._confirm(app, name, pkg, {deleteData}).catch(error => {
        logError(error, 'UninstallHub: uninstall failed');
        notifyResult(false, this._t('Uninstall failed'), error.message);
      });
    }, {gettext: text => this._t(text)});
    dialog.open();
  }

  async _confirm(app, name, pkg, options) {
    notifyProgress(this._t('Uninstalling…'), name);
    const uninstaller = new Uninstaller(this._extension);
    const result = await uninstaller.remove(name, pkg, options);
    let title = this._t('Uninstall failed');
    if (result.ok)
      title = result.started ? this._t('Uninstaller opened') : this._t('Uninstall complete');
    notifyResult(result.ok, title, result.message ?? '');
  }

  _t(text) {
    if (typeof this._extension?.gettext === 'function')
      return this._extension.gettext(text);
    return text;
  }
}