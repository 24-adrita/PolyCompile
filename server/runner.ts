import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureJdkAvailable, getJdkSearchSummary, getSanitizedExecEnv, whichTool } from './environment.ts';
import type { ExecuteResponse } from './types.ts';

const MAX_OUTPUT = 100_000;
const COMPILE_TIMEOUT_MS = 15_000;
const EXEC_TIMEOUT_MS = 15_000;

interface SpawnCaptureResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  timedOut: boolean;
  outputLimitExceeded: boolean;
  signal: NodeJS.Signals | null;
  spawnError?: string;
  durationMs: number;
}

function sanitizePaths(text: string, tmpdir: string, replacementName?: string): string {
  if (!text) return text;
  const escaped = tmpdir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const withSep = new RegExp(`${escaped}[\\\\/]?`, 'g');
  return text.replace(withSep, replacementName ? `${replacementName}: ` : '');
}

function killProcessTree(pid: number | undefined) {
  if (!pid || pid <= 0) return;
  try {
    if (process.platform !== 'win32') {
      process.kill(-pid, 'SIGKILL');
    } else {
      process.kill(pid, 'SIGKILL');
    }
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Process already exited
    }
  }
}

function spawnWithLimits(
  cmd: string,
  args: string[],
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    stdinData?: string;
    timeoutMs: number;
    maxOutputBytes: number;
  }
): Promise<SpawnCaptureResult> {
  return new Promise((resolve) => {
    const start = performance.now();
    let stdout = '';
    let stderr = '';
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let timedOut = false;
    let outputLimitExceeded = false;
    let settled = false;

    const child = spawn(cmd, args, {
      cwd: options.cwd,
      env: options.env,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const finish = (code: number | null, signal: NodeJS.Signals | null, spawnError?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        stdout,
        stderr,
        exitCode: code ?? -1,
        timedOut,
        outputLimitExceeded,
        signal,
        spawnError,
        durationMs: performance.now() - start,
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child.pid);
    }, options.timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdoutBytes < options.maxOutputBytes) {
        const remaining = options.maxOutputBytes - stdoutBytes;
        const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
        stdout += slice.toString('utf-8');
        stdoutBytes += slice.length;
      }
      if (stdoutBytes >= options.maxOutputBytes && !outputLimitExceeded) {
        outputLimitExceeded = true;
        killProcessTree(child.pid);
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrBytes < options.maxOutputBytes) {
        const remaining = options.maxOutputBytes - stderrBytes;
        const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
        stderr += slice.toString('utf-8');
        stderrBytes += slice.length;
      }
      if (stderrBytes >= options.maxOutputBytes && !outputLimitExceeded) {
        outputLimitExceeded = true;
        killProcessTree(child.pid);
      }
    });

    child.on('error', (err: Error) => {
      finish(-1, null, err.message);
    });

    child.on('close', (code, signal) => {
      finish(code, signal);
    });

    child.stdin?.on('error', () => {
      // Ignore EPIPE when child exits before consuming stdin
    });
    if (options.stdinData !== undefined && options.stdinData.length > 0) {
      child.stdin?.write(options.stdinData);
    }
    child.stdin?.end();
  });
}

