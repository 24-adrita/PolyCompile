import { useState, useCallback, useRef, useEffect } from 'react';
import Editor from '@monaco-editor/react';
import { analyzeCode, executeCode } from './services/api';
import { LanguageToolbar } from './components/LanguageToolbar';
import { LandingPage } from './components/LandingPage';
import type {
  AnalyzeResponse,
  CompilerDiagnostic,
  ExecuteResponse,
  PhaseResult,
  PhaseStatus,
  SymbolEntry,
  SyntaxAnalysisResult,
  SyntaxErrorDetail,
  SyntaxValidationCheck,
  Token,
} from './types';

const DEFAULT_CODE: Record<string, string> = {
  c: `#include <stdio.h>

int main(void) {
    int a = 10, b = 20;
    int sum = a + b;
    printf("Sum = %d\\n", sum);
    return 0;
}`,
  cpp: `#include <iostream>
using namespace std;

int main() {
    int a = 10, b = 20;
    int sum = a + b;
    cout << "Sum = " << sum << endl;
    return 0;
}`,
  java: `public class Main {
    public static void main(String[] args) {
        int a = 10, b = 20;
        int sum = a + b;
        System.out.println("Sum = " + sum);
    }
}`,
};

const FILE_META: Record<string, { filename: string; label: string; monaco: string }> = {
  c: { filename: 'main.c', label: 'C', monaco: 'c' },
  cpp: { filename: 'main.cpp', label: 'C++', monaco: 'cpp' },
  java: { filename: 'Main.java', label: 'Java', monaco: 'java' },
};

const MONACO_THEME_NAME = 'polycompile-dark';

const definePolyCompileMonacoTheme = (monaco: any) => {
  monaco?.editor?.defineTheme?.(MONACO_THEME_NAME, {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '8c7a66', fontStyle: 'italic' },
      { token: 'keyword', foreground: 'ffbf00' },
      { token: 'type', foreground: 'cd7f32' },
      { token: 'type.identifier', foreground: 'cd7f32' },
      { token: 'string', foreground: '8ec07c' },
      { token: 'number', foreground: 'e59838' },
      { token: 'delimiter', foreground: 'a8927b' },
      { token: 'operator', foreground: 'd4b48c' },
    ],
    colors: {
      'editor.background': '#1a1510',
      'editor.foreground': '#e8d5b7',
      'editor.lineHighlightBackground': '#231a0f',
      'editor.lineHighlightBorder': '#2f2317',
      'editorLineNumber.foreground': '#6e5a47',
      'editorLineNumber.activeForeground': '#cd7f32',
      'editorGutter.background': '#1a1510',
      'editorCursor.foreground': '#ffbf00',
      'editor.selectionBackground': '#4a352099',
      'editor.inactiveSelectionBackground': '#4a352055',
      'editorIndentGuide.background1': '#2b2015',
      'editorIndentGuide.activeBackground1': '#4a3520',
      'editorBracketMatch.background': '#4a352066',
      'editorBracketMatch.border': '#b87333',
    },
  });
};

const BASE_EDITOR_OPTIONS = {
  fontFamily: "'Consolas', 'JetBrains Mono', 'Courier New', monospace",
  fontSize: 13.5,
  fontLigatures: false,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  lineNumbers: 'on' as const,
  renderLineHighlight: 'all' as const,
  automaticLayout: true,
  wordWrap: 'off' as const,
  tabSize: 4,
  cursorBlinking: 'blink' as const,
  cursorSmoothCaretAnimation: 'off' as const,
  cursorStyle: 'line' as const,
  cursorWidth: 2,
  fixedOverflowWidgets: true,
  padding: { top: 8, bottom: 8 },
};

