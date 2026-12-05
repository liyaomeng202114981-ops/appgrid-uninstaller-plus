import GLib from 'gi://GLib';

import {
  basename,
  fileExists,
  findProgram,
  getString,
  homeDirectory,
  isUnder,
  run,
  shellParse,
  stripDesktopSuffix,
} from './util.js';

import {inspectWine, readDesktopValue} from './wine.js';

export const Kind = Object.freeze({
  FLATPAK: 'flatpak',
  SNAP: 'snap',
  APT: 'apt',
  DNF: 'dnf',
  RPM: 'rpm',
  APPIMAGE: 'appimage',
  CUSTOM: 'custom',
  STEAM: 'steam',
  WINE: 'wine',
  WEBAPP: 'webapp',
  LAUNCHER: 'launcher',
  PROTECTED: 'protected',
  UNKNOWN: 'unknown',
});

const CORE_IDS = new Set([
  'org.gnome.Shell',
  'org.gnome.Settings',
  'org.gnome.Nautilus',
  'org.gnome.Terminal',
  'org.gnome.Software',
  'org.gnome.SessionManager',
  'org.gnome.Extensions',
  'gnome-session',
  'gnome-shell',
  'gnome-settings-daemon',
  'gnome-control-center',
]);

const CORE_PACKAGES = new Set([
  'gnome-shell',
  'gnome-session',
  'gnome-settings-daemon',
  'gnome-control-center',
  'gnome-terminal',
  'nautilus',
  'gnome-software',
  'ubuntu-desktop',
  'ubuntu-session',
  'gdm3',
]);

const CORE_DESKTOP_NAMES = new Set([
  'org.gnome.Shell.desktop',
  'org.gnome.Settings.desktop',
  'org.gnome.Nautilus.desktop',
  'org.gnome.Terminal.desktop',
  'org.gnome.Software.desktop',
  'gnome-session.desktop',
  'gnome-shell.desktop',
]);

export class Detector {
  constructor(gettext = text => text) {
    this._gettext = gettext;
    this._flatpakMap = null;
    this._snapMap = null;
  }

  _t(text) {
    return typeof this._gettext === 'function' ? this._gettext(text) : text;
  }

  async detect(app) {
    const appInfo = app?.get_app_info?.() ?? null;
    const name = app?.get_name?.() ?? appInfo?.get_name?.() ?? this._t('Application');
    if (!appInfo)
      return this._unknown(name, null, null, 'No desktop entry was found for this application.');

    const appId = stripDesktopSuffix(app?.get_id?.() ?? appInfo.get_id?.() ?? '');
    let desktopPath = appInfo.get_filename?.() ?? '';
    if (!desktopPath && appId) {
      for (const directory of [
        GLib.build_filenamev([GLib.get_user_data_dir(), 'applications']),
        '/usr/local/share/applications',
        '/usr/share/applications',
      ]) {
        const candidate = GLib.build_filenamev([directory, appId + '.desktop']);
        if (fileExists(candidate)) {
          desktopPath = candidate;
          break;
        }
      }
    }
    const base = {name, appId, desktopPath};

    if (this._isProtected(appId, desktopPath))
      return {...base, kind: Kind.PROTECTED, source: this._t('Core system application')};

    const custom = getString(appInfo, 'X-Uninstall-Exec') ??
      getString(appInfo, 'X-Uninstall-Command');
    if (custom)
      return {...base, kind: Kind.CUSTOM, command: custom, source: this._t('Custom uninstall command')};

    const steamId = this._steamId(getString(appInfo, 'Exec'));
    if (steamId)
      return {...base, kind: Kind.STEAM, steamId, source: 'Steam'};

    const flatpak = await this._flatpak(appInfo, appId, desktopPath);
    if (flatpak)
      return {...base, ...flatpak};

    const snap = await this._snap(appInfo, appId, desktopPath);
    if (snap)
      return {...base, ...snap};

    const webApp = this._webApp(appInfo, desktopPath);
    if (webApp)
      return {...base, ...webApp};

    const apt = await this._apt(appInfo, appId, desktopPath);
    if (apt)
      return {...base, ...apt};

    const rpm = await this._rpm(desktopPath);
    if (rpm)
      return {...base, ...rpm};

    const appImage = this._appImage(appInfo, desktopPath);
    if (appImage)
      return {...base, ...appImage};

    const wine = await this._wine(appInfo, name, desktopPath);
    if (wine)
      return {...base, ...wine};

    if (this._isUserDesktop(desktopPath))
      return {...base, kind: Kind.LAUNCHER, source: this._t('Manual launcher')};

    if (desktopPath.startsWith('/usr/share/applications/') ||
        desktopPath.startsWith('/usr/local/share/applications/')) {
      return {
        ...base,
        kind: Kind.UNKNOWN,
        source: this._t('System application'),
        canRemoveLauncher: fileExists(desktopPath),
        systemLauncher: true,
        detail: this._t('The package owner could not be identified. You can remove the menu launcher, but the application files will stay.'),
      };
    }

    return this._unknown(name, appId, desktopPath,
      'This application has no desktop entry that can be removed safely.');
  }

