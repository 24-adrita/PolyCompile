import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getSanitizedExecEnv, whichTool } from './environment.ts';
import { extractJavaEntryMeta } from './runner.ts';

export interface JavaCompilerDiagRaw {
  stage: 'parse' | 'analyze' | 'generate';
  kind: 'error' | 'warning' | 'note';
  code: string | null;
  line: number | null;
  column: number | null;
  message: string;
}

export interface JavaNativeAnalysis {
  available: boolean;
  parseOk: boolean;
  analyzeOk: boolean;
  generateOk: boolean;
  internalError?: string | null;
  diagnostics: JavaCompilerDiagRaw[];
  classNames?: string[];
  classDir?: string;
}

const ANALYZER_SOURCE = path.resolve(path.dirname(new URL(import.meta.url).pathname), 'java', 'PolyJavaAnalyzer.java');

function getAnalyzerCacheDir(): string {
  const candidates = [
    path.join(os.homedir(), '.local', 'share', 'polycompile', 'analyzer-v1'),
    path.join(os.tmpdir(), 'polycompile-analyzer-v1'),
  ];
  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      return dir;
    } catch {
      // Try next fallback
    }
  }
  return fs.mkdtempSync(path.join(os.tmpdir(), 'polycompile-analyzer-'));
}

function ensureAnalyzerCompiled(): string | null {
  const javacPath = whichTool('javac');
  if (!javacPath || !fs.existsSync(ANALYZER_SOURCE)) return null;

  const cacheDir = getAnalyzerCacheDir();
  const classFile = path.join(cacheDir, 'PolyJavaAnalyzer.class');

  let needsCompile = !fs.existsSync(classFile);
  if (!needsCompile) {
    try {
      const srcMtime = fs.statSync(ANALYZER_SOURCE).mtimeMs;
      const clsMtime = fs.statSync(classFile).mtimeMs;
      if (srcMtime > clsMtime) needsCompile = true;
    } catch {
      needsCompile = true;
    }
  }

  if (needsCompile) {
    const res = spawnSync(javacPath, ['-encoding', 'UTF-8', '-d', cacheDir, ANALYZER_SOURCE], {
      encoding: 'utf-8',
      timeout: 15_000,
      env: getSanitizedExecEnv(),
    });
    if (res.status !== 0 || !fs.existsSync(classFile)) {
      return null;
    }
  }

  return cacheDir;
}

export function runNativeJavaAnalyzer(code: string): JavaNativeAnalysis {
  const javaPath = whichTool('java');
  const classDir = ensureAnalyzerCompiled();
  if (!javaPath || !classDir) {
    return {
      available: false,
      parseOk: true,
      analyzeOk: true,
      generateOk: false,
      diagnostics: [],
    };
  }

  const tmpdir = fs.mkdtempSync(path.join(os.tmpdir(), 'polycompile-jcheck-'));
  try {
    const { className } = extractJavaEntryMeta(code);
    const srcName = `${className}.java`;
    const srcPath = path.join(tmpdir, srcName);
    const outDir = path.join(tmpdir, 'out');
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(srcPath, code, 'utf-8');

    const proc = spawnSync(
      javaPath,
      ['-Xmx256m', '-cp', classDir, 'PolyJavaAnalyzer', srcPath, '--out', outDir],
      {
        cwd: tmpdir,
        env: getSanitizedExecEnv(tmpdir),
        encoding: 'utf-8',
        timeout: 15_000,
      }
    );

    if (proc.error || proc.status !== 0) {
      return {
        available: false,
        parseOk: true,
        analyzeOk: true,
        generateOk: false,
        diagnostics: [],
      };
    }

    const rawOut = (proc.stdout || '').trim();
    const jsonLine = rawOut.split(/\r?\n/).reverse().find((l) => l.trim().startsWith('{'));
    if (!jsonLine) {
      return {
        available: false,
        parseOk: true,
        analyzeOk: true,
        generateOk: false,
        diagnostics: [],
      };
    }

    const parsed = JSON.parse(jsonLine) as JavaNativeAnalysis;
    return parsed;
  } catch {
    return {
      available: false,
      parseOk: true,
      analyzeOk: true,
      generateOk: false,
      diagnostics: [],
    };
  } finally {
    fs.rmSync(tmpdir, { recursive: true, force: true });
  }
}

export const LEXICAL_JAVAC_CODES = new Set([
  'compiler.err.unclosed.str.lit',
  'compiler.err.unclosed.char.lit',
  'compiler.err.unclosed.comment',
  'compiler.err.empty.char.lit',
  'compiler.err.illegal.char',
  'compiler.err.illegal.esc.char',
  'compiler.err.illegal.unicode.esc',
  'compiler.err.illegal.line.end.in.text.block',
  'compiler.err.malformed.fp.lit',
  'compiler.err.int.number.too.large',
  'compiler.err.fp.number.too.large',
  'compiler.err.fp.number.too.small',
  'compiler.err.illegal.underscore',
]);
