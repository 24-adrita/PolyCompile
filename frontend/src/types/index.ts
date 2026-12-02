export interface Token {
  token_type: string;
  lexeme: string;
  line: number;
  column: number;
}

export interface SymbolEntry {
  name: string;
  type: string;
  scope: string;
  declared_at: number;
  used_at: number[];
}

export interface PhaseResult {
  phase_number: number;
  phase_name: string;
  success: boolean;
  description: string;
  result: any;
  explanation: string;
  errors: string[];
}

export interface AnalyzeResponse {
  language: string;
  success: boolean;
  phases: PhaseResult[];
  errors: string[];
}

export interface ExecuteResponse {
  language: string;
  success: boolean;
  stdout: string;
  stderr: string;
  exit_code: number;
  execution_time_ms: number;
  compilation_error?: string;
}

export interface Language {
  id: string;
  name: string;
  extension: string;
  example: string;
}