  _unknown(name, appId, desktopPath, detail) {
    return {
      name,
      appId,
      desktopPath,
      kind: Kind.UNKNOWN,
      source: this._t('Unknown'),
      canRemoveLauncher: !!desktopPath && fileExists(desktopPath),
      systemLauncher: !!desktopPath && !this._isUserDesktop(desktopPath),
      detail: this._t(detail),
    };
  }

  _isProtected(appId, desktopPath) {
    if (CORE_IDS.has(appId) || CORE_DESKTOP_NAMES.has(basename(desktopPath)))
      return true;
    return false;
  }

  _isUserDesktop(desktopPath) {
    const dataHome = GLib.get_user_data_dir();
    return isUnder(desktopPath, dataHome + '/applications') ||
      isUnder(desktopPath, dataHome + '/flatpak/exports/share/applications') ||
      isUnder(desktopPath, dataHome + '/applications/wine');
  }

  _steamId(exec) {
    const match = (exec ?? '').match(/steam:\/\/rungameid\/(\d+)/);
    return match ? match[1] : null;
  }

  async _flatpak(appInfo, appId, desktopPath) {
    const map = await this._getFlatpakMap();
    const candidates = [
      getString(appInfo, 'X-Flatpak'),
      appId,
      stripDesktopSuffix(basename(desktopPath)),
    ].filter(Boolean);

    for (const candidate of candidates) {
      const entry = map.get(candidate);
      if (entry) {
        return {
          kind: Kind.FLATPAK,
          id: candidate,
          version: entry.version || null,
          scope: entry.scope,
          source: 'Flatpak (' + this._t(entry.scope) + ')',
        };
      }
    }

    if (!desktopPath.includes('/flatpak/'))
      return null;

    const inferredScope = desktopPath.startsWith('/var/lib/flatpak') ? 'system' : 'user';
    const fallbackId = candidates[0];
    if (!fallbackId)
      return null;
    return {
      kind: Kind.FLATPAK,
      id: fallbackId,
      version: null,
      scope: inferredScope,
      source: 'Flatpak (' + this._t(inferredScope) + ')',
    };
  }

  async _getFlatpakMap() {
    if (this._flatpakMap)
      return this._flatpakMap;

    this._flatpakMap = new Map();
    if (!findProgram('flatpak'))
      return this._flatpakMap;

    const result = await run(
      ['flatpak', 'list', '--app', '--columns=application,installation,version'],
      {env: {LC_ALL: 'C', LANG: 'C'}},
    );
    if (!result.ok || result.status !== 0)
      return this._flatpakMap;

    for (const line of result.stdout.split('\n')) {
      const fields = line.trim().split('\t');
      if (fields.length < 2 || !fields[0])
        continue;
      this._flatpakMap.set(fields[0], {
        scope: fields[1] === 'system' ? 'system' : 'user',
        version: fields[2] || null,
      });
    }
    return this._flatpakMap;
  }