export function stripJavaCommentsAndStrings(code: string): string {
  let out = '';
  let i = 0;
  const n = code.length;
  while (i < n) {
    const ch = code[i];
    const nxt = i + 1 < n ? code[i + 1] : '';
    if (ch === '/' && nxt === '/') {
      while (i < n && code[i] !== '\n') i += 1;
      out += ' ';
      continue;
    }
    if (ch === '/' && nxt === '*') {
      i += 2;
      while (i < n - 1 && !(code[i] === '*' && code[i + 1] === '/')) {
        if (code[i] === '\n') out += '\n';
        i += 1;
      }
      i += 2;
      out += ' ';
      continue;
    }
    if (ch === '"' && nxt === '"' && code[i + 2] === '"') {
      i += 3;
      while (i < n) {
        if (code[i] === '\\') {
          i += 2;
          continue;
        }
        if (code[i] === '"' && code[i + 1] === '"' && code[i + 2] === '"') {
          i += 3;
          break;
        }
        i += 1;
      }
      out += ' "" ';
      continue;
    }
    if (ch === '"' || ch === "'") {
      const q = ch;
      i += 1;
      while (i < n && code[i] !== '\n') {
        if (code[i] === '\\') {
          i += 2;
          continue;
        }
        if (code[i] === q) {
          i += 1;
          break;
        }
        i += 1;
      }
      out += ' "" ';
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

export function extractJavaEntryMeta(code: string): {
  className: string;
  entryClassName: string;
  packageName: string | null;
  fqcn: string;
} {
  const clean = stripJavaCommentsAndStrings(code);
  const pkgMatch = clean.match(/\bpackage\s+([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)\s*;/);
  const packageName = pkgMatch ? pkgMatch[1] : null;

  // Scan top-level (brace depth 0) type declarations accurately so inner/nested classes never shadow outer classes
  const topLevelTypes: Array<{ name: string; isPublic: boolean; start: number; end: number }> = [];
  const typeRe = /\b((?:(?:public|final|abstract|sealed|non-sealed|strictfp)\s+)*)(class|record|enum|interface)\s+([A-Za-z_][A-Za-z0-9_]*)/g;
  let depth = 0;
  let i = 0;
  while (i < clean.length) {
    const ch = clean[i];
    if (ch === '{') {
      depth += 1;
      i += 1;
      continue;
    }
    if (ch === '}') {
      depth = Math.max(0, depth - 1);
      i += 1;
      continue;
    }
    if (depth === 0) {
      typeRe.lastIndex = i;
      const m = typeRe.exec(clean);
      if (m && m.index === i) {
        const mods = m[1] || '';
        const name = m[3];
        const isPublic = /\bpublic\b/.test(mods);
        // Find matching closing brace of this top-level type
        let braceIdx = clean.indexOf('{', m.index + m[0].length);
        let endIdx = clean.length;
        if (braceIdx >= 0) {
          let d = 0;
          for (let j = braceIdx; j < clean.length; j += 1) {
            if (clean[j] === '{') d += 1;
            else if (clean[j] === '}') {
              d -= 1;
              if (d === 0) {
                endIdx = j;
                break;
              }
            }
          }
          i = endIdx + 1;
        } else {
          i = m.index + m[0].length;
        }
        topLevelTypes.push({ name, isPublic, start: m.index, end: endIdx });
        continue;
      }
    }
    i += 1;
  }

  const publicType = topLevelTypes.find((t) => t.isPublic);
  const entryCandidates = [
    ...clean.matchAll(/\b(?:(?:public|static|final|strictfp|synchronized)\s+)*void\s+main\s*\(\s*String\b/g),
  ];
  const preferredMain =
    entryCandidates.find((m) => /\bstatic\b/.test(m[0])) ??
    entryCandidates[0] ??
    clean.match(/\b(?:public\s+|static\s+)*void\s+main\s*\(/);
  const mainIdx = preferredMain?.index ?? clean.search(/\bmain\s*\(/);

  let entryClassName = '';
  if (mainIdx >= 0) {
    const enclosing = topLevelTypes.find((t) => mainIdx >= t.start && mainIdx <= t.end);
    if (enclosing) {
      entryClassName = enclosing.name;
    }
  }

  const className = publicType?.name || entryClassName || topLevelTypes[0]?.name || 'Main';
  if (!entryClassName) entryClassName = className;
  const fqcn = packageName ? `${packageName}.${entryClassName}` : entryClassName;
  return { className, entryClassName, packageName, fqcn };
}

export async function runProgram(language: string, code: string, stdinData = ''): Promise<ExecuteResponse> {
  if (code.trim().length === 0) {
    return {
      language,
      success: false,
      stdout: '',
      stderr: 'Source code cannot be empty.',
      exit_code: -1,
      execution_time_ms: 0.0,
      compilation_error: 'Source code cannot be empty.',
    };
  }

  const tmpdir = fs.mkdtempSync(path.join(os.tmpdir(), 'polycompile-run-'));
  try {
    if (language === 'c') {
      return await runC(tmpdir, code, stdinData);
    }
    if (language === 'cpp') {
      return await runCpp(tmpdir, code, stdinData);
    }
    if (language === 'java') {
      return await runJava(tmpdir, code, stdinData);
    }
    return {
      language,
      success: false,
      stdout: '',
      stderr: `Unsupported language: ${language}`,
      exit_code: -1,
      execution_time_ms: 0.0,
    };
  } catch (err: unknown) {
    const message = sanitizePaths(err instanceof Error ? err.message : String(err), tmpdir);
    return {
      language,
      success: false,
      stdout: '',
      stderr: message,
      exit_code: -1,
      execution_time_ms: 0.0,
    };
  } finally {
    fs.rmSync(tmpdir, { recursive: true, force: true });
  }
}

async function runC(tmpdir: string, code: string, stdinData: string): Promise<ExecuteResponse> {
  const gccPath = whichTool('gcc');
  if (!gccPath) {
    return {
      language: 'c',
      success: false,
      stdout: '',
      stderr: 'gcc is not installed or not in PATH',
      exit_code: -1,
      execution_time_ms: 0.0,
      compilation_error: 'gcc not found in PATH',
    };
  }

  const srcName = 'source.c';
  const exeName = process.platform === 'win32' ? 'source.exe' : 'source';
  fs.writeFileSync(path.join(tmpdir, srcName), code, 'utf-8');
  const env = getSanitizedExecEnv(tmpdir);

  const comp = await spawnWithLimits(gccPath, [srcName, '-o', exeName, '-lm'], {
    cwd: tmpdir,
    env,
    timeoutMs: COMPILE_TIMEOUT_MS,
    maxOutputBytes: MAX_OUTPUT,
  });

  if (comp.timedOut) {
    return {
      language: 'c',
      success: false,
      stdout: '',
      stderr: 'GCC compilation timed out (15s)',
      exit_code: -1,
      execution_time_ms: comp.durationMs,
      compilation_error: 'GCC compilation timed out (15s)',
    };
  }

  if (comp.exitCode !== 0) {
    const errText = sanitizePaths((comp.stderr || comp.spawnError || 'GCC compilation failed').trim(), tmpdir);
    return {
      language: 'c',
      success: false,
      stdout: '',
      stderr: errText,
      exit_code: comp.exitCode,
      execution_time_ms: 0.0,
      compilation_error: errText,
    };
  }

  return runExecutable(path.join(tmpdir, exeName), tmpdir, env, stdinData, 'c');
}

async function runCpp(tmpdir: string, code: string, stdinData: string): Promise<ExecuteResponse> {
  const gppPath = whichTool('g++');
  if (!gppPath) {
    return {
      language: 'cpp',
      success: false,
      stdout: '',
      stderr: 'g++ is not installed or not in PATH',
      exit_code: -1,
      execution_time_ms: 0.0,
      compilation_error: 'g++ not found in PATH',
    };
  }

  const srcName = 'source.cpp';
  const exeName = process.platform === 'win32' ? 'source.exe' : 'source';
  fs.writeFileSync(path.join(tmpdir, srcName), code, 'utf-8');
  const env = getSanitizedExecEnv(tmpdir);

  const comp = await spawnWithLimits(gppPath, ['-std=c++17', srcName, '-o', exeName], {
    cwd: tmpdir,
    env,
    timeoutMs: COMPILE_TIMEOUT_MS,
    maxOutputBytes: MAX_OUTPUT,
  });

  if (comp.timedOut) {
    return {
      language: 'cpp',
      success: false,
      stdout: '',
      stderr: 'G++ compilation timed out (15s)',
      exit_code: -1,
      execution_time_ms: comp.durationMs,
      compilation_error: 'G++ compilation timed out (15s)',
    };
  }

  if (comp.exitCode !== 0) {
    const errText = sanitizePaths((comp.stderr || comp.spawnError || 'G++ compilation failed').trim(), tmpdir);
    return {
      language: 'cpp',
      success: false,
      stdout: '',
      stderr: errText,
      exit_code: comp.exitCode,
      execution_time_ms: 0.0,
      compilation_error: errText,
    };
  }

  return runExecutable(path.join(tmpdir, exeName), tmpdir, env, stdinData, 'cpp');
}

async function runJava(tmpdir: string, code: string, stdinData: string): Promise<ExecuteResponse> {
  let javacPath = whichTool('javac');
  let javaPath = whichTool('java');
  let provisionError: string | undefined;
  if (!javacPath || !javaPath) {
    const prov = await ensureJdkAvailable();
    provisionError = prov.error;
    javacPath = whichTool('javac');
    javaPath = whichTool('java');
  }
  if (!javacPath || !javaPath) {
    const detail = provisionError || getJdkSearchSummary();
    return {
      language: 'java',
      success: false,
      stdout: '',
      stderr: `JDK compiler (javac) / runtime (java) not found. ${detail}`,
      exit_code: -1,
      execution_time_ms: 0.0,
      compilation_error: `JDK compiler (javac) / runtime (java) not found. ${detail}`,
    };
  }

  const { className, fqcn } = extractJavaEntryMeta(code);
  const srcName = `${className}.java`;
  fs.writeFileSync(path.join(tmpdir, srcName), code, 'utf-8');
  const env = getSanitizedExecEnv(tmpdir);

  const comp = await spawnWithLimits(javacPath, ['-encoding', 'UTF-8', '-d', '.', srcName], {
    cwd: tmpdir,
    env,
    timeoutMs: COMPILE_TIMEOUT_MS,
    maxOutputBytes: MAX_OUTPUT,
  });

  if (comp.timedOut) {
    return {
      language: 'java',
      success: false,
      stdout: '',
      stderr: 'javac compilation timed out (15s)',
      exit_code: -1,
      execution_time_ms: comp.durationMs,
      compilation_error: 'javac compilation timed out (15s)',
    };
  }

  if (comp.exitCode !== 0) {
    const errText = sanitizePaths(
      (comp.stderr || comp.stdout || comp.spawnError || 'javac compilation failed').trim(),
      tmpdir
    );
    return {
      language: 'java',
      success: false,
      stdout: '',
      stderr: errText,
      exit_code: comp.exitCode,
      execution_time_ms: 0.0,
      compilation_error: errText,
    };
  }

  const run = await spawnWithLimits(javaPath, ['-Xmx256m', '-cp', '.', fqcn], {
    cwd: tmpdir,
    env,
    stdinData,
    timeoutMs: EXEC_TIMEOUT_MS,
    maxOutputBytes: MAX_OUTPUT,
  });

  return buildRunResponse('java', tmpdir, run);
}

async function runExecutable(
  exe: string,
  tmpdir: string,
  env: NodeJS.ProcessEnv,
  stdinData: string,
  language: string
): Promise<ExecuteResponse> {
  const run = await spawnWithLimits(exe, [], {
    cwd: tmpdir,
    env,
    stdinData,
    timeoutMs: EXEC_TIMEOUT_MS,
    maxOutputBytes: MAX_OUTPUT,
  });

  return buildRunResponse(language, tmpdir, run);
}

function buildRunResponse(language: string, tmpdir: string, run: SpawnCaptureResult): ExecuteResponse {
  const stdout = sanitizePaths(run.stdout, tmpdir);
  let stderr = sanitizePaths(run.stderr, tmpdir);

  if (run.timedOut) {
    const note = 'Execution timed out after 15s';
    stderr = stderr ? `${stderr.trimEnd()}\n${note}` : note;
    return {
      language,
      success: false,
      stdout,
      stderr,
      exit_code: -1,
      execution_time_ms: run.durationMs,
    };
  }

  if (run.outputLimitExceeded) {
    const note = `Output truncated: exceeded maximum limit of ${MAX_OUTPUT} bytes`;
    stderr = stderr ? `${stderr.trimEnd()}\n${note}` : note;
    return {
      language,
      success: false,
      stdout,
      stderr,
      exit_code: -1,
      execution_time_ms: run.durationMs,
    };
  }

  if (run.spawnError) {
    stderr = stderr ? `${stderr.trimEnd()}\n${run.spawnError}` : run.spawnError;
  } else if (run.exitCode !== 0 && run.signal && !stderr) {
    stderr = `Process terminated by signal ${run.signal}`;
  }

  return {
    language,
    success: run.exitCode === 0,
    stdout,
    stderr,
    exit_code: run.exitCode,
    execution_time_ms: run.durationMs,
  };
}
