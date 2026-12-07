import type {
  AnalysisSummary,
  CompilerDiagnostic,
  DiagnosticCategory,
  DiagnosticSeverity,
  PhaseResult,
} from './types.ts';

export const PHASE_NAMES: Record<number, string> = {
  1: 'Lexical Analysis',
  2: 'Syntax Analysis',
  3: 'Semantic Analysis',
  4: 'Intermediate Code Generation',
  5: 'Code Optimization',
  6: 'Target Code Generation',
};

export const PHASE_CATEGORIES: Record<number, DiagnosticCategory> = {
  1: 'lexical',
  2: 'syntax',
  3: 'semantic',
  4: 'ir',
  5: 'optimization',
  6: 'codegen',
};

export function defaultFilenameForLanguage(lang: 'c' | 'cpp' | 'java'): string {
  if (lang === 'c') return 'main.c';
  if (lang === 'cpp') return 'main.cpp';
  return 'Main.java';
}

export function extractSourceSnippet(
  codeText: string,
  line: number | null,
  column: number | null
): string | null {
  if (!codeText || line === null || line < 1) return null;
  const lines = codeText.split(/\r?\n/);
  if (line > lines.length) return null;
  const rawLine = lines[line - 1] ?? '';
  const linePrefix = `${line} | `;
  if (column !== null && column >= 1) {
    const caretOffset = Math.min(Math.max(0, column - 1), rawLine.length);
    const pad = ' '.repeat(linePrefix.length + caretOffset);
    return `${linePrefix}${rawLine}\n${pad}^`;
  }
  return `${linePrefix}${rawLine}`;
}