  async _snap(appInfo, appId, desktopPath) {
    const map = await this._getSnapMap();
    const base = stripDesktopSuffix(basename(desktopPath));
    const candidates = [
      getString(appInfo, 'X-SnapInstanceName'),
      getString(appInfo, 'X-SnapName'),
      base.includes('_') ? base.split('_')[0] : null,
      base,
      appId.includes('_') ? appId.split('_')[0] : appId,
    ].filter(Boolean);

    for (const candidate of candidates) {
      const entry = map.get(candidate);
      if (entry) {
        return {
          kind: Kind.SNAP,
          id: candidate,
          version: entry.version || null,
          source: 'Snap',
        };
      }
    }

    if (!desktopPath.startsWith('/var/lib/snapd/') && !desktopPath.startsWith('/snap/'))
      return null;

    const fallbackId = candidates[0];
    if (!fallbackId)
      return null;
    return {kind: Kind.SNAP, id: fallbackId, version: null, source: 'Snap'};
  }

  async _getSnapMap() {
    if (this._snapMap)
      return this._snapMap;

    this._snapMap = new Map();
    if (!findProgram('snap'))
      return this._snapMap;

    const result = await run(['snap', 'list'], {env: {LC_ALL: 'C', LANG: 'C'}});
    if (!result.ok || result.status !== 0)
      return this._snapMap;

    for (const line of result.stdout.split('\n')) {
      const fields = line.trim().split(/\s+/);
      if (fields.length < 2 || fields[0] === 'Name' || fields[0] === '名称')
        continue;
      this._snapMap.set(fields[0], {version: fields[1] || null});
    }
    return this._snapMap;
  }

  async _apt(appInfo, appId, desktopPath) {
    if (!findProgram('dpkg-query') || !findProgram('apt-get'))
      return null;

    let packageName = await this._aptOwner(desktopPath);
    let indirect = false;

    if (!packageName) {
      packageName = await this._aptOwnerFromExecutable(appInfo);
      indirect = !!packageName;
    }

    if (!packageName) {
      packageName = await this._aptOwnerFromName(appInfo, appId, desktopPath);
      indirect = !!packageName;
    }

    if (!packageName)
      return null;

    const details = await this._aptDetails(packageName);
    if (indirect && details && details.kind === Kind.PROTECTED)
      return null;
    return details;
  }