function TacInstructionList({
  instructions,
  muted = false,
  embedded = false,
  uniform = false,
}: {
  instructions: string[];
  muted?: boolean;
  embedded?: boolean;
  uniform?: boolean;
}) {
  if (instructions.length === 0) {
    return (
      <div
        className={
          embedded
            ? 'p-3 text-xs font-mono text-steam-muted italic'
            : 'bg-steam-panel/35 border border-steam-border rounded-md p-3 text-xs font-mono text-steam-muted italic'
        }
      >
        (no instructions generated)
      </div>
    );
  }

  const containerClass = embedded
    ? 'overflow-auto max-h-72 p-3 flex-1 bg-steam-bg'
    : 'overflow-x-auto max-h-72 bg-steam-panel/35 border border-steam-border rounded-md p-3';

  return (
    <div className={containerClass}>
      <div className={`min-w-max font-mono text-xs ${uniform ? 'leading-[1.65]' : 'leading-6'}`}>
        {instructions.map((inst, idx) => {
          const trimmed = inst.trim();
          const isFuncBoundary = !uniform && trimmed.startsWith('func ') && idx > 0;
          const isFuncHeader = !uniform && (trimmed.startsWith('func ') || trimmed.startsWith('end func '));
          const isLabel = !uniform && /^L\d+:$/.test(trimmed);

          let textClass = muted ? 'text-steam-muted' : 'text-steam-text';
          if (isFuncHeader) textClass = 'text-steam-amber font-semibold';
          else if (isLabel) textClass = 'text-steam-copper font-semibold';

          return (
            <div
              key={idx}
              className={`whitespace-pre ${textClass} ${
                isFuncBoundary ? 'mt-2.5 pt-2 border-t border-steam-border/50' : ''
              }`}
            >
              {inst}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function TargetCodeBlock({ code }: { code: string }) {
  const lines = code.split(/\r?\n/);
  return (
    <div className="overflow-x-auto max-h-80 bg-steam-panel/35 border border-steam-border rounded-md p-3">
      <div className="min-w-max font-mono text-xs leading-6">
        {lines.map((rawLine, idx) => {
          const line = rawLine.replace(/\t/g, '    ');
          const trimmed = line.trim();
          const isSectionLabel =
            trimmed.endsWith(':') && !trimmed.startsWith('.') && trimmed.length > 1;
          const isJavaSection =
            trimmed.startsWith('Compiled from ') ||
            trimmed.startsWith('public class ') ||
            trimmed.startsWith('class ') ||
            trimmed.startsWith('static class ');
          const shouldSeparate = idx > 0 && (isSectionLabel || isJavaSection);

          let textClass = 'text-steam-text';
          if (isSectionLabel || isJavaSection) textClass = 'text-steam-amber font-semibold';
          else if (trimmed.startsWith('.')) textClass = 'text-steam-copper';

          return (
            <div
              key={idx}
              className={`whitespace-pre ${textClass} ${
                shouldSeparate ? 'mt-2.5 pt-2 border-t border-steam-border/50' : ''
              }`}
            >
              {line.length > 0 ? line : ' '}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function getEffectivePhaseStatus(phase: PhaseResult): PhaseStatus {
  if (phase.status) return phase.status;
  if (!phase.success) return 'FAILED';
  if ((phase.warnings?.length ?? 0) > 0) return 'WARNING';
  return 'PASSED';
}

function DiagnosticCard({
  diag,
  onNavigate,
  defaultExpanded = false,
  showPhaseLabel = false,
}: {
  diag: CompilerDiagnostic;
  onNavigate?: (diag: CompilerDiagnostic) => void;
  defaultExpanded?: boolean;
  showPhaseLabel?: boolean;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const isError = diag.severity === 'error';
  const hasDetails = Boolean(diag.snippet || diag.explanation || diag.suggested_fix);

  const containerClass = isError
    ? 'bg-steam-error/10 border-steam-error/50'
    : 'bg-steam-warning/10 border-steam-warning/50';
  const severityColor = isError ? 'text-steam-error' : 'text-steam-warning';

  return (
    <div className={`border rounded-md px-3 py-2 space-y-1.5 ${containerClass}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className={`text-[10px] font-mono font-bold uppercase tracking-wider ${severityColor}`}>
            {diag.severity}
          </span>
          <span className="text-[11px] font-mono font-semibold text-steam-amber tabular-nums">
            {diag.id}
          </span>
          {showPhaseLabel && (
            <span className="text-[11px] font-mono text-steam-muted truncate">
              Phase 0{diag.phase} · {diag.phase_name}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          {diag.location_available && diag.line !== null && onNavigate ? (
            <button
              type="button"
              onClick={() => onNavigate(diag)}
              title={`Jump to ${diag.location} in editor`}
              className="text-[11px] font-mono font-semibold text-steam-amber hover:text-steam-text underline underline-offset-2 tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-steam-amber rounded"
            >
              {diag.location}
            </button>
          ) : (
            <span className="text-[11px] font-mono text-steam-muted tabular-nums">
              {diag.location || 'Location unavailable'}
            </span>
          )}

          {hasDetails && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="text-[10px] font-mono text-steam-muted hover:text-steam-amber transition-colors"
            >
              {expanded ? 'Hide [-]' : 'Details [+]'}
            </button>
          )}
        </div>
      </div>

      <div className={`text-xs font-mono whitespace-pre-wrap break-words leading-relaxed ${severityColor}`}>
        {diag.message}
      </div>

      {expanded && hasDetails && (
        <div className="pt-1.5 border-t border-steam-border/50 space-y-1.5">
          {diag.snippet && (
            <pre className="bg-steam-bg border border-steam-border rounded px-2.5 py-1.5 text-[11px] font-mono text-steam-text overflow-x-auto leading-snug">
              {diag.snippet}
            </pre>
          )}
          {diag.explanation && (
            <div className="text-xs text-steam-text leading-relaxed">
              <span className="font-mono text-[11px] font-semibold text-steam-copper mr-1.5">
                Explanation:
              </span>
              {diag.explanation}
            </div>
          )}
          {diag.suggested_fix && (
            <div className="text-xs text-steam-amber leading-relaxed">
              <span className="font-mono text-[11px] font-semibold text-steam-copper mr-1.5">
                Suggested Fix:
              </span>
              {diag.suggested_fix}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-3 text-[10px] font-mono text-steam-muted">
            <span>Source: {diag.source}</span>
            {diag.code && <span>Code: {diag.code}</span>}
          </div>
        </div>
      )}
    </div>
  );
}

function PhasePanel({
  phase,
  isOpen,
  onToggle,
  onNavigateDiagnostic,
  haltedAtPhase,
}: {
  phase: PhaseResult;
  isOpen: boolean;
  onToggle: () => void;
  onNavigateDiagnostic?: (diag: CompilerDiagnostic) => void;
  haltedAtPhase?: number | null;
}) {
  const [copiedSemantic, setCopiedSemantic] = useState(false);
  const status = getEffectivePhaseStatus(phase);
  const isBlocked = status === 'BLOCKED';
  const phaseDiagnostics = phase.diagnostics ?? [];
  const errorDiags = phaseDiagnostics.filter((d) => d.severity === 'error');
  const warningDiags = phaseDiagnostics.filter((d) => d.severity === 'warning');

  const borderColor =
    status === 'FAILED'
      ? 'border-steam-error/70'
      : status === 'WARNING'
        ? 'border-steam-warning/65'
        : isBlocked
          ? 'border-steam-border/50'
          : isOpen
            ? 'border-steam-copper/80'
            : 'border-steam-border';

  const indexColor =
    status === 'FAILED'
      ? 'text-steam-error'
      : status === 'WARNING'
        ? 'text-steam-warning'
        : isBlocked
          ? 'text-steam-muted/70'
          : isOpen
            ? 'text-steam-amber'
            : 'text-steam-copper';

  const renderPhaseWarnings = () => {
    if (warningDiags.length === 0 && (!phase.warnings || phase.warnings.length === 0)) return null;
    if (warningDiags.length > 0) {
      return (
        <div className="space-y-1.5">
          <div className="text-xs font-mono font-semibold text-steam-warning">
            Compiler Warnings ({warningDiags.length})
          </div>
          <div className="space-y-1.5">
            {warningDiags.map((diag, idx) => (
              <DiagnosticCard
                key={`${diag.id}-w-${idx}`}
                diag={diag}
                onNavigate={onNavigateDiagnostic}
                defaultExpanded={idx === 0}
              />
            ))}
          </div>
        </div>
      );
    }
    return (
      <div className="space-y-1.5">
        <div className="text-xs font-mono font-semibold text-steam-warning">
          Compiler Warnings ({phase.warnings?.length || 0})
        </div>
        {(phase.warnings || []).map((w, idx) => (
          <div
            key={idx}
            className="bg-steam-warning/10 border border-steam-warning/50 rounded-md px-3 py-2 text-xs font-mono text-steam-warning whitespace-pre-wrap break-words"
          >
            {w}
          </div>
        ))}
      </div>
    );
  };

  const renderPhaseBody = () => {
    const r = phase.result;
    if (!r) {
      return (
        <div className="space-y-2">
          {errorDiags.length > 0 && (
            <div className="space-y-1.5">
              {errorDiags.map((diag, idx) => (
                <DiagnosticCard
                  key={`${diag.id}-e-${idx}`}
                  diag={diag}
                  onNavigate={onNavigateDiagnostic}
                  defaultExpanded={idx === 0}
                />
              ))}
            </div>
          )}
          <p className="text-steam-muted text-xs font-mono italic">
            {phase.explanation || 'No output produced for this phase.'}
          </p>
        </div>
      );
    }

    // Phase 1: Lexical Analysis
    if (phase.phase_number === 1 && Array.isArray(r)) {
      const tokens = r as Token[];
      return (
        <div className="space-y-3">
          {errorDiags.length > 0 ? (
            <div className="space-y-1.5">
              <div className="text-xs font-mono font-semibold text-steam-error">
                Lexical Errors ({errorDiags.length})
              </div>
              {errorDiags.map((diag, i) => (
                <DiagnosticCard
                  key={`${diag.id}-${i}`}
                  diag={diag}
                  onNavigate={onNavigateDiagnostic}
                  defaultExpanded={i === 0}
                />
              ))}
            </div>
          ) : (
            phase.errors &&
            phase.errors.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-xs font-mono font-semibold text-steam-error">
                  Lexical Errors ({phase.errors.length})
                </div>
                {phase.errors.map((err, i) => (
                  <div
                    key={i}
                    className="bg-steam-error/10 border border-steam-error/50 rounded-md px-3 py-2 text-xs font-mono text-steam-error whitespace-pre-wrap break-words"
                  >
                    {err}
                  </div>
                ))}
              </div>
            )
          )}

          {renderPhaseWarnings()}

          {(tokens.length > 0 || !phase.errors || phase.errors.length === 0) && (
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-mono font-semibold text-steam-copper">
                  Token Stream
                </span>
                <span className="text-xs font-mono text-steam-muted">
                  Total Tokens: <span className="text-steam-amber font-semibold tabular-nums">{tokens.length}</span>
                </span>
              </div>

              <div className="overflow-x-auto max-h-80 border border-steam-border rounded-md bg-steam-bg">
                <table className="w-full min-w-[440px] text-xs border-collapse">
                  <thead>
                    <tr className="bg-steam-surface text-steam-muted sticky top-0 border-b border-steam-border text-[11px] font-mono">
                      <th className="px-3 py-2 text-left font-semibold whitespace-nowrap w-12">#</th>
                      <th className="px-3 py-2 text-left font-semibold whitespace-nowrap">Token Type</th>
                      <th className="px-3 py-2 text-left font-semibold whitespace-nowrap">Value</th>
                      <th className="px-3 py-2 text-right font-semibold whitespace-nowrap w-16">Line</th>
                      <th className="px-3 py-2 text-right font-semibold whitespace-nowrap w-16">Column</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-steam-border/40">
                    {tokens.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-3 py-3 text-center text-steam-muted font-mono italic">
                          No tokens scanned
                        </td>
                      </tr>
                    ) : (
                      tokens.map((tok, i) => (
                        <tr
                          key={`${tok.line}-${tok.column}-${i}`}
                          className={
                            i % 2 === 0
                              ? 'bg-steam-bg hover:bg-steam-surface/50'
                              : 'bg-steam-panel/35 hover:bg-steam-surface/50'
                          }
                        >
                          <td className="px-3 py-1.5 text-steam-muted font-mono tabular-nums whitespace-nowrap">
                            {i + 1}
                          </td>
                          <td className="px-3 py-1.5 text-steam-amber font-mono font-semibold whitespace-nowrap">
                            {tok.token_type}
                          </td>
                          <td className="px-3 py-1.5 text-steam-text font-mono whitespace-pre-wrap break-all">
                            {tok.lexeme}
                          </td>
                          <td className="px-3 py-1.5 text-steam-muted font-mono text-right tabular-nums whitespace-nowrap">
                            {tok.line}
                          </td>
                          <td className="px-3 py-1.5 text-steam-muted font-mono text-right tabular-nums whitespace-nowrap">
                            {tok.column}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      );
    }

    // Phase 2: Syntax Analysis (Grammar & Structural Validation — NO Parse Tree)
    if (phase.phase_number === 2 && r && typeof r === 'object' && 'validations' in r) {
      const syn = r as SyntaxAnalysisResult;
      const errCount = syn.syntax_errors?.length || 0;

      return (
        <div className="space-y-3.5">
          {/* A. Compact Syntax Summary Line */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
            <span className="font-semibold text-steam-copper">
              Grammar &amp; Structure Check
            </span>
            <span className="text-steam-muted">
              Syntax Errors:{' '}
              <span className={`font-semibold tabular-nums ${errCount > 0 ? 'text-steam-error' : 'text-steam-success'}`}>
                {errCount}
              </span>
            </span>
          </div>

          {/* B. Syntax Errors & Warnings */}
          {errorDiags.length > 0 ? (
            <div className="space-y-1.5">
              <div className="text-xs font-mono font-semibold text-steam-error">
                Syntax Errors ({errorDiags.length})
              </div>
              <div className="space-y-1.5">
                {errorDiags.map((diag, i) => (
                  <DiagnosticCard
                    key={`${diag.id}-${i}`}
                    diag={diag}
                    onNavigate={onNavigateDiagnostic}
                    defaultExpanded={i === 0}
                  />
                ))}
              </div>
            </div>
          ) : (
            syn.syntax_errors &&
            syn.syntax_errors.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-xs font-mono font-semibold text-steam-error">
                  Syntax Errors
                </div>
                <div className="space-y-1.5">
                  {syn.syntax_errors.map((err: SyntaxErrorDetail, i: number) => (
                    <div
                      key={i}
                      className="bg-steam-error/10 border border-steam-error/50 rounded-md px-3 py-2 space-y-0.5"
                    >
                      <div className="text-xs font-mono font-semibold text-steam-amber tabular-nums">
                        Line {err.line}, Column {err.column}
                      </div>
                      <div className="text-xs font-mono text-steam-error whitespace-pre-wrap break-words leading-relaxed">
                        {err.message}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )
          )}

          {renderPhaseWarnings()}

          {/* C. Structural Summary (Unified hairline-divided strip) */}
          <div className="space-y-1.5">
            <div className="text-xs font-mono font-semibold text-steam-copper">
              Structural Summary
            </div>
            <div className="border border-steam-border rounded-md bg-steam-bg grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-steam-border">
              <div className="px-3 py-2">
                <div className="text-[11px] font-mono text-steam-muted">Functions</div>
                <div className="text-sm font-mono font-semibold text-steam-amber mt-0.5 tabular-nums">
                  {syn.summary.functions}
                </div>
              </div>
              <div className="px-3 py-2">
                <div className="text-[11px] font-mono text-steam-muted">Types / Classes</div>
                <div className="text-sm font-mono font-semibold text-steam-amber mt-0.5 tabular-nums">
                  {syn.summary.classes_or_structs}
                </div>
              </div>
              <div className="px-3 py-2">
                <div className="text-[11px] font-mono text-steam-muted">Control Flow</div>
                <div className="text-sm font-mono font-semibold text-steam-amber mt-0.5 tabular-nums">
                  {syn.summary.control_flow_statements}
                </div>
              </div>
              <div className="px-3 py-2">
                <div className="text-[11px] font-mono text-steam-muted">Statements</div>
                <div className="text-sm font-mono font-semibold text-steam-amber mt-0.5 tabular-nums">
                  {syn.summary.total_statements}
                </div>
              </div>
            </div>
          </div>

          {/* D. Validation Results (Clean hairline-divided rows) */}
          <div className="space-y-1.5">
            <div className="text-xs font-mono font-semibold text-steam-copper">
              Validation Results
            </div>
            <div className="border border-steam-border rounded-md bg-steam-bg divide-y divide-steam-border/60">
              {syn.validations.map((v: SyntaxValidationCheck, i: number) => (
                <div
                  key={i}
                  className="px-3 py-2 flex items-start justify-between gap-3"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="text-xs font-mono font-semibold text-steam-text break-words">
                      {v.check}
                    </div>
                    <div className="text-[11px] text-steam-muted leading-relaxed whitespace-normal break-words">
                      {v.detail}
                    </div>
                  </div>
                  <span
                    className={`shrink-0 text-[11px] font-mono font-semibold whitespace-nowrap ${
                      v.passed ? 'text-steam-success' : 'text-steam-error'
                    }`}
                  >
                    {v.passed ? '✓ PASS' : '✕ FAIL'}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* E. Recognized Constructs (Clean inline list without bordered pill clutter) */}
          {syn.constructs && syn.constructs.length > 0 && (
            <div className="space-y-1">
              <div className="text-xs font-mono font-semibold text-steam-copper">
                Recognized Constructs
              </div>
              <div className="text-xs font-mono text-steam-text leading-relaxed">
                {syn.constructs.map((c: string, i: number) => (
                  <span key={i}>
                    {i > 0 && <span className="text-steam-muted mx-2 select-none">·</span>}
                    <span className="text-steam-amber">{c}</span>
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      );
    }

    // Phase 3: Semantic Analysis
    if (phase.phase_number === 3 && r.symbol_table) {
      const symbols = r.symbol_table as SymbolEntry[];
      const scopeCount =
        typeof r.scope_count === 'number' && r.scope_count > 0
          ? r.scope_count
          : Math.max(1, new Set(symbols.map((s) => s.scope)).size);

      const handleCopySemantic = async () => {
        const header = `Actual Result — Analyzed ${symbols.length} symbol${
          symbols.length === 1 ? '' : 's'
        } across ${scopeCount} scope${scopeCount === 1 ? '' : 's'}`;
        const rows = symbols.map(
          (s) =>
            `${s.name}\t${s.type}\t${s.scope}\tL${s.declared_at}\t${
              (s.used_at || []).map((l: number) => `L${l}`).join(', ') || '-'
            }`
        );
        const checks = (r.checks_passed || []).map((c: string) => `✓ ${c}`);
        const payload = [header, '', 'Name\tType\tScope\tDeclared\tUsed At', ...rows, '', ...checks].join(
          '\n'
        );
        try {
          await navigator.clipboard.writeText(payload);
          setCopiedSemantic(true);
          setTimeout(() => setCopiedSemantic(false), 1500);
        } catch {
          // Clipboard may be restricted in iframe
        }
      };

      const showSymbolTable = symbols.length > 0 || !phase.errors || phase.errors.length === 0;

      return (
        <div className="space-y-2.5">
          {errorDiags.length > 0 ? (
            <div className="space-y-1.5">
              <div className="text-xs font-mono font-semibold text-steam-error">
                Semantic Errors ({errorDiags.length})
              </div>
              <div className="space-y-1.5">
                {errorDiags.map((diag, i) => (
                  <DiagnosticCard
                    key={`${diag.id}-${i}`}
                    diag={diag}
                    onNavigate={onNavigateDiagnostic}
                    defaultExpanded={i === 0}
                  />
                ))}
              </div>
            </div>
          ) : (
            phase.errors &&
            phase.errors.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-xs font-mono font-semibold text-steam-error">
                  Semantic Errors ({phase.errors.length})
                </div>
                <div className="space-y-1.5">
                  {phase.errors.map((err, i) => (
                    <div
                      key={i}
                      className="bg-steam-error/10 border border-steam-error/50 rounded-md px-3 py-2 text-xs font-mono text-steam-error whitespace-pre-wrap break-words"
                    >
                      {err}
                    </div>
                  ))}
                </div>
              </div>
            )
          )}

          {renderPhaseWarnings()}

          {showSymbolTable && (
            <>
              {/* Actual Result Header */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-mono text-steam-text">
                  <span className="font-semibold text-steam-amber">Actual Result</span>
                  <span className="text-steam-muted"> — Analyzed </span>
                  <span className="text-steam-text tabular-nums">{symbols.length}</span>
                  <span className="text-steam-muted">
                    {' '}
                    symbol{symbols.length === 1 ? '' : 's'} across{' '}
                  </span>
                  <span className="text-steam-text tabular-nums">{scopeCount}</span>
                  <span className="text-steam-muted"> scope{scopeCount === 1 ? '' : 's'}</span>
                </div>
                <button
                  type="button"
                  onClick={handleCopySemantic}
                  className="text-xs font-mono text-steam-muted hover:text-steam-amber border border-steam-border hover:border-steam-copper rounded px-2 py-0.5 bg-steam-bg transition-colors shrink-0 whitespace-nowrap focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-steam-amber"
                >
                  {copiedSemantic ? 'Copied' : 'Copy'}
                </button>
              </div>

              {/* Scrollable Symbol Table */}
              <div className="overflow-auto max-h-64 border border-steam-border rounded-md bg-steam-bg">
                <table className="w-full min-w-[460px] text-xs border-collapse">
                  <thead>
                    <tr className="bg-steam-surface text-steam-muted sticky top-0 border-b border-steam-border text-[11px] font-mono z-10">
                      <th className="px-3 py-2 text-left font-semibold whitespace-nowrap">Name</th>
                      <th className="px-3 py-2 text-left font-semibold whitespace-nowrap">Type</th>
                      <th className="px-3 py-2 text-left font-semibold whitespace-nowrap">Scope</th>
                      <th className="px-3 py-2 text-left font-semibold whitespace-nowrap">Declared</th>
                      <th className="px-3 py-2 text-left font-semibold whitespace-nowrap">Used At</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-steam-border/50">
                    {symbols.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-3 py-3 text-center text-steam-muted font-mono italic">
                          No symbols recorded
                        </td>
                      </tr>
                    ) : (
                      symbols.map((sym, i) => (
                        <tr
                          key={`${sym.name}-${sym.scope}-${i}`}
                          className={
                            i % 2 === 0
                              ? 'bg-steam-bg hover:bg-steam-surface/50'
                              : 'bg-steam-panel/35 hover:bg-steam-surface/50'
                          }
                        >
                          <td className="px-3 py-1.5 text-steam-amber font-mono font-medium whitespace-nowrap">
                            {sym.name}
                          </td>
                          <td className="px-3 py-1.5 text-steam-text font-mono whitespace-normal break-words">
                            {sym.type}
                          </td>
                          <td className="px-3 py-1.5 text-steam-muted font-mono whitespace-nowrap">
                            {sym.scope}
                          </td>
                          <td className="px-3 py-1.5 text-steam-muted font-mono tabular-nums whitespace-nowrap">
                            L{sym.declared_at}
                          </td>
                          <td className="px-3 py-1.5 text-steam-muted font-mono tabular-nums whitespace-normal break-words">
                            {(sym.used_at || []).map((l: number) => `L${l}`).join(', ') || '-'}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

            </>
          )}
        </div>
      );
    }

    // Phase 4: Intermediate Code Generation (Three-Address Code)
    if (phase.phase_number === 4 && r.instructions) {
      const instructions = r.instructions as string[];
      const verifications = Array.isArray(r.verifications)
        ? (r.verifications as Array<string | { check: string; passed: boolean; detail: string }>)
        : [];
      if (phase.errors && phase.errors.length > 0 && instructions.length === 0) {
        return (
          <div className="space-y-1.5">
            {errorDiags.length > 0
              ? errorDiags.map((diag, i) => (
                  <DiagnosticCard
                    key={`${diag.id}-${i}`}
                    diag={diag}
                    onNavigate={onNavigateDiagnostic}
                    defaultExpanded={i === 0}
                  />
                ))
              : phase.errors.map((err, i) => (
                  <div
                    key={i}
                    className="bg-steam-error/10 border border-steam-error/50 rounded-md px-3 py-2 text-xs font-mono text-steam-error whitespace-pre-wrap break-words"
                  >
                    {err}
                  </div>
                ))}
          </div>
        );
      }

      return (
        <div className="space-y-2.5">
          {errorDiags.length > 0 && (
            <div className="space-y-1.5">
              {errorDiags.map((diag, i) => (
                <DiagnosticCard
                  key={`${diag.id}-${i}`}
                  diag={diag}
                  onNavigate={onNavigateDiagnostic}
                  defaultExpanded={i === 0}
                />
              ))}
            </div>
          )}
          {renderPhaseWarnings()}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-mono font-semibold text-steam-copper">
              Three-Address Code (TAC)
            </span>
            <div className="flex flex-wrap items-center gap-3 text-xs font-mono text-steam-muted">
              <span>
                Instructions: <span className="text-steam-amber font-semibold tabular-nums">{instructions.length}</span>
              </span>
              <span>
                Temporaries: <span className="text-steam-amber font-semibold tabular-nums">{r.temp_count}</span>
              </span>
              <span>
                Labels: <span className="text-steam-amber font-semibold tabular-nums">{r.label_count}</span>
              </span>
            </div>
          </div>
          <TacInstructionList instructions={instructions} />
          {verifications.length > 0 && (
            <div className="border border-steam-border rounded-md bg-steam-bg divide-y divide-steam-border/60">
              {verifications.map((v, idx) => {
                const isStr = typeof v === 'string';
                const label = isStr ? v : `${v.check}: ${v.detail}`;
                const passed = isStr ? true : v.passed;
                return (
                  <div key={idx} className="px-3 py-1.5 flex items-center justify-between gap-3 text-[11px] font-mono">
                    <span className="text-steam-muted truncate">{label}</span>
                    <span className={passed ? 'text-steam-success shrink-0' : 'text-steam-error shrink-0'}>
                      {passed ? '✓ PASS' : '✕ FAIL'}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      );
    }

    // Phase 5: Code Optimization (Integrated Applied Transformations log + Aligned Before/After Comparison)
    if (phase.phase_number === 5 && r.original) {
      const orig = r.original as string[];
      const opt = r.optimized as string[];
      const reduced = Math.max(0, orig.length - opt.length);
      const transforms = (r.transformations as string[]) || [];
      const techniques = Array.isArray(r.techniques_applied)
        ? (r.techniques_applied as Array<{ technique: string; count: number }>)
        : [];
      const hasOpt = transforms.length > 0 || reduced > 0;

      if (phase.errors && phase.errors.length > 0 && orig.length === 0) {
        return (
          <div className="space-y-1.5">
            {errorDiags.length > 0
              ? errorDiags.map((diag, i) => (
                  <DiagnosticCard
                    key={`${diag.id}-${i}`}
                    diag={diag}
                    onNavigate={onNavigateDiagnostic}
                    defaultExpanded={i === 0}
                  />
                ))
              : phase.errors.map((err, i) => (
                  <div
                    key={i}
                    className="bg-steam-error/10 border border-steam-error/50 rounded-md px-3 py-2 text-xs font-mono text-steam-error whitespace-pre-wrap break-words"
                  >
                    {err}
                  </div>
                ))}
          </div>
        );
      }

      return (
        <div className="space-y-3">
          {renderPhaseWarnings()}

          {/* Actual Result Header */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono text-steam-text">
            <div>
              <span className="font-semibold text-steam-amber">Actual Result</span>
              <span className="text-steam-muted"> — Applied </span>
              <span className="text-steam-text tabular-nums">{transforms.length}</span>
              <span className="text-steam-muted">
                {' '}
                optimization{transforms.length === 1 ? '' : 's'} (
                <span className="tabular-nums">{orig.length}</span> →{' '}
                <span className="tabular-nums">{opt.length}</span> instructions)
              </span>
            </div>
            {techniques.length > 0 && (
              <div className="flex flex-wrap items-center gap-2.5 text-[11px] font-mono text-steam-muted tabular-nums">
                {techniques.map((t, idx) => (
                  <span key={`${t.technique}-${idx}`}>
                    {t.technique}: {t.count}
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Applied Transformations (Clean Integrated Compiler Log — No Card/Chip Clutter) */}
          <div className="space-y-1">
            <div className="text-xs font-mono font-semibold text-steam-copper">
              Applied Transformations:
            </div>
            {transforms.length > 0 ? (
              <div className="pl-2 space-y-0.5 text-xs font-mono leading-relaxed">
                {transforms.map((t: string, i: number) => {
                  const formatted = t.replaceAll('->', '→');
                  const colonIdx = formatted.indexOf(':');
                  const kind = colonIdx > 0 ? formatted.slice(0, colonIdx) : '';
                  const detail = colonIdx > 0 ? formatted.slice(colonIdx + 1) : formatted;
                  return (
                    <div key={i} className="text-steam-text break-words">
                      <span className="text-steam-copper mr-1.5 select-none">›</span>
                      {kind ? (
                        <>
                          <span className="text-steam-amber">{kind}:</span>
                          <span>{detail}</span>
                        </>
                      ) : (
                        <span>{formatted}</span>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="pl-2 text-xs font-mono text-steam-muted italic">
                None (no reductions applicable)
              </div>
            )}
          </div>

          {/* Unified Side-by-Side Before / After Comparison Box */}
          <div className="border border-steam-border rounded-md bg-steam-bg overflow-hidden grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-steam-border">
            {/* Before Optimization */}
            <div className="flex flex-col min-w-0">
              <div className="px-3 py-2 border-b border-steam-border/70 bg-steam-surface/50 text-xs font-mono text-steam-muted tabular-nums">
                Before Optimization ({orig.length} instruction{orig.length === 1 ? '' : 's'})
              </div>
              <TacInstructionList instructions={orig} muted embedded uniform />
            </div>

            {/* After Optimization */}
            <div className="flex flex-col min-w-0">
              <div
                className={`px-3 py-2 border-b border-steam-border/70 bg-steam-surface/50 text-xs font-mono tabular-nums ${
                  hasOpt ? 'text-steam-amber font-medium' : 'text-steam-copper'
                }`}
              >
                After Optimization ({opt.length} instruction{opt.length === 1 ? '' : 's'})
              </div>
              <TacInstructionList instructions={opt} embedded uniform />
            </div>
          </div>
        </div>
      );
    }

    // Phase 6: Target Code Generation (Assembly / JVM Bytecode)
    if (phase.phase_number === 6) {
      const targetOutput = r.assembly || r.bytecode;
      if (targetOutput) {
        const lines = String(targetOutput).split(/\r?\n/);
        return (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
              <span className="text-steam-copper font-semibold">{r.tool || 'Target Output'}</span>
              <span className="text-steam-muted tabular-nums">{lines.length} lines</span>
            </div>
            <TargetCodeBlock code={String(targetOutput)} />
          </div>
        );
      }
      if (r.compiler_error || r.compiler_errors || (phase.errors && phase.errors.length > 0)) {
        if (errorDiags.length > 0) {
          return (
            <div className="space-y-1.5">
              {r.failure_reason && (
                <div className="text-steam-error text-xs font-semibold whitespace-normal break-words">
                  {r.failure_reason}
                </div>
              )}
              {errorDiags.map((diag, i) => (
                <DiagnosticCard
                  key={`${diag.id}-${i}`}
                  diag={diag}
                  onNavigate={onNavigateDiagnostic}
                  defaultExpanded={i === 0}
                />
              ))}
            </div>
          );
        }
        const errText = r.compiler_error || r.compiler_errors || phase.errors.join('\n');
        return (
          <div className="bg-steam-error/10 border border-steam-error/50 rounded-md p-3 space-y-1.5">
            {r.failure_reason && (
              <div className="text-steam-error text-xs font-semibold whitespace-normal break-words">
                {r.failure_reason}
              </div>
            )}
            <pre className="text-xs text-steam-error overflow-x-auto max-h-72 font-mono whitespace-pre-wrap break-words leading-relaxed">
              {errText}
            </pre>
          </div>
        );
      }
    }

    return (
      <pre className="bg-steam-panel/35 border border-steam-border rounded-md p-3 text-xs text-steam-text overflow-auto max-h-64 font-mono whitespace-pre-wrap">
        {JSON.stringify(r, null, 2)}
      </pre>
    );
  };

  if (isBlocked) {
    return (
      <div
        aria-disabled="true"
        className="border border-steam-border/50 rounded-lg bg-steam-panel/40 px-3 py-2 flex items-center justify-between opacity-75 select-none"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="font-mono font-bold text-xs tabular-nums shrink-0 text-steam-muted/70">
            0{phase.phase_number}
          </span>
          <span className="font-semibold text-xs sm:text-[13px] text-steam-muted tracking-tight truncate">
            {phase.phase_name}
          </span>
          <span className="text-[11px] font-mono font-medium shrink-0 whitespace-nowrap text-steam-muted/80">
            Blocked · Not Executed
          </span>
        </div>
        <span className="text-[11px] font-mono shrink-0 ml-2 whitespace-nowrap text-steam-muted/60">
          {haltedAtPhase ? `Halted at 0${haltedAtPhase}` : 'Upstream Failed'}
        </span>
      </div>
    );
  }

  const statusBadge =
    status === 'FAILED'
      ? { text: '✕ Failed', cls: 'text-steam-error' }
      : status === 'WARNING'
        ? {
            text: `⚠ Warning (${warningDiags.length || phase.warnings?.length || 1})`,
            cls: 'text-steam-warning',
          }
        : status === 'RUNNING'
          ? { text: 'Running...', cls: 'text-steam-amber' }
          : status === 'NOT_STARTED'
            ? { text: 'Not Started', cls: 'text-steam-muted' }
            : { text: '✓ Passed', cls: 'text-steam-success' };

  return (
    <div className={`border ${borderColor} rounded-lg overflow-hidden bg-steam-panel transition-colors`}>
      <button
        type="button"
        onClick={onToggle}
        className="w-full flex items-center justify-between px-3 py-2 bg-steam-surface/90 hover:bg-steam-surface transition-colors text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-steam-amber"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <span className={`font-mono font-bold text-xs tabular-nums shrink-0 ${indexColor}`}>
            0{phase.phase_number}
          </span>
          <span className="font-semibold text-xs sm:text-[13px] text-steam-text tracking-tight truncate">
            {phase.phase_name}
          </span>
          <span className={`text-[11px] font-mono font-medium shrink-0 whitespace-nowrap ${statusBadge.cls}`}>
            {statusBadge.text}
          </span>
        </div>
        <span
          className={`text-[11px] font-mono shrink-0 ml-2 whitespace-nowrap ${
            isOpen ? 'text-steam-copper' : 'text-steam-muted'
          }`}
        >
          {isOpen ? 'Collapse [-]' : 'Expand [+]'}
        </span>
      </button>

      {isOpen && (
        <div className="p-3 bg-steam-bg border-t border-steam-border">
          {renderPhaseBody()}
        </div>
      )}
    </div>
  );
}

export default function App() {
  const [view, setView] = useState<'landing' | 'workspace'>(() =>
    typeof window !== 'undefined' && window.location.hash === '#workspace'
      ? 'workspace'
      : 'landing'
  );
  const [language, setLanguage] = useState<string>('c');
  const [code, setCode] = useState<string>(DEFAULT_CODE['c']);
  const [uploadedFilename, setUploadedFilename] = useState<string | null>(null);
  const [stdin, setStdin] = useState<string>('');
  const [analyzing, setAnalyzing] = useState(false);
  const [running, setRunning] = useState(false);
  const [analyzeResult, setAnalyzeResult] = useState<AnalyzeResponse | null>(null);
  const [executeResult, setExecuteResult] = useState<ExecuteResponse | null>(null);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  const [executeError, setExecuteError] = useState<string | null>(null);
  const [openPhases, setOpenPhases] = useState<Set<number>>(new Set([1]));
  const [cursorPos, setCursorPos] = useState<{ line: number; col: number }>({ line: 1, col: 1 });
  const [copiedOutput, setCopiedOutput] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);

  // Resizable layout state (stored in CSS variables on workspaceRootRef so zero inline style props are needed)
  const [bottomFocus, setBottomFocus] = useState<'split' | 'stdin' | 'output'>('split');
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const leftColumnRef = useRef<HTMLDivElement | null>(null);
  const bottomRowRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<any>(null);
  const monacoRef = useRef<any>(null);
  const decorationsRef = useRef<any>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const clearMonacoDiagnostics = useCallback(() => {
    try {
      const model = editorRef.current?.getModel?.();
      if (model && monacoRef.current?.editor?.setModelMarkers) {
        monacoRef.current.editor.setModelMarkers(model, 'polycompile', []);
      }
      decorationsRef.current?.clear?.();
    } catch {
      // Ignore if editor is unmounted
    }
  }, []);

  const navigateToDiagnostic = useCallback((diag: CompilerDiagnostic) => {
    if (!diag.location_available || diag.line === null || !editorRef.current) return;
    const editor = editorRef.current;
    const model = editor.getModel?.();
    const maxLine = model ? model.getLineCount() : diag.line;
    const lineNumber = Math.max(1, Math.min(diag.line, maxLine));
    const maxCol = model ? model.getLineMaxColumn(lineNumber) : (diag.column ?? 1);
    const column = Math.max(1, Math.min(diag.column ?? 1, maxCol));

    editor.revealPositionInCenter?.({ lineNumber, column });
    editor.setPosition?.({ lineNumber, column });
    editor.focus?.();
  }, []);

  const navigateToWorkspace = useCallback((targetLang?: 'c' | 'cpp' | 'java') => {
    if (targetLang && targetLang !== language) {
      setLanguage(targetLang);
      setCode(DEFAULT_CODE[targetLang] || '');
      setUploadedFilename(null);
      setStdin('');
      setAnalyzeResult(null);
      setExecuteResult(null);
      setAnalyzeError(null);
      setExecuteError(null);
      setOpenPhases(new Set([1]));
      setCursorPos({ line: 1, col: 1 });
    }
    setView('workspace');
    if (typeof window !== 'undefined') {
      window.location.hash = 'workspace';
    }
  }, [language]);

  const navigateToLanding = useCallback(() => {
    setView('landing');
    if (typeof window !== 'undefined') {
      window.location.hash = 'overview';
    }
  }, []);

  const applyCssVar = useCallback((name: string, value: string) => {
    workspaceRef.current?.style.setProperty(name, value);
  }, []);

  const handleLanguageChange = (lang: string) => {
    setLanguage(lang);
    setCode(DEFAULT_CODE[lang] || '');
    setUploadedFilename(null);
    setUploadNotice(null);
    setStdin('');
    setAnalyzeResult(null);
    setExecuteResult(null);
    setAnalyzeError(null);
    setExecuteError(null);
    setOpenPhases(new Set([1]));
    setCursorPos({ line: 1, col: 1 });
  };

  const handleResetCode = () => {
    setCode(DEFAULT_CODE[language] || '');
    setUploadedFilename(null);
    setUploadNotice(null);
    setStdin('');
    setAnalyzeResult(null);
    setExecuteResult(null);
    setAnalyzeError(null);
    setExecuteError(null);
    setOpenPhases(new Set([1]));
    setCursorPos({ line: 1, col: 1 });
  };

  const handleNewFile = () => {
    setCode('');
    setUploadedFilename(null);
    setUploadNotice(null);
    setAnalyzeResult(null);
    setExecuteResult(null);
    setAnalyzeError(null);
    setExecuteError(null);
    setOpenPhases(new Set([1]));
    setCursorPos({ line: 1, col: 1 });
    editorRef.current?.focus?.();
  };

  const loadUploadedFile = useCallback(
    async (file: File) => {
      if (file.size > 200_000) {
        setUploadNotice('File too large (max 200 KB)');
        setTimeout(() => setUploadNotice(null), 2500);
        return;
      }
      const ext = file.name.split('.').pop()?.toLowerCase() || '';
      let detectedLang = language;
      if (ext === 'c' || ext === 'h') detectedLang = 'c';
      else if (ext === 'cpp' || ext === 'cc' || ext === 'cxx' || ext === 'hpp') detectedLang = 'cpp';
      else if (ext === 'java') detectedLang = 'java';

      const text = await file.text();
      setLanguage(detectedLang);
      setCode(text);
      setUploadedFilename(file.name);
      setAnalyzeResult(null);
      setExecuteResult(null);
      setAnalyzeError(null);
      setExecuteError(null);
      setOpenPhases(new Set([1]));
      setCursorPos({ line: 1, col: 1 });
      setUploadNotice(`Loaded ${file.name}`);
      setTimeout(() => setUploadNotice(null), 2200);
    },
    [language]
  );

  const handleFileInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      await loadUploadedFile(file);
    }
    e.target.value = '';
  };

  const handleDownloadCode = () => {
    const fallbackName = (FILE_META[language] || FILE_META.c).filename;
    const filename = uploadedFilename || fallbackName;
    const blob = new Blob([code], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleEditorMount = (editor: any, monaco: any) => {
    editorRef.current = editor;
    monacoRef.current = monaco;
    decorationsRef.current = editor.createDecorationsCollection?.([]) || null;
    const inputArea = editor.getDomNode?.()?.querySelector?.('textarea');
    if (inputArea) {
      inputArea.setAttribute('data-ms-editor', 'false');
      inputArea.setAttribute('spellcheck', 'false');
    }
    editor.onDidChangeCursorPosition?.((e: { position?: { lineNumber: number; column: number } }) => {
      if (e?.position) {
        setCursorPos({ line: e.position.lineNumber, col: e.position.column });
      }
    });
    const syncLayout = () => {
      try {
        monaco?.editor?.remeasureFonts?.();
        editor.layout();
      } catch {
        // Ignore if editor unmounted
      }
    };
    syncLayout();
    editor.focus();
    if (typeof document !== 'undefined' && (document as any).fonts?.ready) {
      (document as any).fonts.ready.then(syncLayout);
    }
    setTimeout(syncLayout, 150);
  };

  useEffect(() => {
    if (view !== 'workspace') return;
    const editor = editorRef.current;
    const monaco = monacoRef.current;
    const model = editor?.getModel?.();
    if (!editor || !monaco || !model) return;

    if (!analyzeResult) {
      clearMonacoDiagnostics();
      return;
    }

    const diagnostics = (analyzeResult.diagnostics ?? []).filter(
      (d) => d.location_available && d.line !== null && d.line >= 1
    );
    const lineCount = model.getLineCount();

    const markers = diagnostics.map((d) => {
      const startLineNumber = Math.max(1, Math.min(d.line as number, lineCount));
      const lineMaxCol = model.getLineMaxColumn(startLineNumber);
      const startColumn = Math.max(1, Math.min(d.column ?? 1, lineMaxCol));
      const endLineNumber =
        d.end_line && d.end_line >= startLineNumber
          ? Math.min(d.end_line, lineCount)
          : startLineNumber;
      const endMaxCol = model.getLineMaxColumn(endLineNumber);
      const endColumn =
        d.end_column && d.end_column > startColumn
          ? Math.min(d.end_column, endMaxCol)
          : Math.min(lineMaxCol, startColumn + 1);

      const severity =
        d.severity === 'error'
          ? (monaco.MarkerSeverity?.Error ?? 8)
          : d.severity === 'warning'
            ? (monaco.MarkerSeverity?.Warning ?? 4)
            : (monaco.MarkerSeverity?.Info ?? 2);

      return {
        startLineNumber,
        startColumn,
        endLineNumber,
        endColumn,
        severity,
        message: `[${d.id} · ${d.phase_name}] ${d.message}${d.suggested_fix ? `\nSuggested fix: ${d.suggested_fix}` : ''}`,
        source: 'PolyCompile',
      };
    });

    monaco.editor?.setModelMarkers?.(model, 'polycompile', markers);

    const lineMap = new Map<number, 'error' | 'warning'>();
    for (const d of diagnostics) {
      const ln = Math.max(1, Math.min(d.line as number, lineCount));
      const existing = lineMap.get(ln);
      if (d.severity === 'error' || !existing) {
        lineMap.set(ln, d.severity === 'error' ? 'error' : 'warning');
      }
    }

    const lineDecorations = Array.from(lineMap.entries()).map(([ln, sev]) => ({
      range: new monaco.Range(ln, 1, ln, 1),
      options: {
        isWholeLine: true,
        className: sev === 'error' ? 'poly-monaco-error-line' : 'poly-monaco-warning-line',
        linesDecorationsClassName: sev === 'error' ? 'poly-monaco-error-bar' : 'poly-monaco-warning-bar',
      },
    }));

    decorationsRef.current?.set?.(lineDecorations);
  }, [analyzeResult, view, language, clearMonacoDiagnostics]);

  const handleAnalyze = useCallback(async () => {
    setAnalyzing(true);
    setAnalyzeError(null);
    setAnalyzeResult(null);
    clearMonacoDiagnostics();
    try {
      const result = await analyzeCode(language, code);
      setAnalyzeResult(result);
      const firstFailed = result.phases.find((p) => getEffectivePhaseStatus(p) === 'FAILED');
      const firstWarn = result.phases.find((p) => getEffectivePhaseStatus(p) === 'WARNING');
      setOpenPhases(new Set([firstFailed ? firstFailed.phase_number : firstWarn ? firstWarn.phase_number : 1]));
    } catch (e: unknown) {
      setAnalyzeError(e instanceof Error ? e.message : 'Analysis failed');
    } finally {
      setAnalyzing(false);
    }
  }, [language, code, clearMonacoDiagnostics]);

  const handleRun = useCallback(async () => {
    setRunning(true);
    setExecuteError(null);
    setExecuteResult(null);
    try {
      const result = await executeCode(language, code, stdin);
      setExecuteResult(result);
    } catch (e: unknown) {
      setExecuteError(e instanceof Error ? e.message : 'Execution failed');
    } finally {
      setRunning(false);
    }
  }, [language, code, stdin]);

  useEffect(() => {
    if (view !== 'workspace') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        if (e.shiftKey) {
          if (!analyzing) void handleAnalyze();
        } else {
          if (!running) void handleRun();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [view, analyzing, running, handleAnalyze, handleRun]);

  const handleCopyOutput = async () => {
    const parts: string[] = [];
    if (executeResult?.compilation_error) parts.push(executeResult.compilation_error);
    if (executeResult?.stdout) parts.push(executeResult.stdout);
    if (executeResult?.stderr) parts.push(executeResult.stderr);
    if (executeError) parts.push(executeError);
    const text = parts.join('\n').trim();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedOutput(true);
      setTimeout(() => setCopiedOutput(false), 1500);
    } catch {
      // Clipboard blocked in restricted iframe
    }
  };

  const togglePhase = (phaseNum: number) => {
    setOpenPhases((prev) => {
      const next = new Set(prev);
      if (next.has(phaseNum)) next.delete(phaseNum);
      else next.add(phaseNum);
      return next;
    });
  };

  // Drag splitters
  const startColumnsDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    const container = workspaceRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const onMove = (mv: MouseEvent) => {
      const pct = ((mv.clientX - rect.left) / Math.max(rect.width, 1)) * 100;
      const clamped = Math.min(72, Math.max(30, pct));
      applyCssVar('--poly-left-w', `${clamped.toFixed(2)}%`);
      editorRef.current?.layout?.();
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const startBottomHeightDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    const col = leftColumnRef.current;
    if (!col) return;
    const rect = col.getBoundingClientRect();
    const onMove = (mv: MouseEvent) => {
      const bottomPx = rect.bottom - mv.clientY;
      const clamped = Math.min(Math.max(130, bottomPx), Math.max(220, rect.height - 160));
      applyCssVar('--poly-bottom-h', `${Math.round(clamped)}px`);
      editorRef.current?.layout?.();
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const startStdinWidthDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    const row = bottomRowRef.current;
    if (!row) return;
    const rect = row.getBoundingClientRect();
    const onMove = (mv: MouseEvent) => {
      const pct = ((mv.clientX - rect.left) / Math.max(rect.width, 1)) * 100;
      const clamped = Math.min(68, Math.max(22, pct));
      applyCssVar('--poly-stdin-w', `${clamped.toFixed(2)}%`);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  if (view === 'landing') {
    return <LandingPage onOpenCompiler={navigateToWorkspace} />;
  }

  const meta = FILE_META[language] || FILE_META.c;

  return (
    <div className="h-screen w-screen flex flex-col bg-steam-bg text-steam-text overflow-hidden select-text">
      {/* Top Header & Action Bar */}
      <header className="h-11 bg-steam-surface border-b border-steam-border px-3 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={navigateToLanding}
            title="Back to PolyCompile Overview"
            className="flex items-center gap-2.5 min-w-0 group focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-steam-amber rounded"
          >
            <div className="w-7 h-7 rounded-md bg-steam-bg border border-steam-copper/60 flex items-center justify-center shrink-0">
            <svg viewBox="0 0 36 36" className="w-5 h-5" aria-hidden="true">
              <polygon
                points="18,2 32,10 32,26 18,34 4,26 4,10"
                fill="#1a1510"
                stroke="#b87333"
                strokeWidth="2"
              />
              <polygon
                points="18,5 29,11.5 29,24.5 18,31 7,24.5 7,11.5"
                fill="#2a1f14"
                stroke="#d49a6a"
                strokeWidth="0.9"
                strokeOpacity="0.7"
              />
              <path
                d="M12.5 14L8.5 18l4 4M23.5 14l4 4-4 4"
                fill="none"
                stroke="#cfc2ae"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path d="M16 23l2.2-10h1.6L17.6 23H16z" fill="#d49a6a" />
            </svg>
          </div>
            <div className="flex items-baseline gap-2.5 min-w-0">
              <h1 className="text-sm sm:text-base font-bold text-[#d49a6a] tracking-wide whitespace-nowrap group-hover:underline underline-offset-4">
                PolyCompile
              </h1>
              <span className="hidden sm:inline text-xs font-mono text-steam-muted whitespace-nowrap">
                C · C++ · Java
              </span>
            </div>
          </button>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleResetCode}
            className="flex items-center gap-1 px-2.5 py-1 text-xs font-mono text-steam-muted hover:text-steam-text border border-steam-border hover:border-steam-copper rounded bg-steam-bg transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-steam-amber"
          >
            <span>Reset</span>
          </button>

          <button
            type="button"
            onClick={handleRun}
            disabled={running}
            title="Run Program (Ctrl+Enter)"
            className="flex items-center gap-1.5 px-3 py-1 bg-steam-bronze hover:bg-steam-amber border border-steam-amber/60 text-steam-bg font-bold text-xs rounded transition-colors disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-steam-gold"
          >
            <svg viewBox="0 0 20 20" className="w-3.5 h-3.5 shrink-0" fill="currentColor" aria-hidden="true">
              <path d="M6.5 4.5v11l9-5.5-9-5.5z" />
            </svg>
            <span>{running ? 'Running...' : 'Run Program'}</span>
          </button>

          <button
            type="button"
            onClick={handleAnalyze}
            disabled={analyzing}
            title="Analyze 6 Phases (Ctrl+Shift+Enter)"
            className="flex items-center gap-1.5 px-3 py-1 bg-[#3a2b1c] hover:bg-[#4a3723] border border-[#d49a6a]/65 hover:border-[#d49a6a] text-[#d49a6a] font-semibold text-xs rounded transition-colors disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d49a6a]"
          >
            <svg
              viewBox="0 0 20 20"
              className="w-3.5 h-3.5 shrink-0"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M10 3L3 6.5 10 10l7-3.5L10 3zM3 10l7 3.5 7-3.5M3 13.5L10 17l7-3.5"
              />
            </svg>
            <span>{analyzing ? 'Analyzing...' : 'Analyze 6 Phases'}</span>
          </button>
        </div>
      </header>

      {/* Main Workspace */}
      <div className="flex-1 flex flex-col lg:flex-row overflow-hidden px-1.5 pb-1.5 pt-1 gap-1.5">
        <LanguageToolbar selected={language} onSelect={handleLanguageChange} />

        {/* Split Two-Column Workspace */}
        <div
          ref={workspaceRef}
          className="flex-1 flex flex-col lg:flex-row overflow-hidden min-w-0 min-h-0 gap-1 lg:gap-0"
        >
          {/* Left Column: Editor + Horizontal Splitter + Side-by-Side Stdin / Output */}
          <div
            ref={leftColumnRef}
            className="w-full lg:w-[var(--poly-left-w,52%)] flex flex-col min-h-0 overflow-hidden shrink-0"
          >
            {/* Top Editor Card (Screenshot-matched file bar + tab strip + Monaco) */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDraggingFile(true);
              }}
              onDragLeave={() => setIsDraggingFile(false)}
              onDrop={async (e) => {
                e.preventDefault();
                setIsDraggingFile(false);
                const file = e.dataTransfer.files?.[0];
                if (file) await loadUploadedFile(file);
              }}
              className={`flex-1 flex flex-col border rounded-lg overflow-hidden bg-steam-bg min-h-[180px] transition-colors ${
                isDraggingFile ? 'border-steam-amber' : 'border-steam-border'
              }`}
            >
              {/* Action Toolbar Strip: New File | Open / Upload | Download / Save */}
              <div className="bg-steam-surface border-b border-steam-border px-2.5 py-1.5 flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-2 min-w-0 flex-wrap">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".c,.h,.cpp,.cc,.cxx,.hpp,.java,.txt"
                    onChange={handleFileInputChange}
                    className="hidden"
                    aria-label="Open or upload source file"
                  />

                  <button
                    type="button"
                    onClick={handleNewFile}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-steam-text hover:text-steam-amber bg-steam-bg/60 hover:bg-steam-bg border border-steam-border hover:border-steam-copper rounded transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-steam-amber"
                  >
                    <svg
                      viewBox="0 0 16 16"
                      className="w-3.5 h-3.5 text-steam-muted shrink-0"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      aria-hidden="true"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M3.5 2h6l3 3v9a.5.5 0 0 1-.5.5h-8.5a.5.5 0 0 1-.5-.5V2.5a.5.5 0 0 1 .5-.5z"
                      />
                      <path strokeLinecap="round" strokeLinejoin="round" d="M8 7v4M6 9h4" />
                    </svg>
                    <span>New File</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    title="Open or upload a .c, .cpp, or .java file (or drag & drop)"
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-steam-text hover:text-steam-amber bg-steam-bg/60 hover:bg-steam-bg border border-steam-border hover:border-steam-copper rounded transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-steam-amber"
                  >
                    <svg
                      viewBox="0 0 16 16"
                      className="w-3.5 h-3.5 text-steam-muted shrink-0"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      aria-hidden="true"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M3.5 2h6l3 3v9a.5.5 0 0 1-.5.5h-8.5a.5.5 0 0 1-.5-.5V2.5a.5.5 0 0 1 .5-.5z"
                      />
                      <path strokeLinecap="round" strokeLinejoin="round" d="M8 11V7M6.3 8.7L8 7l1.7 1.7" />
                    </svg>
                    <span>Open / Upload</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleDownloadCode}
                    title={`Download / save ${uploadedFilename || meta.filename}`}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-steam-text hover:text-steam-amber bg-steam-bg/60 hover:bg-steam-bg border border-steam-border hover:border-steam-copper rounded transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-steam-amber"
                  >
                    <svg
                      viewBox="0 0 16 16"
                      className="w-3.5 h-3.5 text-steam-muted shrink-0"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      aria-hidden="true"
                    >
                      <path strokeLinecap="round" strokeLinejoin="round" d="M8 2.5v7M5.5 7.5L8 10l2.5-2.5" />
                      <path strokeLinecap="round" strokeLinejoin="round" d="M2.5 11.5v1.5a.5.5 0 0 0 .5.5h10a.5.5 0 0 0 .5-.5v-1.5" />
                    </svg>
                    <span>Download / Save</span>
                  </button>

                  {uploadNotice && (
                    <span className="text-[11px] font-mono text-steam-success whitespace-nowrap pl-1">
                      · {uploadNotice}
                    </span>
                  )}
                </div>

                <span className="text-[11px] font-mono text-steam-muted tabular-nums whitespace-nowrap">
                  Ln {cursorPos.line}, Col {cursorPos.col}
                </span>
              </div>

              {/* Active File Tab Strip */}
              <div className="bg-steam-panel/70 border-b border-steam-border px-2.5 py-1.5 flex items-center justify-between gap-2 shrink-0">
                <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded bg-steam-bg border border-steam-border/80">
                  <span className="w-2 h-2 rounded-full bg-steam-amber shrink-0" aria-hidden="true" />
                  <span className="text-steam-text text-xs font-medium font-mono truncate">
                    {uploadedFilename || meta.filename}
                  </span>
                </div>
              </div>

              <div className="flex-1 min-h-0 relative w-full">
                <Editor
                  key={language}
                  height="100%"
                  language={meta.monaco}
                  value={code}
                  onChange={(v) => {
                    setCode(v ?? '');
                    clearMonacoDiagnostics();
                  }}
                  theme={MONACO_THEME_NAME}
                  beforeMount={definePolyCompileMonacoTheme}
                  onMount={handleEditorMount}
                  options={BASE_EDITOR_OPTIONS}
                />
              </div>
            </div>

            {/* Horizontal Resize Handle */}
            <div
              role="separator"
              aria-orientation="horizontal"
              aria-label="Resize editor and output height"
              onMouseDown={startBottomHeightDrag}
              className="hidden lg:flex h-0.5 items-center justify-center cursor-row-resize group shrink-0 relative before:absolute before:inset-x-0 before:-inset-y-1 before:z-10"
            >
              <span className="w-10 h-0.5 rounded-full bg-steam-border/70 group-hover:bg-steam-copper transition-colors" />
            </div>

            {/* Bottom Side-by-Side Split: Input (stdin) & Output */}
            <div
              ref={bottomRowRef}
              className="mt-0.5 lg:mt-0 h-44 lg:h-[var(--poly-bottom-h,168px)] flex flex-col sm:flex-row min-h-0 shrink-0 gap-0.5 sm:gap-0"
            >
              {/* Input (stdin) Pane */}
              {bottomFocus !== 'output' && (
                <div
                  className={`${
                    bottomFocus === 'stdin'
                      ? 'w-full'
                      : 'w-full sm:w-[var(--poly-stdin-w,38%)]'
                  } flex flex-col border border-steam-border rounded-lg overflow-hidden bg-steam-panel shrink-0 min-h-0`}
                >
                  <div className="bg-steam-surface border-b border-steam-border px-2.5 py-1 flex items-center justify-between gap-2 shrink-0">
                    <span className="text-steam-text text-xs font-semibold font-mono">
                      Input (stdin)
                    </span>
                    <div className="flex items-center gap-1">
                      {stdin.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setStdin('')}
                          className="text-[11px] font-mono text-steam-muted hover:text-steam-amber px-1.5 py-0.5 rounded transition-colors"
                        >
                          Clear
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setBottomFocus(bottomFocus === 'stdin' ? 'split' : 'stdin')}
                        title={bottomFocus === 'stdin' ? 'Restore split view' : 'Expand Input pane'}
                        className="text-[10px] font-mono text-steam-muted hover:text-steam-amber px-1.5 py-0.5 rounded border border-steam-border/70 bg-steam-bg/60 transition-colors"
                      >
                        {bottomFocus === 'stdin' ? 'Split' : 'Max'}
                      </button>
                    </div>
                  </div>
                  <div className="flex-1 bg-steam-bg p-2 min-h-0">
                    <textarea
                      value={stdin}
                      onChange={(e) => setStdin(e.target.value)}
                      data-ms-editor="false"
                      spellCheck={false}
                      placeholder="Enter standard input (stdin)..."
                      className="w-full h-full bg-transparent text-steam-text font-mono text-xs resize-none outline-none leading-relaxed"
                    />
                  </div>
                </div>
              )}

              {/* Vertical Splitter between Input and Output */}
              {bottomFocus === 'split' && (
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="Resize stdin and output panes"
                  onMouseDown={startStdinWidthDrag}
                  className="hidden sm:flex w-0.5 items-center justify-center cursor-col-resize group shrink-0 relative before:absolute before:inset-y-0 before:-inset-x-1 before:z-10"
                >
                  <span className="h-8 w-0.5 rounded-full bg-steam-border/70 group-hover:bg-steam-copper transition-colors" />
                </div>
              )}

              {/* Output Pane */}
              {bottomFocus !== 'stdin' && (
                <div className="flex-1 flex flex-col border border-steam-border rounded-lg overflow-hidden bg-steam-panel min-w-0 min-h-0">
                  <div className="bg-steam-surface border-b border-steam-border px-2.5 py-1 flex items-center justify-between gap-2 shrink-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-steam-text text-xs font-semibold font-mono">Output</span>
                      {executeResult && (
                        <>
                          <span
                            className={`text-[11px] font-mono font-medium whitespace-nowrap ${
                              executeResult.success ? 'text-steam-success' : 'text-steam-error'
                            }`}
                          >
                            {executeResult.success ? '✓ Success' : '✕ Failed'}
                          </span>
                          <span className="text-[11px] font-mono text-steam-muted tabular-nums whitespace-nowrap">
                            {executeResult.execution_time_ms.toFixed(0)} ms
                          </span>
                        </>
                      )}
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {(executeResult || executeError) && (
                        <button
                          type="button"
                          onClick={handleCopyOutput}
                          className="text-[11px] font-mono text-steam-muted hover:text-steam-amber px-1.5 py-0.5 rounded transition-colors whitespace-nowrap"
                        >
                          {copiedOutput ? 'Copied' : 'Copy'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setBottomFocus(bottomFocus === 'output' ? 'split' : 'output')}
                        title={bottomFocus === 'output' ? 'Restore split view' : 'Expand Output pane'}
                        className="text-[10px] font-mono text-steam-muted hover:text-steam-amber px-1.5 py-0.5 rounded border border-steam-border/70 bg-steam-bg/60 transition-colors whitespace-nowrap"
                      >
                        {bottomFocus === 'output' ? 'Split' : 'Max'}
                      </button>
                    </div>
                  </div>
                  <div className="flex-1 overflow-auto p-2 bg-steam-bg font-mono text-xs leading-relaxed">
                    {executeError && <p className="text-steam-error font-mono">{executeError}</p>}
                    {!executeResult && !executeError && !running && (
                      <p className="text-steam-muted italic">
                        Click &quot;Run Program&quot; to compile and execute {meta.filename}.
                      </p>
                    )}
                    {running && (
                      <p className="text-steam-amber">
                        Compiling and executing {meta.filename}...
                      </p>
                    )}
                    {executeResult && (
                      <div className="space-y-1">
                        <p className="text-steam-muted">
                          $ ./polycompile --run {meta.filename}
                          {stdin.trim() ? ' < stdin' : ''}
                        </p>
                        {executeResult.compilation_error && (
                          <pre className="text-steam-error whitespace-pre-wrap break-words">
                            {executeResult.compilation_error}
                          </pre>
                        )}
                        {executeResult.stdout && (
                          <pre className="text-steam-text whitespace-pre-wrap break-words">
                            {executeResult.stdout}
                          </pre>
                        )}
                        {executeResult.stderr &&
                          executeResult.stderr !== executeResult.compilation_error && (
                            <pre className="text-steam-error whitespace-pre-wrap break-words">
                              {executeResult.stderr}
                            </pre>
                          )}
                        <p
                          className={
                            executeResult.exit_code === 0
                              ? 'text-steam-muted pt-0.5 tabular-nums'
                              : 'text-steam-error pt-0.5 tabular-nums'
                          }
                        >
                          Process exited with status {executeResult.exit_code}
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Vertical Column Resize Handle */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize workspace columns"
            onMouseDown={startColumnsDrag}
            className="hidden lg:flex w-0.5 items-center justify-center cursor-col-resize group shrink-0 relative before:absolute before:inset-y-0 before:-inset-x-1 before:z-10"
          >
            <span className="h-12 w-0.5 rounded-full bg-steam-border/70 group-hover:bg-steam-copper transition-colors" />
          </div>

          {/* Right Column: Compiler Phase Analysis */}
          <div className="flex-1 flex flex-col h-full border border-steam-border rounded-lg bg-steam-panel overflow-hidden min-w-0 min-h-[220px]">
            <div className="bg-steam-surface border-b border-steam-border px-3 py-1.5 flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-baseline gap-2 min-w-0">
                <span className="text-steam-amber font-semibold text-xs sm:text-sm truncate">
                  Compiler Phase Analysis
                </span>
                <span className="text-xs font-mono text-steam-muted whitespace-nowrap tabular-nums">
                  {analyzeResult
                    ? (() => {
                        const executedCount = analyzeResult.phases.filter(
                          (p) => getEffectivePhaseStatus(p) !== 'BLOCKED'
                        ).length;
                        return `· ${executedCount}/6 phases`;
                      })()
                    : '· 6 phases'}
                </span>
              </div>
              {analyzeResult && (
                <div className="flex items-center gap-2.5 shrink-0">
                  {(() => {
                    const failedPhase = analyzeResult.phases.find(
                      (p) => getEffectivePhaseStatus(p) === 'FAILED'
                    );
                    if (failedPhase) {
                      return (
                        <span className="hidden sm:inline text-xs font-mono text-steam-error font-semibold whitespace-nowrap tabular-nums">
                          Halted at Phase 0{failedPhase.phase_number}
                        </span>
                      );
                    }
                    if (analyzeResult.status === 'WARNING') {
                      return (
                        <span className="hidden sm:inline text-xs font-mono text-steam-warning font-semibold whitespace-nowrap tabular-nums">
                          {analyzeResult.summary?.total_warnings || analyzeResult.warnings?.length || 1} Warning(s)
                        </span>
                      );
                    }
                    return null;
                  })()}
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setOpenPhases(
                          new Set(
                            analyzeResult.phases
                              .filter((p) => getEffectivePhaseStatus(p) !== 'BLOCKED')
                              .map((p) => p.phase_number)
                          )
                        )
                      }
                      className="text-steam-copper hover:text-steam-amber text-xs font-mono transition-colors whitespace-nowrap"
                    >
                      Expand all
                    </button>
                    <span className="text-steam-border font-mono">|</span>
                    <button
                      type="button"
                      onClick={() => setOpenPhases(new Set())}
                      className="text-steam-copper hover:text-steam-amber text-xs font-mono transition-colors whitespace-nowrap"
                    >
                      Collapse all
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
              {analyzeError && (
                <div className="bg-steam-bg border border-steam-error rounded-lg p-2.5">
                  <p className="text-steam-error font-semibold text-xs">Analysis Error</p>
                  <p className="text-steam-error text-xs mt-0.5 font-mono">{analyzeError}</p>
                </div>
              )}

              {!analyzeResult && !analyzeError && !analyzing && (
                <div className="h-full flex flex-col items-center justify-center text-center p-4 text-steam-muted">
                  <p className="font-semibold text-sm text-steam-text mb-1">No Analysis Run Yet</p>
                  <p className="text-xs max-w-sm leading-relaxed">
                    Click <strong className="text-steam-copper">&quot;Analyze 6 Phases&quot;</strong> above to inspect Lexical, Syntax, Semantic, Intermediate Code, Optimization, and Target Code Generation for your {meta.label} program.
                  </p>
                </div>
              )}

              {analyzing && (
                <div className="h-full flex flex-col items-center justify-center text-center p-4 text-steam-amber">
                  <p className="font-mono text-xs">
                    Running compiler analysis pipeline sequentially...
                  </p>
                </div>
              )}

              {analyzeResult && (() => {
                const failedPhaseNum =
                  analyzeResult.phases.find((p) => getEffectivePhaseStatus(p) === 'FAILED')
                    ?.phase_number ?? null;

                return (
                  <>
                    {analyzeResult.phases.map((phase) => (
                      <PhasePanel
                        key={phase.phase_number}
                        phase={phase}
                        isOpen={openPhases.has(phase.phase_number)}
                        onToggle={() => togglePhase(phase.phase_number)}
                        onNavigateDiagnostic={navigateToDiagnostic}
                        haltedAtPhase={failedPhaseNum}
                      />
                    ))}
                  </>
                );
              })()}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
