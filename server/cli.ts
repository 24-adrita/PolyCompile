#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { CompilerService } from './compilerService.ts';
import { checkEnvironment } from './environment.ts';

type Lang = 'c' | 'cpp' | 'java';

function inferLanguage(filePath: string, explicitLang?: string): Lang | null {
  if (explicitLang) {
    if (explicitLang === 'c' || explicitLang === 'cpp' || explicitLang === 'java') {
      return explicitLang;
    }
    return null;
  }
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.c') return 'c';
  if (ext === '.cpp' || ext === '.cc' || ext === '.cxx') return 'cpp';
  if (ext === '.java') return 'java';
  return null;
}

function readPipedStdin(): string {
  if (process.stdin.isTTY) return '';
  try {
    return fs.readFileSync(0, 'utf-8');
  } catch {
    return '';
  }
}

function printHelp() {
  console.log(
    [
      'PolyCompile CLI — Multi-Language Compiler & 6-Phase Analyzer',
      '',
      'Usage:',
      '  polycompile --run <file> [--lang c|cpp|java] [--stdin <text>] [--json]',
      '  polycompile --analyze <file> [--lang c|cpp|java] [--json]',
      '  polycompile --env',
      '  polycompile --help',
    ].join('\n')
  );
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    printHelp();
    process.exit(0);
  }

  if (args.includes('--env')) {
    console.log(JSON.stringify(checkEnvironment(), null, 2));
    process.exit(0);
  }

  let mode: 'run' | 'analyze' | null = null;
  let filePath = '';
  let explicitLang: string | undefined;
  let stdinArg: string | undefined;
  let jsonOutput = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--run' || arg === '-r') {
      mode = 'run';
      if (args[i + 1] && !args[i + 1].startsWith('-')) {
        filePath = args[i + 1];
        i += 1;
      }
    } else if (arg === '--analyze' || arg === '-a') {
      mode = 'analyze';
      if (args[i + 1] && !args[i + 1].startsWith('-')) {
        filePath = args[i + 1];
        i += 1;
      }
    } else if (arg === '--lang' || arg === '-l') {
      explicitLang = args[i + 1];
      i += 1;
    } else if (arg === '--stdin' || arg === '-i') {
      stdinArg = args[i + 1] ?? '';
      i += 1;
    } else if (arg === '--json') {
      jsonOutput = true;
    } else if (!arg.startsWith('-') && !filePath) {
      filePath = arg;
    } else {
      console.error(`Unknown option: ${arg}`);
      process.exit(2);
    }
  }

  if (!mode) mode = 'run';
  if (!filePath) {
    console.error('Error: Missing source file path.');
    printHelp();
    process.exit(2);
  }

  const resolvedPath = path.resolve(process.cwd(), filePath);
  if (!fs.existsSync(resolvedPath)) {
    console.error(`Error: File not found: ${filePath}`);
    process.exit(1);
  }

  const language = inferLanguage(resolvedPath, explicitLang);
  if (!language) {
    console.error('Error: Could not determine language (use --lang c|cpp|java or .c/.cpp/.java extension).');
    process.exit(2);
  }

  const code = fs.readFileSync(resolvedPath, 'utf-8');
  const service = new CompilerService();

  if (mode === 'analyze') {
    const analysis = service.analyze(language, code);
    if (jsonOutput) {
      console.log(JSON.stringify(analysis, null, 2));
    } else {
      console.log(`Language: ${analysis.language} | Status: ${analysis.status || (analysis.success ? 'PASSED' : 'FAILED')} | Success: ${analysis.success}`);
      for (const phase of analysis.phases) {
        const status = phase.status || (phase.success ? 'PASSED' : 'FAILED');
        console.log(`[Phase ${phase.phase_number}: ${phase.phase_name}] ${status} — ${phase.description}`);
        if (phase.errors.length > 0) {
          for (const err of phase.errors) console.log(`  Error: ${err}`);
        }
        if (phase.warnings && phase.warnings.length > 0) {
          for (const warn of phase.warnings) console.log(`  Warning: ${warn}`);
        }
      }
    }
    process.exit(analysis.success ? 0 : 1);
  }

  const stdinData = stdinArg !== undefined ? stdinArg : readPipedStdin();
  const result = await service.execute(language, code, stdinData);

  if (jsonOutput) {
    console.log(JSON.stringify(result, null, 2));
    process.exit(result.success ? 0 : 1);
  }

  if (result.compilation_error) {
    console.error(result.compilation_error);
    process.exit(result.exit_code !== 0 ? result.exit_code : 1);
  }

  if (result.stdout) {
    process.stdout.write(result.stdout);
    if (!result.stdout.endsWith('\n')) process.stdout.write('\n');
  }
  if (result.stderr) {
    process.stderr.write(result.stderr);
    if (!result.stderr.endsWith('\n')) process.stderr.write('\n');
  }

  process.exit(result.success ? 0 : (result.exit_code > 0 ? result.exit_code : 1));
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