  async _aptOwner(path) {
    if (!path || !path.startsWith('/') || path.startsWith('/home/'))
      return null;

    const candidates = [path];
    const realpath = await run(['readlink', '-f', path],
      {env: {LC_ALL: 'C', LANG: 'C'}});
    if (realpath.ok && realpath.status === 0) {
      const resolved = realpath.stdout.trim();
      if (resolved && resolved !== path && !candidates.includes(resolved))
        candidates.push(resolved);
    }

    for (const candidate of candidates) {
      const owner = await run(['dpkg-query', '-S', candidate],
        {env: {LC_ALL: 'C', LANG: 'C'}});
      if (!owner.ok || owner.status !== 0)
        continue;

      for (const line of owner.stdout.split('\n')) {
        const match = line.match(/^(.+?):\s+\//);
        if (match)
          return match[1].trim();
      }
    }
    return null;
  }

  async _aptOwnerFromExecutable(appInfo) {
    const skip = new Set([
      'env', 'sh', 'bash', 'dash', 'python', 'python3',
      'wine', 'wine64', 'flatpak', 'snap', 'gnome-extensions',
      'sudo', 'pkexec', 'xargs', 'sh -c', 'bash -c',
    ]);
    const candidates = [];
    const addCandidate = token => {
      if (!token || token.startsWith('-') || token.includes('='))
        return;
      const base = basename(token);
      if (skip.has(base))
        return;
      let path = null;
      if (token.startsWith('/'))
        path = token;
      else
        path = findProgram(token);
      if (path && !candidates.includes(path))
        candidates.push(path);
    };

    addCandidate(getString(appInfo, 'TryExec'));
    if (candidates.length === 0) {
      const [parsed, argv] = shellParse(getString(appInfo, 'Exec') ?? '');
      if (parsed) {
        for (const token of argv)
          addCandidate(token);
      }
    }

    for (const candidate of candidates) {
      const packageName = await this._aptOwner(candidate);
      if (packageName)
        return packageName;
    }
    return null;
  }

  async _aptOwnerFromName(appInfo, appId, desktopPath) {
    for (const candidate of this._packageCandidates(appInfo, appId, desktopPath)) {
      const details = await this._aptDetails(candidate);
      if (details)
        return candidate;
    }
    return null;
  }

  _packageCandidates(appInfo, appId, desktopPath) {
    const names = [];
    const add = value => {
      if (!value)
        return;
      const lower = String(value).toLowerCase().trim();
      if (!lower)
        return;
      const variants = [
        lower,
        lower.replace(/\s+/g, '-'),
        lower.split('.').pop(),
        lower.replace(/^org\./, ''),
      ];
      for (const variant of variants) {
        if (variant && !names.includes(variant))
          names.push(variant);
      }
    };

    add(stripDesktopSuffix(basename(desktopPath)));
    add(appId);
    add(getString(appInfo, 'X-Flatpak'));
    add(getString(appInfo, 'X-SnapInstanceName'));

    const aliases = {
      'steam': ['steam-launcher'],
      'steam-launcher': ['steam'],
    };
    for (const name of [...names]) {
      for (const alias of aliases[name] ?? []) {
        if (!names.includes(alias))
          names.push(alias);
      }
    }
    return names;
  }

  async _aptDetails(packageName) {
    const aptFormat = '-f=$' + '{Version}' + '\\t$' + '{Installed-Size}' +
      '\\t$' + '{Priority}' + '\\t$' + '{Essential}' +
      '\\t$' + '{Section}' + '\\n';
    const details = await run([
      'dpkg-query', '-W', aptFormat, packageName,
    ], {env: {LC_ALL: 'C', LANG: 'C'}});

    if (!details.ok || details.status !== 0 || !details.stdout.trim())
      return null;

    let version = null;
    let installedSize = null;
    let priority = null;
    let essential = null;
    let section = null;
    const firstLine = details.stdout.split('\n')[0] ?? '';
    const fields = firstLine.split('\t');
    [version, installedSize, priority, essential, section] = fields;
    if (version)
      version = version.trim() || null;
    if (!version)
      return null;
    if (installedSize) {
      const kb = parseInt(installedSize, 10);
      if (Number.isFinite(kb))
        installedSize = (kb / 1024).toFixed(1) + ' MB';
    }

    const protectedPackage = essential === 'yes' ||
      priority === 'required' ||
      CORE_PACKAGES.has(packageName);

    if (protectedPackage) {
      return {
        kind: Kind.PROTECTED,
        id: packageName,
        version,
        source: 'APT · ' + packageName,
        detail: this._t('This is a core system package and is protected from removal.'),
      };
    }

    return {
      kind: Kind.APT,
      id: packageName,
      version,
      installedSize,
      priority,
      section,
      source: 'APT · ' + packageName,
    };
  }

  async _rpm(desktopPath) {
    if (!desktopPath.startsWith('/usr/share/applications/') &&
        !desktopPath.startsWith('/usr/local/share/applications/'))
      return null;

    if (!findProgram('rpm'))
      return null;

    const rpmFormat = '%' + '{NAME}' + '\\t%' + '{VERSION}-%' + '{RELEASE}' + '\\n';
    const owner = await run([
      'rpm', '-qf', desktopPath, '--queryformat', rpmFormat,
    ], {env: {LC_ALL: 'C', LANG: 'C'}});

    if (!owner.ok || owner.status !== 0)
      return null;

    const first = owner.stdout.trim().split('\n')[0] ?? '';
    const [packageName, version] = first.split('\t');
    if (!packageName)
      return null;

    if (CORE_PACKAGES.has(packageName)) {
      return {
        kind: Kind.PROTECTED,
        id: packageName,
        version: version || null,
        source: 'RPM · ' + packageName,
      };
    }

    return {
      kind: Kind.RPM,
      id: packageName,
      version: version || null,
      source: 'RPM · ' + packageName,
    };
  }

  _appImage(appInfo, desktopPath) {
    const exec = getString(appInfo, 'Exec') ?? '';
    const tryExec = getString(appInfo, 'TryExec') ?? '';
    const appImageName = getString(appInfo, 'X-AppImage-Name');
    const looksLikeAppImage = !!appImageName ||
      /\.AppImage(?:["'\s]|$)/i.test(exec) ||
      /\.AppImage$/i.test(tryExec);
    if (!looksLikeAppImage)
      return null;

    const [parsed, argv] = shellParse(exec);
    const filePath = parsed
      ? argv.find(arg => /\.AppImage$/i.test(arg)) ?? (tryExec || null)
      : (tryExec || null);

    return {
      kind: Kind.APPIMAGE,
      id: appImageName || stripDesktopSuffix(basename(desktopPath)),
      version: getString(appInfo, 'X-AppImage-Version'),
      filePath,
      canDeleteFile: !!filePath && isUnder(filePath, homeDirectory()) && fileExists(filePath),
      source: 'AppImage',
    };
  }

  async _wine(appInfo, name, desktopPath) {
    const appExec = getString(appInfo, 'Exec') ?? '';
    const desktopExec = readDesktopValue(desktopPath, 'Exec');
    const exec = desktopExec || appExec || '';
    if (desktopExec && appExec && desktopExec !== appExec)
      log('UninstallHub: appInfo Exec differs from desktop entry; using desktop. shell=' +
        appExec.slice(0, 120) + ' desktop=' + desktopExec.slice(0, 160));
    const guid = readDesktopValue(desktopPath, 'X-Wine-GUID') ||
      getString(appInfo, 'X-Wine-GUID');
    const weProton = readDesktopValue(desktopPath, 'X-WE-Proton-Prefix') ??
      readDesktopValue(desktopPath, 'X-WE-Proton-Owner') ??
      getString(appInfo, 'X-WE-Proton-Prefix') ??
      getString(appInfo, 'X-WE-Proton-Owner') ??
      (/we-proton-desktop/.test(exec) ? 'we-proton' : null);
    const wineDesktop = isUnder(desktopPath, GLib.get_user_data_dir() + '/applications/wine') ||
      desktopPath.includes('/wine/Programs/');

    const [parsed, argv] = shellParse(exec);
    let wineBinary = null;
    if (parsed)
      wineBinary = argv.find(token => /(?:^|\/)(?:wine|wine64)$/.test(token)) ?? null;
    if (!wineBinary) {
      const tryExec = getString(appInfo, 'TryExec') ?? '';
      if (/(?:^|\/)(?:wine|wine64)$/.test(tryExec))
        wineBinary = tryExec;
    }
    const mentionsWine = !!wineBinary || /(?:^|\s)(?:wine|wine64)(?:\s|$)/.test(exec);
    if (!guid && !wineDesktop && !mentionsWine && !weProton)
      return null;

    let prefix = readDesktopValue(desktopPath, 'X-WE-Proton-Prefix') ??
      readDesktopValue(desktopPath, 'X-Wine-Prefix') ??
      getString(appInfo, 'X-WE-Proton-Prefix') ??
      getString(appInfo, 'X-Wine-Prefix');
    if (!prefix) {
      const match = exec.match(/WINEPREFIX=("[^"]+"|'[^']+'|\S+)/);
      if (match)
        prefix = match[1].replace(/^["']|["']$/g, '');
    }

    if (!appExec && exec)
      log('UninstallHub: using desktop entry Exec for ' + basename(desktopPath));

    let detected = null;
    try {
      detected = await inspectWine(appInfo, desktopPath, name, text => this._t(text));
    } catch (error) {
      logError(error, 'UninstallHub: failed to inspect the Wine prefix');
    }
    if (detected)
      return detected;

    log('UninstallHub: Wine detection incomplete for ' + basename(desktopPath) +
      ' exec=' + exec.slice(0, 160));

    const staleWine = !fileExists(prefix || '');
    return {
      kind: Kind.WINE,
      id: guid || stripDesktopSuffix(basename(desktopPath)),
      prefix: prefix || homeDirectory() + '/.wine',
      wineBinary,
      source: weProton ? 'Wine · WE-Proton' : 'Wine',
      desktopPath,
      staleWine,
      canRemoveLauncher: staleWine && !!desktopPath && fileExists(desktopPath),
    };
  }

  _webApp(appInfo, desktopPath) {
    const exec = getString(appInfo, 'Exec') ?? '';
    if (!/\B--app(?:-id)?=/.test(exec))
      return null;
    if (!this._isUserDesktop(desktopPath))
      return null;
    return {
      kind: Kind.WEBAPP,
      id: stripDesktopSuffix(basename(desktopPath)),
      source: this._t('Web app shortcut'),
    };
  }
}
