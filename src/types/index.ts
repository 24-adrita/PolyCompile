export type PhaseStatus =
  | 'NOT_STARTED'
  | 'RUNNING'
  | 'PASSED'
  | 'FAILED'
  | 'BLOCKED'
  | 'WARNING';

export type DiagnosticSeverity = 'error' | 'warning' | 'info';

export type DiagnosticCategory =
  | 'lexical'
  | 'syntax'
  | 'semantic'
  | 'ir'
  | 'optimization'
  | 'codegen'
  | 'environment';

export interface CompilerDiagnostic {
  id: string;
  language: 'c' | 'cpp' | 'java';
  phase: number;
  phase_name: string;
  category: DiagnosticCategory;
  severity: DiagnosticSeverity;
  message: string;
  filename: string;
  line: number | null;
  column: number | null;
  end_line: number | null;
  end_column: number | null;
  location_available: boolean;
  location: string;
  snippet: string | null;
  explanation: string;
  suggested_fix: string | null;
  source: string;
  code?: string | null;
}

export interface AnalysisSummary {
  total_errors: number;
  total_warnings: number;
  passed_phases: number;
  failed_phases: number;
  blocked_phases: number;
  warning_phases: number;
  errors_by_phase: Record<string, number>;
  warnings_by_phase: Record<string, number>;
}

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
  expected?: string;
  actual?: string;
  explanation?: string;
  suggested_fix?: string;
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
  status?: PhaseStatus;
  executed?: boolean;
  success: boolean;
  description: string;
  result: any;
  explanation: string;
  errors: string[];
  warnings?: string[];
  diagnostics?: CompilerDiagnostic[];
}

export interface AnalyzeResponse {
  language: string;
  status?: 'PASSED' | 'WARNING' | 'FAILED';
  success: boolean;
  phases: PhaseResult[];
  errors: string[];
  warnings?: string[];
  diagnostics?: CompilerDiagnostic[];
  summary?: AnalysisSummary;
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
