import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export interface ToolInfo {
  available: boolean;
  version: string | null;
  path: string | null;
  error?: string;
}

export interface EnvironmentInfo {
  gcc: ToolInfo;
  gpp: ToolInfo;
  java: ToolInfo;
  javac: ToolInfo;
  javap: ToolInfo;
  python: ToolInfo;
  java_home: string | null;
}

const JDK_TOOLS = new Set(['java', 'javac', 'javap']);

function isExecutableFile(fullPath: string): boolean {
  try {
    const stat = fs.statSync(fullPath);
    if (!stat.isFile()) return false;
    if (process.platform !== 'win32') {
      fs.accessSync(fullPath, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function findInDirectory(dir: string, name: string): string | null {
  if (!dir) return null;
  const exts = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : [''];
  for (const ext of exts) {
    const fullPath = path.join(dir, `${name}${ext}`);
    if (isExecutableFile(fullPath)) {
      return fullPath;
    }
  }
  return null;
}

function findInPath(name: string): string | null {
  const pathEnv = process.env.PATH || '';
  for (const dir of pathEnv.split(path.delimiter)) {
    const found = findInDirectory(dir, name);
    if (found) return found;
  }
  return null;
}

function isValidJdkHome(dir: string): boolean {
  if (!dir) return false;
  const binDir = path.join(dir, 'bin');
  return Boolean(findInDirectory(binDir, 'javac') && findInDirectory(binDir, 'java'));
}

export function resolveJavaHome(): string | null {
  const candidates: string[] = [];

  if (process.env.JAVA_HOME) candidates.push(process.env.JAVA_HOME);
  if (process.env.JDK_HOME) candidates.push(process.env.JDK_HOME);

  // Inspect realpath of javac / java on PATH (e.g. /usr/bin/javac -> /usr/lib/jvm/.../bin/javac)
  for (const tool of ['javac', 'java', 'javap']) {
    const found = findInPath(tool);
    if (found) {
      try {
        const real = fs.realpathSync(found);
        const binDir = path.dirname(real);
        if (path.basename(binDir) === 'bin') {
          candidates.push(path.dirname(binDir));
        }
      } catch {
        const binDir = path.dirname(found);
        if (path.basename(binDir) === 'bin') {
          candidates.push(path.dirname(binDir));
        }
      }
    }
  }

  // Standard system JDK install locations
  const roots =
    process.platform === 'win32'
      ? [
          path.join(process.env['ProgramFiles'] || 'C:\\Program Files', 'Java'),
          path.join(process.env['ProgramFiles'] || 'C:\\Program Files', 'Eclipse Adoptium'),
          path.join(process.env['ProgramFiles'] || 'C:\\Program Files', 'Microsoft'),
        ]
      : ['/usr/lib/jvm', '/usr/java', '/opt/java', '/opt/jdk', '/Library/Java/JavaVirtualMachines'];

  for (const root of roots) {
    try {
      if (!fs.existsSync(root)) continue;
      if (isValidJdkHome(root)) {
        candidates.push(root);
      }
      for (const entry of fs.readdirSync(root)) {
        const full = path.join(root, entry);
        candidates.push(full);
        const macHome = path.join(full, 'Contents', 'Home');
        if (fs.existsSync(macHome)) candidates.push(macHome);
      }
    } catch {
      // Ignore unreadable directories
    }
  }

  for (const candidate of candidates) {
    if (isValidJdkHome(candidate)) {
      if (!process.env.JAVA_HOME) {
        process.env.JAVA_HOME = candidate;
      }
      return candidate;
    }
  }

  return null;
}

export function whichTool(name: string): string | null {
  if (JDK_TOOLS.has(name)) {
    const javaHome = resolveJavaHome();
    if (javaHome) {
      const inHome = findInDirectory(path.join(javaHome, 'bin'), name);
      if (inHome) return inHome;
    }
  }

  const onPath = findInPath(name);
  if (onPath) return onPath;

  if (process.platform !== 'win32') {
    for (const dir of ['/usr/local/bin', '/usr/bin', '/bin']) {
      const found = findInDirectory(dir, name);
      if (found) return found;
    }
  }

  return null;
}

export function findJavap(): string | null {
  return whichTool('javap');
}

export function getSanitizedExecEnv(workdir?: string): NodeJS.ProcessEnv {
  const pathParts = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const javaHome = resolveJavaHome();
  if (javaHome) {
    const jdkBin = path.join(javaHome, 'bin');
    if (!pathParts.includes(jdkBin)) {
      pathParts.unshift(jdkBin);
    }
  }

  const env: NodeJS.ProcessEnv = {
    PATH: pathParts.join(path.delimiter),
    LANG: process.env.LANG || 'en_US.UTF-8',
    LC_ALL: process.env.LC_ALL || 'en_US.UTF-8',
  };

  if (javaHome) {
    env.JAVA_HOME = javaHome;
  }

  if (workdir) {
    env.HOME = workdir;
    env.TMPDIR = workdir;
    env.TEMP = workdir;
    env.TMP = workdir;
  }

  return env;
}

export function checkTool(name: string, args: string[] = ['--version']): ToolInfo {
  const toolPath = whichTool(name);
  if (!toolPath) {
    return { available: false, version: null, path: null };
  }
  try {
    const res = spawnSync(toolPath, args, {
      encoding: 'utf-8',
      timeout: 5000,
      env: getSanitizedExecEnv(),
    });
    if (res.error || res.status !== 0) {
      const msg = res.error?.message || (res.stderr || '').trim() || `Exit code ${res.status}`;
      return { available: false, version: null, path: toolPath, error: msg };
    }
    const combined = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
    const versionLine = combined.split(/\r?\n/).find((l) => l.trim().length > 0) || 'available';
    return { available: true, version: versionLine.trim(), path: toolPath };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return { available: false, version: null, path: null, error: message };
  }
}

export function checkEnvironment(): EnvironmentInfo {
  const javaHome = resolveJavaHome();
  return {
    gcc: checkTool('gcc', ['--version']),
    gpp: checkTool('g++', ['--version']),
    java: checkTool('java', ['-version']),
    javac: checkTool('javac', ['-version']),
    javap: checkTool('javap', ['-version']),
    python: checkTool('python3', ['--version']),
    java_home: javaHome,
  };
}
