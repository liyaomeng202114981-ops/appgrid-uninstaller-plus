import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

/**
 * Run a command asynchronously and collect UTF-8 output.
 * @param {string[]} argv command and arguments, no shell interpolation
 * @param {{env?: Record<string,string>}} options optional environment overrides
 * @returns {Promise<{ok: boolean, status: number, stdout: string, stderr: string, error?: string}>}
 */
export function run(argv, options = {}) {
  return new Promise(resolve => {
    const finalArgv = [];
    if (options.env && Object.keys(options.env).length > 0) {
      finalArgv.push('/usr/bin/env');
      for (const [key, value] of Object.entries(options.env))
        finalArgv.push(`${key}=${value}`);
    }
    finalArgv.push(...argv);

    let proc;
    try {
      proc = Gio.Subprocess.new(
        finalArgv,
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
      );
    } catch (error) {
      resolve({ok: false, status: -1, stdout: '', stderr: '', error: error.message});
      return;
    }

    proc.communicate_utf8_async(null, null, (self, result) => {
      try {
        const [, stdout, stderr] = self.communicate_utf8_finish(result);
        resolve({
          ok: true,
          status: self.get_exit_status(),
          stdout: stdout ?? '',
          stderr: stderr ?? '',
        });
      } catch (error) {
        resolve({ok: false, status: -1, stdout: '', stderr: '', error: error.message});
      }
    });
  });
}

/**
 * Spawn a long-lived program without waiting for it. Used for GUI helpers
 * such as Steam or Wine's uninstaller.
 */
export function runDetached(argv, env = {}) {
  try {
    if (Object.keys(env).length > 0) {
      const launcher = new Gio.SubprocessLauncher({
        flags: Gio.SubprocessFlags.NONE,
      });
      for (const [key, value] of Object.entries(env))
        launcher.setenv(key, String(value), true);
      launcher.spawnv(argv);
    } else {
      Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
    }
    return true;
  } catch (error) {
    logError(error, 'UninstallHub: failed to spawn ' + argv.join(' '));
    return false;
  }
}

export function findProgram(name) {
  return GLib.find_program_in_path(name);
}

export function shellParse(command) {
  try {
    return GLib.shell_parse_argv(command);
  } catch (error) {
    return [false, []];
  }
}

export function getString(appInfo, key) {
  if (!appInfo || typeof appInfo.get_string !== 'function')
    return null;
  try {
    return appInfo.get_string(key) || null;
  } catch (error) {
    return null;
  }
}

export function fileExists(path) {
  return !!path && GLib.file_test(path, GLib.FileTest.EXISTS);
}

/**
 * Read a UTF-8 text file. Returns null when it cannot be read.
 * @param {string} path
 * @returns {string|null}
 */
export function readTextFile(path) {
  if (!path)
    return null;
  try {
    const [ok, contents] = GLib.file_get_contents(path);
    if (!ok)
      return null;
    if (typeof TextDecoder === 'function')
      return new TextDecoder('utf-8').decode(contents);
    return String(contents);
  } catch (error) {
    return null;
  }
}

/**
 * List file names inside a directory. Missing directories yield an empty list.
 * @param {string} path
 * @returns {string[]}
 */
export function listDirectory(path) {
  if (!path)
    return [];
  let dir = null;
  try {
    dir = GLib.Dir.open(path, 0);
    const names = [];
    let name = null;
    while ((name = dir.read_name()) !== null)
      names.push(name);
    return names;
  } catch (error) {
    return [];
  } finally {
    if (dir)
      dir.close();
  }
}

export function deleteFile(path) {
  if (!path)
    return false;
  try {
    Gio.File.new_for_path(path).delete(null);
    return true;
  } catch (error) {
    return false;
  }
}

export function basename(path) {
  return path ? GLib.path_get_basename(path) : '';
}

export function stripDesktopSuffix(value) {
  return (value ?? '').replace(/\.desktop$/i, '');
}

export function isUnder(path, directory) {
  if (!path || !directory)
    return false;
  const normalizedPath = GLib.canonicalize_filename(path, '/');
  const normalizedDir = GLib.canonicalize_filename(directory, '/');
  return normalizedPath === normalizedDir || normalizedPath.startsWith(normalizedDir + '/');
}

export function format(template, ...values) {
  let index = 0;
  return String(template).replace(/%s/g, () => String(values[index++] ?? ''));
}

export function truncate(text, max = 500) {
  const value = String(text ?? '').trim();
  if (value.length <= max)
    return value;
  return value.slice(0, max - 1) + '…';
}

export function launchUri(uri) {
  try {
    return Gio.AppInfo.launch_default_for_uri(uri, null);
  } catch (error) {
    logError(error, 'UninstallHub: failed to launch ' + uri);
    return false;
  }
}

export function openSoftware(name, appId) {
  const software = findProgram('gnome-software');
  if (software) {
    const args = [software];
    if (name)
      args.push(`--search=${name}`);
    if (runDetached(args))
      return true;
  }

  if (appId && launchUri(`appstream://${appId}`))
    return true;

  return launchUri('appstream://');
}

export function homeDirectory() {
  return GLib.get_home_dir();
}
