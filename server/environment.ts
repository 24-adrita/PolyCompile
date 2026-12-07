import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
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
let autoProvisionPromise: Promise<{ ok: boolean; javaHome: string | null; error?: string }> | null = null;

function cleanEnvPath(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/^["']|["']$/g, '');
  return trimmed.length > 0 ? trimmed : null;
}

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

function hasJavapInHome(dir: string): boolean {
  return Boolean(findInDirectory(path.join(dir, 'bin'), 'javap'));
}

export function getManagedJdkDir(): string {
  const override = cleanEnvPath(process.env.POLYCOMPILE_MANAGED_JDK_DIR);
  if (override) return path.resolve(override);
  return path.join(os.homedir(), '.local', 'share', 'polycompile', 'jdk');
}

function collectCandidateHomesFromRoots(roots: string[], candidates: string[]) {
  for (const root of roots) {
    try {
      if (!root || !fs.existsSync(root)) continue;
      if (isValidJdkHome(root)) {
        candidates.push(root);
      }
      const macRootHome = path.join(root, 'Contents', 'Home');
      if (isValidJdkHome(macRootHome)) {
        candidates.push(macRootHome);
      }
      const libexecHome = path.join(root, 'libexec', 'openjdk.jdk', 'Contents', 'Home');
      if (isValidJdkHome(libexecHome)) {
        candidates.push(libexecHome);
      }
      for (const entry of fs.readdirSync(root)) {
        const full = path.join(root, entry);
        candidates.push(full);
        const macHome = path.join(full, 'Contents', 'Home');
        if (fs.existsSync(macHome)) candidates.push(macHome);
        const brewHome = path.join(full, 'libexec', 'openjdk.jdk', 'Contents', 'Home');
        if (fs.existsSync(brewHome)) candidates.push(brewHome);
      }
    } catch {
      // Ignore unreadable directories
    }
  }
}

export function resolveJavaHome(): string | null {
  const candidates: string[] = [];

  for (const envKey of ['POLYCOMPILE_JDK_HOME', 'POLYCOMPILE_JAVA_HOME', 'JAVA_HOME', 'JDK_HOME']) {
    const val = cleanEnvPath(process.env[envKey]);
    if (val) candidates.push(val);
  }

  for (const toolEnv of ['JAVAC_PATH', 'JAVA_PATH', 'JAVAP_PATH']) {
    const toolFile = cleanEnvPath(process.env[toolEnv]);
    if (toolFile && isExecutableFile(toolFile)) {
      const binDir = path.dirname(toolFile);
      if (path.basename(binDir) === 'bin') {
        candidates.push(path.dirname(binDir));
      }
    }
  }

  // Inspect realpath of javac / java / javap on PATH (e.g. /usr/bin/javac -> /usr/lib/jvm/.../bin/javac)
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

  // Portable user-space JDK locations (SDKMAN, IntelliJ/JetBrains .jdks, managed PolyCompile JDK)
  const homeDir = os.homedir();
  const userRoots = [
    getManagedJdkDir(),
    path.join(homeDir, '.local', 'jdk'),
    path.join(homeDir, '.jdks'),
    path.join(homeDir, '.sdkman', 'candidates', 'java', 'current'),
    path.join(homeDir, '.sdkman', 'candidates', 'java'),
  ];
  collectCandidateHomesFromRoots(userRoots, candidates);

  // Standard system JDK install locations
  const systemRoots =
    process.platform === 'win32'
      ? [
          path.join(process.env['ProgramFiles'] || 'C:\\Program Files', 'Java'),
          path.join(process.env['ProgramFiles'] || 'C:\\Program Files', 'Eclipse Adoptium'),
          path.join(process.env['ProgramFiles'] || 'C:\\Program Files', 'Microsoft'),
          path.join(process.env['ProgramFiles'] || 'C:\\Program Files', 'Zulu'),
          path.join(process.env['ProgramFiles'] || 'C:\\Program Files', 'BellSoft'),
        ]
      : [
          '/usr/lib/jvm',
          '/usr/java',
          '/opt/java',
          '/opt/jdk',
          '/opt/homebrew/opt',
          '/usr/local/opt',
          '/Library/Java/JavaVirtualMachines',
        ];
  collectCandidateHomesFromRoots(systemRoots, candidates);

  const valid = candidates.filter((c) => isValidJdkHome(c));
  const best = valid.find((c) => hasJavapInHome(c)) ?? valid[0] ?? null;

  if (best && !cleanEnvPath(process.env.JAVA_HOME)) {
    process.env.JAVA_HOME = best;
  }

  return best;
}

export function getJdkSearchSummary(): string {
  return [
    'Checked POLYCOMPILE_JDK_HOME, JAVA_HOME, JDK_HOME, JAVAC_PATH/JAVA_PATH, PATH,',
    `user JDK paths (~/.local/share/polycompile/jdk, ~/.jdks, ~/.sdkman),`,
    `and system JVM directories (/usr/lib/jvm, /opt/java, /opt/jdk).`,
    'Install OpenJDK 17+ or set POLYCOMPILE_JDK_HOME / JAVA_HOME.',
  ].join(' ');
}

export async function ensureJdkAvailable(): Promise<{ ok: boolean; javaHome: string | null; error?: string }> {
  const existing = resolveJavaHome();
  if (existing) {
    return { ok: true, javaHome: existing };
  }
  if (process.env.POLYCOMPILE_AUTO_JDK === 'false' || process.env.POLYCOMPILE_AUTO_JDK === '0') {
    return { ok: false, javaHome: null, error: getJdkSearchSummary() };
  }
  if (autoProvisionPromise) {
    return autoProvisionPromise;
  }

  autoProvisionPromise = (async () => {
    const osName =
      process.platform === 'linux'
        ? 'linux'
        : process.platform === 'darwin'
          ? 'mac'
          : process.platform === 'win32'
            ? 'windows'
            : null;
    const archName =
      process.arch === 'x64' ? 'x64' : process.arch === 'arm64' ? 'aarch64' : null;
    if (!osName || !archName || osName === 'windows') {
      return { ok: false, javaHome: null, error: getJdkSearchSummary() };
    }

    const targetDir = getManagedJdkDir();
    const tmpParent = fs.mkdtempSync(path.join(os.tmpdir(), 'polycompile-jdk-'));
    const archivePath = path.join(tmpParent, 'jdk.tar.gz');
    const stageDir = path.join(tmpParent, 'extracted');

    try {
      const url = `https://api.adoptium.net/v3/binary/latest/21/ga/${osName}/${archName}/jdk/hotspot/normal/eclipse`;
      const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(60_000) });
      if (!res.ok || !res.body) {
        return {
          ok: false,
          javaHome: null,
          error: `JDK auto-download failed (HTTP ${res.status}). ${getJdkSearchSummary()}`,
        };
      }
      const buf = Buffer.from(await res.arrayBuffer());
      fs.writeFileSync(archivePath, buf);
      fs.mkdirSync(stageDir, { recursive: true });
      const tar = spawnSync('tar', ['-xzf', archivePath, '--strip-components=1', '-C', stageDir], {
        encoding: 'utf-8',
        timeout: 60_000,
      });
      if (tar.status !== 0 || !isValidJdkHome(stageDir)) {
        return {
          ok: false,
          javaHome: null,
          error: `Failed to extract JDK archive: ${(tar.stderr || '').trim()}. ${getJdkSearchSummary()}`,
        };
      }
      fs.mkdirSync(path.dirname(targetDir), { recursive: true });
      fs.rmSync(targetDir, { recursive: true, force: true });
      fs.renameSync(stageDir, targetDir);
      const resolved = resolveJavaHome();
      return resolved
        ? { ok: true, javaHome: resolved }
        : { ok: false, javaHome: null, error: getJdkSearchSummary() };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, javaHome: null, error: `${msg}. ${getJdkSearchSummary()}` };
    } finally {
      fs.rmSync(tmpParent, { recursive: true, force: true });
      autoProvisionPromise = null;
    }
  })();

  return autoProvisionPromise;
}

export function whichTool(name: string): string | null {
  const overrideMap: Record<string, string | undefined> = {
    javac: cleanEnvPath(process.env.JAVAC_PATH) ?? undefined,
    java: cleanEnvPath(process.env.JAVA_PATH) ?? undefined,
    javap: cleanEnvPath(process.env.JAVAP_PATH) ?? undefined,
  };
  const explicit = overrideMap[name];
  if (explicit && isExecutableFile(explicit)) {
    return explicit;
  }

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
    return {
      available: false,
      version: null,
      path: null,
      error: JDK_TOOLS.has(name) ? getJdkSearchSummary() : `${name} not found in PATH`,
    };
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
