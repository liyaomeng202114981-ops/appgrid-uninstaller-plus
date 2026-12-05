import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {AppGridMenuPatcher} from './appGridMenu.js';

export default class UninstallHubExtension extends Extension {
  constructor(metadata) {
    super(metadata);
    this._patcher = null;
  }

  enable() {
    this._patcher = new AppGridMenuPatcher(this);
    this._patcher.patch();
    log('[UninstallHub] enabled v8');
  }

  disable() {
    this._patcher?.unpatch();
    this._patcher = null;
    log('[UninstallHub] disabled');
  }
}
