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

export interface SyntaxValidationCheck {
  check: string;
  passed: boolean;
  detail: string;
}

export interface SyntaxErrorDetail {
  line: number;
  column: number;
  message: string;
}

export interface SyntaxAnalysisResult {
  status: 'valid' | 'invalid';
  summary: {
    functions: number;
    classes_or_structs: number;
    declarations: number;
    control_flow_statements: number;
    total_statements: number;
  };
  constructs: string[];
  validations: SyntaxValidationCheck[];
  syntax_errors: SyntaxErrorDetail[];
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
