import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
  basename,
  fileExists,
  findProgram,
  getString,
  homeDirectory,
  isUnder,
  listDirectory,
  readTextFile,
  run,
  shellParse,
  stripDesktopSuffix,
} from './util.js';

const EXE_OR_LNK = /\.(?:exe|lnk)$/i;
const UNINSTALL_MARKER = '\\microsoft\\windows\\currentversion\\uninstall\\';

function normalize(value) {
  return String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function stem(value) {
  return normalize(value).replace(/\.(?:exe|lnk|desktop)$/i, '');
}

function winBasename(value) {
  const parts = String(value ?? '').replace(/\\/g, '/').split('/');
  return parts[parts.length - 1] || '';
}

function normalizePath(value) {
  if (!value)
    return '';
  let path = String(value).trim();
  if (path === '~')
    path = homeDirectory();
  else if (path.startsWith('~/'))
    path = homeDirectory() + path.slice(1);
  return GLib.canonicalize_filename(path, '/');
}

function decodeRegString(value) {
  return String(value ?? '')
    .replace(/\\x([0-9a-fA-F]{4})/g, (_match, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/\\\\/g, '\\')
    .replace(/\\"/g, '"')
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t');
}

function parseRegValue(raw) {
  const value = String(raw ?? '').trim();
  if (!value || /^hex(?:\([0-9a-f]+\))?:/i.test(value))
    return null;
  if (!value.startsWith('"'))
    return decodeRegString(value);
  const end = value.endsWith('"') ? value.length - 1 : value.length;
  return decodeRegString(value.slice(1, end));
}

function isUninstallKey(key) {
  const lower = String(key ?? '').toLowerCase().replace(/\\\\/g, '\\');
  if (!lower.includes(UNINSTALL_MARKER))
    return false;
  const tail = lower.slice(lower.lastIndexOf(UNINSTALL_MARKER) + UNINSTALL_MARKER.length);
  return !!tail && !tail.includes('\\');
}

/**
 * Read a raw key from a desktop entry. This is a fallback for the cases where
 * Gio.DesktopAppInfo does not expose the original -- usually because the
 * Shell holds an older or translated app info object.
 * @param {string} path
 * @param {string} key
 * @returns {string|null}
 */
export function readDesktopValue(path, key) {
  const text = readTextFile(path);
  if (!text)
    return null;
  for (const rawLine of text.split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    const index = line.indexOf('=');
    if (index < 0)
      continue;
    if (line.slice(0, index).trim() !== key)
      continue;
    const value = line.slice(index + 1).trim();
    return value || null;
  }
  return null;
}

export function parseUninstallText(text, hive = 'HKLM') {
  const entries = [];
  let current = null;

  for (const rawLine of String(text ?? '').split('\n')) {
    const line = rawLine.replace(/\r$/, '').trimEnd();
    const keyMatch = line.match(/^\[(.+?)\](?:\s+\d+)?\s*$/);
    if (keyMatch) {
      if (current && isUninstallKey(current.key))
        entries.push(current);
      current = {key: keyMatch[1].replace(/\\\\/g, '\\'), hive, values: {}};
      continue;
    }

    if (!current)
      continue;

    const valueMatch = line.match(/^"([^"]+)"=(.*)$/);
    if (!valueMatch)
      continue;
    const value = parseRegValue(valueMatch[2]);
    if (value !== null)
      current.values[valueMatch[1]] = value;
  }

  if (current && isUninstallKey(current.key))
    entries.push(current);
  return entries;
}

async function readUninstallEntries(prefix) {
  const entries = [];
  const files = [
    [GLib.build_filenamev([prefix, 'system.reg']), 'HKLM'],
    [GLib.build_filenamev([prefix, 'user.reg']), 'HKCU'],
  ];
  for (const [path, hive] of files) {
    if (!fileExists(path))
      continue;
    const text = readTextFile(path);
    if (text)
      entries.push(...parseUninstallText(text, hive));
  }
  return entries;
}

function resolveWindowsPath(prefix, rawValue) {
  let raw = String(rawValue ?? '').trim();
  if (!raw)
    return null;

  if (raw.startsWith('"')) {
    const end = raw.indexOf('"', 1);
    raw = raw.slice(1, end >= 0 ? end : undefined);
  } else {
    const exeMatch = raw.match(/^([A-Za-z]:[\\/].*?\.(?:exe|com|bat|cmd))(?=\s|$)/i);
    if (exeMatch)
      raw = exeMatch[1];
  }

  raw = raw.replace(/,\d+$/, '').trim();
  const match = /^([A-Za-z]):[\\/](.*)$/.exec(raw);
  if (!match)
    return null;
  if (match[1].toUpperCase() !== 'C')
    return null;

  const relative = match[2].replace(/\\/g, '/');
  return GLib.canonicalize_filename(prefix + '/drive_c/' + relative, '/');
}

function directoryForPath(path) {
  if (!path)
    return null;
  if (fileExists(path) && GLib.file_test(path, GLib.FileTest.IS_DIR))
    return path;
  return GLib.path_get_dirname(path);
}

function isSafeInstallDir(prefix, dir) {
  if (!dir)
    return false;
  const driveC = GLib.canonicalize_filename(prefix + '/drive_c', '/');
  if (dir === driveC || !isUnder(dir, driveC))
    return false;
  const relative = dir.slice(driveC.length + 1).replace(/\\/g, '/');
  const [first, second] = relative.toLowerCase().split('/');
  if (['windows', 'programdata', 'users', 'proton_shortcuts'].includes(first))
    return false;
  if (first === 'program files' || first === 'program files (x86)')
    return !!second && second !== 'common files';
  return true;
}

function resolveInstallDir(prefix, entry) {
  const values = entry.values;

  for (const key of ['InstallLocation', 'DisplayIcon', 'UninstallString', 'QuietUninstallString']) {
    const path = resolveWindowsPath(prefix, values[key]);
    if (!path)
      continue;
    const dir = directoryForPath(path);
    if (!isSafeInstallDir(prefix, dir))
      continue;
    return dir;
  }
  return null;
}

function findUninstaller(installDir) {
  if (!installDir || !fileExists(installDir))
    return null;
  for (const name of listDirectory(installDir)) {
    if (/^(?:unins|uninstall).*\.exe$/i.test(name))
      return GLib.build_filenamev([installDir, name]);
  }
  return null;
}

function findExecTarget(argv) {
  const candidates = argv.filter(value => EXE_OR_LNK.test(value));
  return candidates.length ? winBasename(candidates[candidates.length - 1]) : '';
}

function scoreEntry(entry, hints) {
  const values = entry.values;
  const display = normalize(values.DisplayName);
  if (!display)
    return 0;

  const iconStem = stem(winBasename(values.DisplayIcon));
  const installStem = stem(winBasename(String(values.InstallLocation ?? '').replace(/[\\/]+$/, '')));
  let score = 0;

  for (const name of hints.names) {
    if (!name || name.length < 3)
      continue;
    if (display === name)
      score = Math.max(score, 30);
    else if (display.includes(name) || name.includes(display))
      score = Math.max(score, 10);
  }

  if (hints.name && display === hints.name)
    score += 20;
  if (hints.source && display === hints.source)
    score += 15;
  if (hints.startup && iconStem === hints.startup)
    score += 20;
  if (hints.target && iconStem === hints.target)
    score += 15;
  if (installStem && hints.names.has(installStem))
    score += 8;
  if (hints.startup && display.includes(hints.startup))
    score += 5;

  return score;
}

function bestEntry(entries, hints) {
  let best = null;
  let bestScore = 0;
  for (const entry of entries) {
    const score = scoreEntry(entry, hints);
    if (score > bestScore) {
      best = entry;
      bestScore = score;
    }
  }
  return bestScore >= 10 ? best : null;
}

function readDesktopFile(path) {
  try {
    const keyFile = new GLib.KeyFile();
    keyFile.load_from_file(path, GLib.KeyFileFlags.NONE);
    return key => {
      try {
        return keyFile.get_string('Desktop Entry', key);
      } catch (_) {
        return null;
      }
    };
  } catch (_) {
    return null;
  }
}

function walkFiles(root, maxDepth, callback, depth = 0) {
  if (!root || depth > maxDepth || !fileExists(root))
    return;
  for (const name of listDirectory(root)) {
    const path = GLib.build_filenamev([root, name]);
    if (GLib.file_test(path, GLib.FileTest.IS_SYMLINK))
      continue;
    if (GLib.file_test(path, GLib.FileTest.IS_DIR)) {
      walkFiles(path, maxDepth, callback, depth + 1);
      continue;
    }
    callback(path, name);
  }
}

function namesMatch(value, hints) {
  const normalized = stem(value);
  if (!normalized)
    return false;
  if (hints.names.has(normalized))
    return true;
  for (const name of hints.names) {
    if (name.length >= 4 && (normalized.includes(name) || name.includes(normalized)))
      return true;
  }
  return !!hints.startup && normalized.includes(hints.startup);
}

function findShortcuts(prefix, basePrefix, desktopPath, hints, installDir) {
  const paths = new Set();

  if (desktopPath && isUnder(desktopPath, homeDirectory()) && fileExists(desktopPath))
    paths.add(desktopPath);

  if (desktopPath) {
    const groupDir = GLib.path_get_dirname(desktopPath);
    const programsDir = GLib.build_filenamev([
      homeDirectory(), '.local', 'share', 'applications', 'wine', 'Programs',
    ]);
    if (groupDir !== programsDir && isUnder(groupDir, programsDir)) {
      for (const name of listDirectory(groupDir)) {
        if (/\.desktop$/i.test(name))
          paths.add(GLib.build_filenamev([groupDir, name]));
      }
    }
  }

  const protonDir = GLib.build_filenamev([prefix, 'drive_c', 'proton_shortcuts']);
  const installName = normalize(winBasename(installDir ?? ''));
  for (const name of listDirectory(protonDir)) {
    if (!/\.desktop$/i.test(name))
      continue;
    const path = GLib.build_filenamev([protonDir, name]);
    const data = readDesktopFile(path);
    const exec = data?.('Exec') ?? '';
    const related = namesMatch(name, hints) ||
      (!!installName && normalize(exec).includes(installName));
    if (!related)
      continue;
    paths.add(path);
    const icon = data?.('Icon');
    if (icon && !icon.includes('/')) {
      const iconsDir = GLib.build_filenamev([protonDir, 'icons']);
      walkFiles(iconsDir, 4, (candidate, candidateName) => {
        if (candidateName === icon + '.png')
          paths.add(candidate);
      });
    }
  }

  const windowsRoots = [
    GLib.build_filenamev([prefix, 'drive_c', 'users', 'Public', 'Desktop']),
    GLib.build_filenamev([prefix, 'drive_c', 'ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs']),
  ];

  const usersDir = GLib.build_filenamev([prefix, 'drive_c', 'users']);
  for (const user of listDirectory(usersDir)) {
    windowsRoots.push(GLib.build_filenamev([usersDir, user, 'Desktop']));
    windowsRoots.push(GLib.build_filenamev([
      usersDir, user, 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs',
    ]));
  }

  for (const root of windowsRoots) {
    walkFiles(root, 4, (path, name) => {
      if (/\.lnk$/i.test(name) && namesMatch(name, hints))
        paths.add(path);
    });
  }

  const applicationsDir = GLib.build_filenamev([homeDirectory(), '.local', 'share', 'applications']);
  walkFiles(applicationsDir, 4, (path, name) => {
    if (!/\.desktop$/i.test(name))
      return;
    const data = readDesktopFile(path);
    if (!data)
      return;
    const exec = data('Exec') || '';
    const execPrefix = /WINEPREFIX=("[^"]+"|'[^']+'|\S+)/.exec(exec);
    const execPrefixPath = execPrefix
      ? normalizePath(execPrefix[1].replace(/^["']|["']$/g, ''))
      : '';
    const entryPrefix = normalizePath(data('X-WE-Proton-Prefix') || data('X-Wine-Prefix')) ||
      execPrefixPath;
    if (entryPrefix !== prefix && entryPrefix !== basePrefix)
      return;
    const entryName = data('Name');
    const source = data('X-WE-Proton-Source');
    if (namesMatch(entryName, hints) || (source && namesMatch(source, hints)))
      paths.add(path);
  });

  return [...paths];
}

export async function inspectWine(appInfo, desktopPath, name, gettext = text => text) {
  const desktopExec = readDesktopValue(desktopPath, 'Exec');
  const exec = desktopExec || getString(appInfo, 'Exec') || '';
  const [parsed, argv] = shellParse(exec);
  const wePrefix = readDesktopValue(desktopPath, 'X-WE-Proton-Prefix') ||
    getString(appInfo, 'X-WE-Proton-Prefix');
  const weOwner = readDesktopValue(desktopPath, 'X-WE-Proton-Owner') ||
    getString(appInfo, 'X-WE-Proton-Owner');
  const weSource = readDesktopValue(desktopPath, 'X-WE-Proton-Source') ||
    getString(appInfo, 'X-WE-Proton-Source');
  const guid = readDesktopValue(desktopPath, 'X-Wine-GUID') ||
    getString(appInfo, 'X-Wine-GUID');
  const winePrefix = readDesktopValue(desktopPath, 'X-Wine-Prefix') ||
    getString(appInfo, 'X-Wine-Prefix');
  const wineDesktop = isUnder(desktopPath, GLib.get_user_data_dir() + '/applications/wine') ||
    desktopPath.includes('/wine/Programs/');
  const directWine = parsed
    ? argv.find(token => /(?:^|\/)(?:wine|wine64)$/.test(token)) ?? null
    : null;
  const tryExec = readDesktopValue(desktopPath, 'TryExec') ||
    getString(appInfo, 'TryExec') || '';
  const tryWine = /(?:^|\/)(?:wine|wine64)$/.test(tryExec) ? tryExec : null;
  const mentionsWine = !!directWine || !!tryWine ||
    /(?:^|\s)(?:wine|wine64)(?:\s|$)/.test(exec);
  const isWeProton = !!wePrefix || !!weOwner || /we-proton-desktop/.test(exec);

  if (!isWeProton && !guid && !wineDesktop && !mentionsWine)
    return null;

  let prefix = wePrefix || winePrefix || '';
  if (!prefix) {
    const match = exec.match(/WINEPREFIX=("[^"]+"|'[^']+'|\S+)/);
    if (match)
      prefix = match[1].replace(/^["']|["']$/g, '');
  }
  if (!prefix && parsed) {
    const index = argv.findIndex(token => token === '-p' || token === '--prefix');
    if (index >= 0)
      prefix = argv[index + 1] ?? '';
  }
  prefix = normalizePath(prefix || GLib.build_filenamev([homeDirectory(), '.wine']));
  const basePrefix = prefix;
  if (fileExists(GLib.build_filenamev([prefix, 'pfx', 'system.reg'])) ||
      fileExists(GLib.build_filenamev([prefix, 'pfx', 'user.reg'])))
    prefix = GLib.build_filenamev([prefix, 'pfx']);

  let runner = null;
  if (parsed) {
    const index = argv.findIndex(token => token === '--runner');
    if (index >= 0)
      runner = argv[index + 1] ?? null;
    if (!runner) {
      const inline = argv.find(token => token.startsWith('--runner='));
      if (inline)
        runner = inline.slice('--runner='.length);
    }
  }
  const runnerWine = runner
    ? GLib.build_filenamev([GLib.path_get_dirname(runner), 'files', 'bin', 'wine'])
    : null;
  const wineBinary = (directWine || tryWine || runnerWine || '').trim() || null;

  const target = parsed ? findExecTarget(argv) : '';
  const startupClass = readDesktopValue(desktopPath, 'StartupWMClass') ||
    getString(appInfo, 'StartupWMClass') || '';
  const source = stripDesktopSuffix(weSource || '');
  const sourceName = stripDesktopSuffix(source);
  const names = new Set();
  const addName = value => {
    for (const candidate of [normalize(value), stem(value)]) {
      if (candidate && candidate.length >= 2)
        names.add(candidate);
    }
  };
  for (const value of [name, weSource, target, startupClass])
    addName(value);

  const hints = {
    name: normalize(name),
    source: normalize(sourceName),
    startup: stem(startupClass),
    target: stem(target),
    names,
  };

  const entries = await readUninstallEntries(prefix);
  const entry = bestEntry(entries, hints);
  const prefixExists = fileExists(prefix);
  const base = {
    kind: 'wine',
    id: guid || stripDesktopSuffix(basename(desktopPath)) || name,
    prefix,
    basePrefix,
    wineBinary,
    runnerWine,
    source: isWeProton ? 'Wine · WE-Proton' : 'Wine',
    weProton: isWeProton,
    desktopPath,
    staleWine: !prefixExists,
  };

  if (!entry) {
    if (base.staleWine) {
      return {
        ...base,
        canDirectUninstall: false,
        canRemoveLauncher: !!desktopPath && fileExists(desktopPath),
        shortcuts: findShortcuts(prefix, basePrefix, desktopPath, hints, ''),
        detail: gettext('The Wine prefix for this launcher no longer exists. Only the menu entry and shortcuts can be removed.'),
      };
    }
    return {
      ...base,
      canDirectUninstall: false,
      detail: gettext('This Wine application could not be located. Wine will open its uninstaller.'),
    };
  }

  const installDir = resolveInstallDir(prefix, entry);
  const displayName = entry.values.DisplayName || name;
  const version = entry.values.DisplayVersion || null;

  if (!installDir) {
    return {
      ...base,
      displayName,
      version,
      canDirectUninstall: false,
      detail: gettext('The installation folder for this Wine application could not be found. Wine will open its uninstaller.'),
    };
  }

  return {
    ...base,
    displayName,
    version,
    installDir,
    uninstaller: findUninstaller(installDir),
    registryKey: entry.key,
    hive: entry.hive,
    shortcuts: findShortcuts(prefix, basePrefix, desktopPath, hints, installDir),
    canDirectUninstall: true,
  };
}

function findWineForRemoval(pkg) {
  for (const candidate of [pkg.wineBinary, pkg.runnerWine, findProgram('wine'), findProgram('wine64')]) {
    if (candidate && fileExists(candidate))
      return candidate;
  }
  return null;
}

function deleteFile(path) {
  try {
    Gio.File.new_for_path(path).delete(null);
    return true;
  } catch (_) {
    return false;
  }
}

function cleanupEmptyParents(paths) {
  const root = GLib.build_filenamev([homeDirectory(), '.local', 'share', 'applications']);
  for (const path of paths) {
    if (!path)
      continue;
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
}

export async function removeWinePackage(pkg, gettext = text => text) {
  if (!pkg?.prefix || !pkg?.installDir)
    return {ok: false, message: gettext('The Wine installation could not be located.')};

  if (!isSafeInstallDir(pkg.prefix, pkg.installDir))
    return {ok: false, message: gettext('The Wine installation path is not safe to remove.')};

  const errors = [];
  let removedFolder = false;

  if (fileExists(pkg.installDir)) {
    const result = await run(['rm', '-rf', '--', pkg.installDir], {env: {LC_ALL: 'C'}});
    if (!result.ok || result.status !== 0)
      errors.push((result.stderr || result.stdout || '').trim() || gettext('Could not remove the application folder.'));
    else
      removedFolder = true;
  }

  const shortcutPaths = [...new Set([...(pkg.shortcuts ?? []), pkg.desktopPath].filter(Boolean))];
  let removedShortcuts = 0;
  for (const path of shortcutPaths) {
    if (!fileExists(path))
      continue;
    if (deleteFile(path))
      removedShortcuts++;
    else
      errors.push(gettext('Could not remove a shortcut: ') + path);
  }
  cleanupEmptyParents(shortcutPaths);

  let warning = '';
  if (pkg.registryKey) {
    const wine = findWineForRemoval(pkg);
    if (wine) {
      const result = await run(
        [wine, 'reg', 'delete', pkg.hive + '\\' + pkg.registryKey, '/f'],
        {env: {WINEPREFIX: pkg.prefix, WINEDEBUG: '-all'}},
      );
      const detail = (result.stderr || result.stdout || '').trim();
      if (result.status !== 0 && !/not found|无法找到|cannot find/i.test(detail))
        warning = gettext('The uninstall entry could not be cleaned up.');
    } else {
      warning = gettext('The uninstall entry could not be cleaned up because Wine was not found.');
    }
  }

  if (errors.length > 0) {
    return {
      ok: false,
      message: gettext('Some files could not be removed.') + '\n' + errors.join('\n'),
    };
  }

  const message = removedFolder || removedShortcuts > 0
    ? gettext('Removed the application folder and its shortcuts. User data was kept.')
    : gettext('Removed the application shortcuts. User data was kept.');
  return {
    ok: true,
    message: message + (warning ? '\n' + warning : ''),
  };
}
