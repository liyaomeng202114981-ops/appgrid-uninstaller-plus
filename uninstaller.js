import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {Kind} from './detector.js';
import {
  fileExists,
  findProgram,
  launchUri,
  openSoftware,
  run,
  runDetached,
  shellParse,
  truncate,
} from './util.js';

import {readDesktopValue, removeWinePackage} from './wine.js';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export class Uninstaller {
  constructor(extension) {
    this._extension = extension;
  }

  _t(text) {
    if (typeof this._extension?.gettext === 'function')
      return this._extension.gettext(text);
    return text;
  }

  async remove(appName, pkg, options = {}) {
    const deleteData = !!options.deleteData;
    try {
      switch (pkg.kind) {
      case Kind.FLATPAK:
        return await this._flatpak(pkg, deleteData);
      case Kind.SNAP:
        return await this._snap(pkg, deleteData);
      case Kind.APT:
        return await this._apt(pkg);
      case Kind.RPM:
        return await this._rpm(pkg);
      case Kind.DNF:
        return await this._dnf(pkg);
      case Kind.APPIMAGE:
        return await this._appImage(pkg, deleteData);
      case Kind.CUSTOM:
        return this._custom(pkg);
      case Kind.STEAM:
        return this._steam(pkg);
      case Kind.WINE:
        return await this._wine(pkg);
      case Kind.LAUNCHER:
      case Kind.WEBAPP:
        return await this._removeLauncher(pkg, false);
      case Kind.UNKNOWN:
        if (pkg.canRemoveLauncher)
          return await this._removeLauncher(pkg, !!pkg.systemLauncher);
        openSoftware(appName, pkg.appId);
        return {ok: true, started: true, message: this._t('Opened Software.')};
      case Kind.PROTECTED:
        return {ok: false, message: this._t('This is a protected system application.')};
      default:
        return {ok: false, message: this._t('Unsupported application type.')};
      }
    } catch (error) {
      return {ok: false, message: error.message};
    }
  }

  async _flatpak(pkg, deleteData) {
    const flatpak = findProgram('flatpak') ?? 'flatpak';
    const args = [flatpak, 'uninstall', '--noninteractive'];
    args.push(pkg.scope === 'system' ? '--system' : '--user');
    if (deleteData)
      args.push('--delete-data');
    args.push(pkg.id);
    return this._result('Flatpak', await run(args));
  }

  async _snap(pkg, deleteData) {
    const snap = findProgram('snap');
    const pkexec = findProgram('pkexec');
    if (!snap || !pkexec)
      return {ok: false, message: this._t('snap or pkexec was not found.')};
    const args = [pkexec, snap, 'remove'];
    if (deleteData)
      args.push('--purge');
    args.push(pkg.id);
    return this._result('Snap', await run(args));
  }

  async _apt(pkg) {
    const apt = findProgram('apt-get') ?? '/usr/bin/apt-get';
    const pkexec = findProgram('pkexec') ?? '/usr/bin/pkexec';
    const result = await run([
      pkexec, apt, 'remove', '-y', '--auto-remove', pkg.id,
    ]);
    return this._result('APT', result);
  }

  async _rpm(pkg) {
    const rpm = findProgram('rpm') ?? '/usr/bin/rpm';
    const pkexec = findProgram('pkexec') ?? '/usr/bin/pkexec';
    const result = await run([pkexec, rpm, '-e', pkg.id]);
    return this._result('RPM', result);
  }

  async _dnf(pkg) {
    const dnf = findProgram('dnf') ?? '/usr/bin/dnf';
    const pkexec = findProgram('pkexec') ?? '/usr/bin/pkexec';
    const result = await run([pkexec, dnf, 'remove', '-y', pkg.id]);
    return this._result('DNF', result);
  }

  async _appImage(pkg, deleteData) {
    const launcher = await this._removeLauncher(pkg, false);
    if (!launcher.ok || !deleteData || !pkg.canDeleteFile || !pkg.filePath)
      return launcher;

    const deleted = await deleteFileAsync(pkg.filePath, text => this._t(text));
    if (!deleted.ok)
      return {ok: false, message: this._t('Menu entry removed, but the AppImage could not be deleted: ') + deleted.error};
    return {ok: true, message: this._t('Removed the AppImage and its menu entry.')};
  }

  _custom(pkg) {
    const [parsed, argv] = shellParse(pkg.command ?? '');
    if (!parsed || argv.length === 0)
      return {ok: false, message: this._t('The custom uninstall command is empty or invalid.')};
    if (!runDetached(argv))
      return {ok: false, message: this._t('Could not start the custom uninstall command.')};
    return {ok: true, started: true, message: this._t('Started the custom uninstall command.')};
  }

  _steam(pkg) {
    const uri = 'steam://uninstall/' + pkg.steamId;
    const steam = findProgram('steam');
    if (steam) {
      if (!runDetached([steam, uri]))
        return {ok: false, message: this._t('Could not start Steam.')};
      return {ok: true, started: true, message: this._t('Opened Steam.')};
    }
    if (!launchUri(uri))
      return {ok: false, message: this._t('Could not open Steam.')};
    return {ok: true, started: true, message: this._t('Opened Steam.')};
  }

  async _wine(pkg) {
    if (pkg.staleWine || (pkg.prefix && !fileExists(pkg.prefix)))
      return await this._removeStaleWine(pkg);
    if (pkg.canDirectUninstall && pkg.installDir)
      return await removeWinePackage(pkg, text => this._t(text));

    let wine = null;
    if (pkg.wineBinary) {
      const candidate = pkg.wineBinary.includes('/')
        ? pkg.wineBinary
        : findProgram(pkg.wineBinary);
      if (candidate && fileExists(candidate))
        wine = candidate;
    }

    // If detection could not expose the runner (for example because the Shell
    // held an old desktop info object), recover it from the desktop entry.
    if (!wine && pkg.desktopPath) {
      const exec = readDesktopValue(pkg.desktopPath, 'Exec') ?? '';
      const argv = shellParse(exec)[1];
      const index = argv.findIndex(token => token === '--runner');
      const runner = index >= 0 ? argv[index + 1] : null;
      if (runner) {
        const candidate = GLib.build_filenamev([GLib.path_get_dirname(runner), 'files', 'bin', 'wine']);
        if (fileExists(candidate))
          wine = candidate;
      }
    }
    wine = wine ?? findProgram('wine') ?? findProgram('wine64');
    if (!wine)
      return {ok: false, message: this._t('Wine was not found.')};
    const env = pkg.prefix ? {WINEPREFIX: pkg.prefix} : {};
    if (!runDetached([wine, 'uninstaller'], env))
      return {ok: false, message: this._t('Could not start the Wine uninstaller.')};
    return {ok: true, started: true, message: this._t('Opened the Wine uninstaller.')};
  }

  async _removeStaleWine(pkg) {
    const paths = [...new Set([pkg.desktopPath, ...(pkg.shortcuts ?? [])].filter(Boolean))];
    const errors = [];
    let removed = 0;

    for (const path of paths) {
      if (!fileExists(path))
        continue;
      const deleted = await deleteFileAsync(path, text => this._t(text));
      if (deleted.ok) {
        removed++;
        this._cleanupEmptyParents(path);
      } else {
        errors.push(deleted.error);
      }
    }

    if (errors.length > 0) {
      return {
        ok: false,
        message: this._t('The Wine prefix no longer exists, but some shortcuts could not be removed.') +
          '\n' + errors.join('\n'),
      };
    }

    return {
      ok: true,
      message: removed > 0
        ? this._t('The Wine prefix no longer exists. Removed the menu entry and shortcuts.')
        : this._t('The Wine prefix no longer exists. No menu entry was left to remove.'),
    };
  }

  _cleanupEmptyParents(path) {
    const root = GLib.build_filenamev([GLib.get_user_data_dir(), 'applications']);
    let dir = GLib.path_get_dirname(path);
    while (dir && dir.startsWith(root + '/')) {
      try {
        Gio.File.new_for_path(dir).delete(null);
      } catch (_) {
        break;
      }
      dir = GLib.path_get_dirname(dir);
    }
  }

  async _removeLauncher(pkg, systemLauncher) {
    if (!pkg.desktopPath || !fileExists(pkg.desktopPath))
      return {ok: false, message: this._t('The menu entry no longer exists.')};

    if (systemLauncher) {
      const rm = findProgram('rm') ?? '/usr/bin/rm';
      const pkexec = findProgram('pkexec') ?? '/usr/bin/pkexec';
      const result = await run([pkexec, rm, '-f', pkg.desktopPath]);
      return this._result(this._t('Menu entry'), result, this._t('Menu entry removed.'));
    }

    const deleted = await deleteFileAsync(pkg.desktopPath, text => this._t(text));
    if (!deleted.ok)
      return {ok: false, message: this._t('Could not remove the menu entry: ') + deleted.error};
    return {ok: true, message: this._t('Removed the menu entry. The application files were left in place.')};
  }

  _result(label, result, successMessage = null) {
    if (result.ok && result.status === 0) {
      return {
        ok: true,
        message: successMessage ??
          this._t('%s package removed.').replace('%s', label),
      };
    }
    const detail = truncate((result.stderr || result.stdout || '').trim(), 500);
    return {
      ok: false,
      message: this._t('%s package could not be removed.').replace('%s', label) +
        (detail ? '\n' + detail : ''),
    };
  }
}

function deleteFileAsync(path, gettext = text => text) {
  return new Promise(resolve => {
    if (!path) {
      resolve({ok: false, error: gettext('Empty path.')});
      return;
    }
    Gio.File.new_for_path(path).delete_async(
      GLib.PRIORITY_DEFAULT,
      null,
      (file, result) => {
        try {
          file.delete_finish(result);
          resolve({ok: true});
        } catch (error) {
          resolve({ok: false, error: error.message});
        }
      },
    );
  });
}

export function notifyProgress(title, body) {
  if (typeof Main.notify === 'function')
    Main.notify(title, body);
}

export function notifyResult(ok, title, body) {
  if (ok && typeof Main.notify === 'function') {
    Main.notify(title, body);
    return;
  }
  if (!ok && typeof Main.notifyError === 'function') {
    Main.notifyError(title, body);
    return;
  }
  if (typeof Main.notify === 'function')
    Main.notify(title, body);
  else
    log('[UninstallHub] ' + title + ': ' + body);
}