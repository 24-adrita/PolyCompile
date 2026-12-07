import { analyzeC, analyzeCpp, analyzeJava } from './compilerPhases.ts';
import { runProgram } from './runner.ts';
import type { AnalyzeResponse, ExecuteResponse } from './types.ts';

export class CompilerService {
  analyze(language: 'c' | 'cpp' | 'java', code: string): AnalyzeResponse {
    if (language === 'c') return analyzeC(code);
    if (language === 'cpp') return analyzeCpp(code);
    return analyzeJava(code);
  }

  async execute(language: 'c' | 'cpp' | 'java', code: string, stdin = ''): Promise<ExecuteResponse> {
    return runProgram(language, code, stdin);
  }
}