export function deriveExplanationAndFix(
  phase: number,
  message: string,
  severity: DiagnosticSeverity,
  explicitExplanation?: string | null,
  explicitFix?: string | null
): { explanation: string; suggested_fix: string | null } {
  const lower = message.toLowerCase();
  let explanation = explicitExplanation?.trim() || '';
  let suggestedFix = explicitFix?.trim() || null;

  if (!explanation) {
    if (lower.includes('unterminated string')) {
      explanation = 'A string literal started with a quote (") but reached the end of the line or file without a closing quote.';
      suggestedFix ??= 'Add the missing closing double quote (") before the end of the line.';
    } else if (lower.includes('unterminated text block')) {
      explanation = 'A Java text block started with """ without a matching closing """ delimiter.';
      suggestedFix ??= 'Add a closing """ delimiter at the end of the text block.';
    } else if (lower.includes('unterminated raw string')) {
      explanation = 'A C++ raw string literal did not have a matching closing delimiter sequence.';
      suggestedFix ??= 'Ensure the raw string ends with )delimiter".';
    } else if (lower.includes('unterminated char') || lower.includes('unclosed character literal')) {
      explanation = 'A character literal started with (\') without a matching closing single quote.';
      suggestedFix ??= "Close the character literal with a single quote (') or use double quotes for strings.";
    } else if (lower.includes('empty character literal')) {
      explanation = 'Character literals must contain exactly one character or valid escape sequence.';
      suggestedFix ??= 'Provide a single character inside single quotes, or use "" for an empty string.';
    } else if (lower.includes('unterminated block comment') || lower.includes('unclosed comment')) {
      explanation = 'A block comment opened with /* was never closed before the end of the file.';
      suggestedFix ??= 'Add the closing comment delimiter */ where the comment should end.';
    } else if (lower.includes('malformed numeric') || lower.includes('malformed floating') || lower.includes('invalid octal') || lower.includes('invalid digit') || lower.includes('invalid binary') || lower.includes('hexadecimal') || lower.includes('unable to find numeric literal operator') || lower.includes('invalid suffix')) {
      explanation = 'The numeric literal contains digits, prefixes, exponents, or suffix characters that are invalid for its base or type.';
      suggestedFix ??= 'Check the literal prefix (0x, 0b, 0), digits for that base, and numeric suffixes.';
    } else if (lower.includes('illegal escape') || lower.includes('unknown escape')) {
      explanation = 'The backslash escape sequence inside a string or character literal is not recognized by the language.';
      suggestedFix ??= 'Use a valid escape sequence (such as \\n, \\t, \\\\, \\", \\\') or double the backslash.';
    } else if (lower.includes('expected \';\'')) {
      explanation = 'A statement or declaration is missing its terminating semicolon.';
      suggestedFix ??= 'Insert a semicolon (;) at the end of the previous statement or declaration.';
    } else if (lower.includes('unmatched closing') || lower.includes('unclosed \'')) {
      explanation = 'Delimiters such as parentheses (), braces {}, or brackets [] are not balanced properly.';
      suggestedFix ??= 'Check opening and closing delimiters around the indicated line and restore the missing pair.';
    } else if (lower.includes('lvalue required') || lower.includes('cannot assign to a value') || lower.includes('unexpected type')) {
      explanation = 'The left-hand side of an assignment must be a modifiable variable, array element, or field—not a literal or temporary value.';
      suggestedFix ??= 'Assign to a declared mutable variable rather than a literal or constant expression.';
    } else if (lower.includes('read-only') || lower.includes('assign a value to final') || lower.includes('const')) {
      explanation = 'A variable declared as immutable (const or final) cannot be reassigned after initialization.';
      suggestedFix ??= 'Remove the const/final modifier if the variable should change, or assign to a new variable.';
    } else if (lower.includes('undeclared') || lower.includes('cannot find symbol') || lower.includes('was not declared')) {
      explanation = 'An identifier, type, or function is referenced without an accessible declaration in the current scope.';
      suggestedFix ??= 'Declare the identifier in scope, check its spelling/case, or add the required header/import.';
    } else if (lower.includes('incompatible types') || lower.includes('cannot convert') || lower.includes('type mismatch') || lower.includes('makes integer from pointer') || lower.includes('makes pointer from integer')) {
      explanation = 'The value or expression type does not match what the target variable, operator, or parameter expects.';
      suggestedFix ??= 'Use a compatible expression type or apply an explicit type conversion where valid.';
    } else if (lower.includes('too few arguments') || lower.includes('too many arguments') || lower.includes('cannot be applied to given types') || lower.includes('no matching function')) {
      explanation = 'The function or method call arguments do not match the parameter count or parameter types of any declared overload.';
      suggestedFix ??= 'Update the call arguments to match the declared parameter count and types.';
    } else if (lower.includes('missing return') || lower.includes('control reaches end of non-void') || lower.includes('return with no value')) {
      explanation = 'A function or method declared with a non-void return type must return a compatible value on all execution paths.';
      suggestedFix ??= 'Add a return statement with a value matching the declared return type.';
    } else if (lower.includes('uninitialized')) {
      explanation = 'A local variable may be read before a definite value has been assigned to it.';
      suggestedFix ??= 'Initialize the variable when declaring it or before it is read.';
    } else if (lower.includes('unused variable') || lower.includes('unused parameter')) {
      explanation = 'A declared variable or parameter is never read in its scope.';
      suggestedFix ??= 'Remove the unused variable or use it as intended.';
    } else if (lower.includes('implicit declaration of function')) {
      explanation = 'The function is called without a visible prototype/declaration in scope.';
      suggestedFix ??= 'Include the standard header defining this function (e.g. #include <stdio.h>) or declare it before main.';
    } else if (phase === 1) {
      explanation = 'Lexical analysis encountered character sequences that cannot form valid language tokens.';
    } else if (phase === 2) {
      explanation = 'The token sequence violates the language grammar rules at this location.';
    } else if (phase === 3) {
      explanation =
        severity === 'warning'
          ? 'Semantic analysis flagged a potential issue that does not block compilation.'
          : 'Semantic analysis detected a type, scope, mutability, or declaration rule violation.';
    } else if (phase === 4) {
      explanation = 'Intermediate Code Generation could not build or validate valid Three-Address Code (TAC).';
    } else if (phase === 5) {
      explanation = 'The Code Optimization pass detected an anomaly or issue while transforming IR.';
    } else if (phase === 6) {
      explanation = 'The native/JVM target backend reported an issue generating target machine assembly or bytecode.';
    } else {
      explanation = message;
    }
  }

  return { explanation, suggested_fix: suggestedFix };
}

export interface DiagnosticInput {
  idPrefix?: string;
  index?: number;
  language: 'c' | 'cpp' | 'java';
  phase: number;
  category?: DiagnosticCategory;
  severity: DiagnosticSeverity;
  message: string;
  filename?: string;
  line?: number | null;
  column?: number | null;
  end_line?: number | null;
  end_column?: number | null;
  codeText: string;
  explanation?: string | null;
  suggested_fix?: string | null;
  source: string;
  code?: string | null;
}

export function buildDiagnostic(input: DiagnosticInput): CompilerDiagnostic {
  const phaseName = PHASE_NAMES[input.phase] || `Phase ${input.phase}`;
  const category = input.category || PHASE_CATEGORIES[input.phase] || 'semantic';
  const filename = input.filename || defaultFilenameForLanguage(input.language);

  const validLine =
    typeof input.line === 'number' && Number.isFinite(input.line) && input.line >= 1
      ? Math.trunc(input.line)
      : null;
  const validCol =
    validLine !== null && typeof input.column === 'number' && Number.isFinite(input.column) && input.column >= 1
      ? Math.trunc(input.column)
      : null;
  const validEndLine =
    validLine !== null && typeof input.end_line === 'number' && Number.isFinite(input.end_line) && input.end_line >= 1
      ? Math.trunc(input.end_line)
      : validLine;
  const validEndCol =
    validLine !== null && typeof input.end_column === 'number' && Number.isFinite(input.end_column) && input.end_column >= 1
      ? Math.trunc(input.end_column)
      : validCol;

  const locationAvailable = validLine !== null;
  const location = locationAvailable
    ? validCol !== null
      ? `Line ${validLine}, Column ${validCol}`
      : `Line ${validLine}`
    : 'Location unavailable';

  const snippet = locationAvailable ? extractSourceSnippet(input.codeText, validLine, validCol) : null;
  const cleanMsg = input.message.trim();
  const { explanation, suggested_fix } = deriveExplanationAndFix(
    input.phase,
    cleanMsg,
    input.severity,
    input.explanation,
    input.suggested_fix
  );

  const prefix = input.idPrefix || `P${input.phase}-${input.severity === 'warning' ? 'WARN' : 'ERR'}`;
  const idxStr = String(input.index ?? 1).padStart(3, '0');

  return {
    id: `${prefix}-${idxStr}`,
    language: input.language,
    phase: input.phase,
    phase_name: phaseName,
    category,
    severity: input.severity,
    message: cleanMsg,
    filename,
    line: validLine,
    column: validCol,
    end_line: validEndLine,
    end_column: validEndCol,
    location_available: locationAvailable,
    location,
    snippet,
    explanation,
    suggested_fix,
    source: input.source,
    code: input.code ?? null,
  };
}

export function formatDiagnosticLine(d: CompilerDiagnostic): string {
  if (d.location_available) {
    return `${d.location}: ${d.message}`;
  }
  return d.message;
}

export function numberDiagnostics(diags: CompilerDiagnostic[]): CompilerDiagnostic[] {
  const counters = new Map<string, number>();
  return diags.map((d) => {
    const prefix = `P${d.phase}-${d.severity === 'warning' ? 'W' : d.severity === 'info' ? 'I' : 'E'}`;
    const next = (counters.get(prefix) ?? 0) + 1;
    counters.set(prefix, next);
    return {
      ...d,
      id: `${prefix}-${String(next).padStart(3, '0')}`,
    };
  });
}

export function buildAnalysisSummary(
  phases: PhaseResult[],
  diagnostics: CompilerDiagnostic[]
): AnalysisSummary {
  const errorsByPhase: Record<string, number> = {};
  const warningsByPhase: Record<string, number> = {};

  for (let p = 1; p <= 6; p += 1) {
    errorsByPhase[String(p)] = 0;
    warningsByPhase[String(p)] = 0;
  }

  let totalErrors = 0;
  let totalWarnings = 0;

  for (const d of diagnostics) {
    const key = String(d.phase);
    if (d.severity === 'error') {
      totalErrors += 1;
      errorsByPhase[key] = (errorsByPhase[key] ?? 0) + 1;
    } else if (d.severity === 'warning') {
      totalWarnings += 1;
      warningsByPhase[key] = (warningsByPhase[key] ?? 0) + 1;
    }
  }

  let passedPhases = 0;
  let failedPhases = 0;
  let blockedPhases = 0;
  let warningPhases = 0;

  for (const p of phases) {
    if (p.status === 'PASSED') passedPhases += 1;
    else if (p.status === 'WARNING') warningPhases += 1;
    else if (p.status === 'FAILED') failedPhases += 1;
    else if (p.status === 'BLOCKED') blockedPhases += 1;
  }

  return {
    total_errors: totalErrors,
    total_warnings: totalWarnings,
    passed_phases: passedPhases,
    failed_phases: failedPhases,
    blocked_phases: blockedPhases,
    warning_phases: warningPhases,
    errors_by_phase: errorsByPhase,
    warnings_by_phase: warningsByPhase,
  };
}
