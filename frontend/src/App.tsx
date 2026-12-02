import { useState, useEffect, useCallback, useRef } from 'react';
import Editor from '@monaco-editor/react';
import { analyzeCode, executeCode, getLanguages } from './services/api';
import { LanguageToolbar } from './components/LanguageToolbar';
import type { AnalyzeResponse, ExecuteResponse, Language, PhaseResult } from './types';

const DEFAULT_CODE: Record<string, string> = {
  c: `#include <stdio.h>

int main() {
    int a = 10;
    int b = 20;
    printf("Sum = %d\\n", a + b);
    return 0;
}`,
  cpp: `#include <iostream>
using namespace std;

int main() {
    int a = 10;
    int b = 20;
    cout << "Sum = " << a + b << endl;
    return 0;
}`,
  java: `public class Main {
    public static void main(String[] args) {
        int a = 10;
        int b = 20;
        System.out.println("Sum = " + (a + b));
    }
}`,
};

const PHASE_COLORS = [
  'border-blue-700/60',
  'border-emerald-700/60', 
  'border-amber-700/60',
  'border-purple-700/60',
  'border-pink-700/60',
  'border-cyan-700/60',
];

const EDITOR_OPTIONS = {
  fontSize: 14,
  fontFamily: "'Consolas', 'JetBrains Mono', 'Courier New', monospace",
  fontLigatures: false,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  wordWrap: 'on' as const,
  lineNumbers: 'on' as const,
  renderLineHighlight: 'all' as const,
  automaticLayout: true,
  tabSize: 4,
  cursorBlinking: 'blink' as const,
  cursorSmoothCaretAnimation: 'off' as const,
  cursorStyle: 'line' as const,
  cursorWidth: 2,
  fixedOverflowWidgets: true,
  padding: { top: 10, bottom: 10 },
};

function PhasePanel({ phase, isOpen, onToggle }: { phase: PhaseResult; isOpen: boolean; onToggle: () => void }) {
  const borderColor = PHASE_COLORS[phase.phase_number - 1] || 'border-steam-border';

  const renderResult = () => {
    if (!phase.result) return <p className="text-steam-muted text-xs italic">No output produced</p>;
    const r = phase.result;

    // Phase 1: Tokens table
    if (phase.phase_number === 1 && Array.isArray(r)) {
      return (
        <div className="overflow-auto max-h-72 border border-steam-border rounded">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="bg-steam-panel text-steam-copper sticky top-0">
                <th className="border-b border-steam-border px-2.5 py-1.5 text-left font-mono">#</th>
                <th className="border-b border-steam-border px-2.5 py-1.5 text-left font-mono">Type</th>
                <th className="border-b border-steam-border px-2.5 py-1.5 text-left font-mono">Lexeme</th>
                <th className="border-b border-steam-border px-2.5 py-1.5 text-left font-mono">Line</th>
                <th className="border-b border-steam-border px-2.5 py-1.5 text-left font-mono">Col</th>
              </tr>
            </thead>
            <tbody>
              {r.map((tok: any, i: number) => (
                <tr key={i} className={i % 2 === 0 ? 'bg-steam-bg hover:bg-steam-surface' : 'bg-steam-panel hover:bg-steam-surface'}>
                  <td className="px-2.5 py-1 text-steam-muted font-mono">{i + 1}</td>
                  <td className="px-2.5 py-1 text-steam-amber font-mono font-medium">{tok.token_type}</td>
                  <td className="px-2.5 py-1 text-steam-text font-mono">{tok.lexeme}</td>
                  <td className="px-2.5 py-1 text-steam-muted font-mono">{tok.line}</td>
                  <td className="px-2.5 py-1 text-steam-muted font-mono">{tok.column}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }

    // Phase 2: AST
    if (phase.phase_number === 2 && r.ast) {
      return (
        <div className="space-y-2">
          {r.constructs && (
            <div>
              <p className="text-steam-copper text-xs font-semibold uppercase mb-1">Recognized Constructs:</p>
              <div className="flex flex-wrap gap-1.5">
                {r.constructs.map((c: string, i: number) => (
                  <span key={i} className="bg-steam-panel border border-steam-border text-steam-amber text-xs px-2 py-0.5 rounded font-mono">
                    {c}
                  </span>
                ))}
              </div>
            </div>
          )}
          <p className="text-steam-copper text-xs font-semibold uppercase">Abstract Syntax Tree (AST):</p>
          <pre className="bg-steam-bg border border-steam-border rounded p-3 text-xs text-steam-text overflow-auto max-h-72 font-mono">
            {JSON.stringify(r.ast, null, 2)}
          </pre>
        </div>
      );
    }

    // Phase 3: Symbol table
    if (phase.phase_number === 3 && r.symbol_table) {
      return (
        <div className="space-y-2">
          <p className="text-steam-copper text-xs font-semibold uppercase">Symbol Table:</p>
          <div className="overflow-auto max-h-64 border border-steam-border rounded">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="bg-steam-panel text-steam-copper sticky top-0">
                  <th className="border-b border-steam-border px-2.5 py-1.5 text-left font-mono">Name</th>
                  <th className="border-b border-steam-border px-2.5 py-1.5 text-left font-mono">Type</th>
                  <th className="border-b border-steam-border px-2.5 py-1.5 text-left font-mono">Scope</th>
                  <th className="border-b border-steam-border px-2.5 py-1.5 text-left font-mono">Declared</th>
                  <th className="border-b border-steam-border px-2.5 py-1.5 text-left font-mono">Used At</th>
                </tr>
              </thead>
              <tbody>
                {r.symbol_table.map((sym: any, i: number) => (
                  <tr key={i} className={i % 2 === 0 ? 'bg-steam-bg hover:bg-steam-surface' : 'bg-steam-panel hover:bg-steam-surface'}>
                    <td className="px-2.5 py-1 text-steam-amber font-mono font-medium">{sym.name}</td>
                    <td className="px-2.5 py-1 text-steam-text font-mono">{sym.type}</td>
                    <td className="px-2.5 py-1 text-steam-muted font-mono">{sym.scope}</td>
                    <td className="px-2.5 py-1 text-steam-muted font-mono">L{sym.declared_at}</td>
                    <td className="px-2.5 py-1 text-steam-muted font-mono">
                      {(sym.used_at || []).map((l: number) => `L${l}`).join(', ') || '-'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {r.checks_passed && r.checks_passed.length > 0 && (
            <div>
              <p className="text-steam-copper text-xs font-semibold uppercase mb-1">Semantic Checks Passed:</p>
              <ul className="list-disc list-inside text-steam-success text-xs font-mono space-y-0.5">
                {r.checks_passed.map((c: string, i: number) => <li key={i}>{c}</li>)}
              </ul>
            </div>
          )}
        </div>
      );
    }

    // Phase 4: TAC
    if (phase.phase_number === 4 && r.instructions) {
      return (
        <div className="space-y-2">
          <div className="flex gap-4 text-xs font-mono text-steam-muted">
            <span>Temporaries: <span className="text-steam-amber font-semibold">{r.temp_count}</span></span>
            <span>Labels: <span className="text-steam-amber font-semibold">{r.label_count}</span></span>
          </div>
          <pre className="bg-steam-bg border border-steam-border rounded p-3 text-xs text-steam-text overflow-auto max-h-64 font-mono leading-relaxed">
            {r.instructions.length > 0 ? r.instructions.join('\n') : '(no instructions generated)'}
          </pre>
        </div>
      );
    }

    // Phase 5: Optimization
    if (phase.phase_number === 5 && r.original) {
      return (
        <div className="space-y-2">
          {r.transformations && r.transformations.length > 0 ? (
            <div>
              <p className="text-steam-copper text-xs font-semibold uppercase mb-1">Optimizations Applied:</p>
              <ul className="list-disc list-inside text-steam-success text-xs font-mono space-y-0.5">
                {r.transformations.map((t: string, i: number) => <li key={i}>{t}</li>)}
              </ul>
            </div>
          ) : (
            <p className="text-steam-muted text-xs italic">No optimizations applicable for this code.</p>
          )}
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div>
              <p className="text-steam-copper text-xs font-semibold mb-1">Before Optimization:</p>
              <pre className="bg-steam-bg border border-steam-border rounded p-2 text-xs text-steam-muted overflow-auto max-h-56 font-mono">
                {r.original.join('\n')}
              </pre>
            </div>
            <div>
              <p className="text-steam-copper text-xs font-semibold mb-1">After Optimization:</p>
              <pre className="bg-steam-bg border border-steam-border rounded p-2 text-xs text-steam-text overflow-auto max-h-56 font-mono">
                {r.optimized.join('\n')}
              </pre>
            </div>
          </div>
        </div>
      );
    }

    // Phase 6: Assembly / Bytecode
    if (phase.phase_number === 6) {
      if (r.assembly) {
        return (
          <pre className="bg-steam-bg border border-steam-border rounded p-3 text-xs text-steam-text overflow-auto max-h-72 font-mono leading-relaxed">
            {r.assembly}
          </pre>
        );
      }
      if (r.bytecode) {
        return (
          <pre className="bg-steam-bg border border-steam-border rounded p-3 text-xs text-steam-text overflow-auto max-h-72 font-mono leading-relaxed">
            {r.bytecode}
          </pre>
        );
      }
      if (r.compiler_error || r.compiler_errors) {
        return (
          <div className="space-y-2">
            {r.failure_reason && (
              <p className="text-steam-error text-xs font-semibold">{r.failure_reason}</p>
            )}
            <pre className="bg-steam-bg border border-red-900 rounded p-3 text-xs text-red-400 overflow-auto max-h-72 font-mono">
              {r.compiler_error || r.compiler_errors}
            </pre>
          </div>
        );
      }
    }

    return (
      <pre className="bg-steam-bg border border-steam-border rounded p-3 text-xs text-steam-text overflow-auto max-h-64 font-mono">
        {JSON.stringify(r, null, 2)}
      </pre>
    );
  };

  return (
    <div className={`border ${borderColor} rounded-lg overflow-hidden mb-2.5 bg-steam-panel/60 transition-all`}>
      <button
        onClick={onToggle}
        className="w-full flex items-center justify-between px-3.5 py-2.5 bg-steam-surface/90 hover:bg-steam-surface transition-colors text-left"
      >
        <div className="flex items-center gap-2.5">
          <span className="w-7 h-7 rounded flex items-center justify-center font-mono font-bold text-xs bg-steam-bg border border-steam-border text-steam-copper">
            0{phase.phase_number}
          </span>
          <span className="font-semibold text-sm text-steam-text">{phase.phase_name}</span>
          {phase.success ? (
            <span className="text-[11px] font-mono font-medium text-steam-success border border-steam-success/50 bg-steam-success/10 px-1.5 py-0.5 rounded">
              Pass
            </span>
          ) : (
            <span className="text-[11px] font-mono font-medium text-steam-error border border-steam-error/50 bg-steam-error/10 px-1.5 py-0.5 rounded">
              Error
            </span>
          )}
        </div>
        <span className="text-steam-muted text-xs font-mono">{isOpen ? 'Collapse [-]' : 'Expand [+]'}</span>
      </button>

      {isOpen && (
        <div className="p-3.5 bg-steam-bg/95 border-t border-steam-border space-y-3">
          {/* Actual Process */}
          <div>
            <h4 className="text-steam-copper text-xs font-semibold uppercase tracking-wider mb-1">Process</h4>
            <p className="text-steam-text text-xs leading-relaxed">{phase.description}</p>
          </div>

          {/* Generated Result */}
          <div>
            <h4 className="text-steam-copper text-xs font-semibold uppercase tracking-wider mb-1.5">Generated Result</h4>
            {renderResult()}
          </div>

          {/* Errors */}
          {phase.errors && phase.errors.length > 0 && (
            <div className="p-2.5 bg-red-950/30 border border-red-900 rounded">
              <h4 className="text-steam-error text-xs font-semibold uppercase tracking-wider mb-1">Errors</h4>
              <ul className="list-disc list-inside text-steam-error text-xs space-y-0.5 font-mono">
                {phase.errors.map((e, i) => <li key={i}>{e}</li>)}
              </ul>
            </div>
          )}

          {/* Explanation */}
          <div>
            <h4 className="text-steam-copper text-xs font-semibold uppercase tracking-wider mb-1">Explanation</h4>
            <p className="text-steam-muted text-xs leading-relaxed">{phase.explanation}</p>
          </div>
        </div>
      )}
    </div>
  );
}

export default function App() {
  const [language, setLanguage] = useState<string>('c');
  const [code, setCode] = useState<string>(DEFAULT_CODE['c']);
  const [stdin, setStdin] = useState<string>('');
  const [activeTab, setActiveTab] = useState<'output' | 'stdin'>('output');
  const [analyzing, setAnalyzing] = useState(false);
  const [running, setRunning] = useState(false);
  const [analyzeResult, setAnalyzeResult] = useState<AnalyzeResponse | null>(null);
  const [executeResult, setExecuteResult] = useState<ExecuteResponse | null>(null);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  const [executeError, setExecuteError] = useState<string | null>(null);
  const [openPhases, setOpenPhases] = useState<Set<number>>(new Set([1]));
  const [, setLanguages] = useState<Language[]>([]);
  const editorRef = useRef<any>(null);

  useEffect(() => {
    getLanguages().then(setLanguages).catch(() => {});
  }, []);

  const handleLanguageChange = (lang: string) => {
    setLanguage(lang);
    setCode(DEFAULT_CODE[lang] || '');
    setStdin('');
    setAnalyzeResult(null);
    setExecuteResult(null);
    setAnalyzeError(null);
    setExecuteError(null);
    setOpenPhases(new Set([1]));
  };

  const handleEditorMount = (editor: any, monaco: any) => {
    editorRef.current = editor;
    const inputArea = editor.getDomNode?.()?.querySelector?.('textarea');
    if (inputArea) {
      inputArea.setAttribute('data-ms-editor', 'false');
      inputArea.setAttribute('spellcheck', 'false');
    }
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

  const handleAnalyze = useCallback(async () => {
    setAnalyzing(true);
    setAnalyzeError(null);
    setAnalyzeResult(null);
    try {
      const result = await analyzeCode(language, code);
      setAnalyzeResult(result);
      setOpenPhases(new Set([1, 2]));
    } catch (e: any) {
      setAnalyzeError(e.message || 'Analysis failed');
    } finally {
      setAnalyzing(false);
    }
  }, [language, code]);

  const handleRun = useCallback(async () => {
    setRunning(true);
    setExecuteError(null);
    setExecuteResult(null);
    setActiveTab('output');
    try {
      const result = await executeCode(language, code, stdin);
      setExecuteResult(result);
    } catch (e: any) {
      setExecuteError(e.message || 'Execution failed');
    } finally {
      setRunning(false);
    }
  }, [language, code, stdin]);

  const togglePhase = (phaseNum: number) => {
    setOpenPhases(prev => {
      const newSet = new Set(prev);
      if (newSet.has(phaseNum)) {
        newSet.delete(phaseNum);
      } else {
        newSet.add(phaseNum);
      }
      return newSet;
    });
  };

  const monacoLang = language === 'cpp' ? 'cpp' : language === 'java' ? 'java' : 'c';

  return (
    <div className="h-screen w-screen flex flex-col bg-steam-bg text-steam-text overflow-hidden select-text">
      {/* Top Header & Toolbar */}
      <header className="h-14 bg-gradient-to-r from-steam-surface via-[#2f2216] to-steam-surface border-b border-steam-copper/40 px-4 flex items-center justify-between shrink-0 shadow-[0_2px_16px_rgba(184,115,51,0.14)]">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-steam-bg border border-steam-copper/70 flex items-center justify-center shadow-[0_0_12px_rgba(255,191,0,0.16)]">
            <svg viewBox="0 0 36 36" className="w-7 h-7" aria-hidden="true">
              <polygon
                points="18,2 32,10 32,26 18,34 4,26 4,10"
                fill="#1a1510"
                stroke="#b87333"
                strokeWidth="2"
              />
              <polygon
                points="18,5 29,11.5 29,24.5 18,31 7,24.5 7,11.5"
                fill="#2a1f14"
                stroke="#ffbf00"
                strokeWidth="0.9"
                strokeOpacity="0.65"
              />
              <path
                d="M12.5 14L8.5 18l4 4M23.5 14l4 4-4 4"
                fill="none"
                stroke="#e8d5b7"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path d="M16 23l2.2-10h1.6L17.6 23H16z" fill="#ffbf00" />
              <circle cx="18" cy="7.5" r="1.4" fill="#ffbf00" />
              <circle cx="18" cy="28.5" r="1.4" fill="#b87333" />
            </svg>
          </div>
          <div>
            <h1 className="text-base font-bold text-steam-amber tracking-wide flex items-center gap-2">
              <span>PolyCompile</span>
              <span className="text-[11px] font-normal text-steam-copper border border-steam-copper/40 px-2 py-0.5 rounded bg-steam-bg/90 font-mono">
                C · C++ · Java
              </span>
            </h1>
          </div>
        </div>

        {/* Action Controls */}
        <div className="flex items-center gap-2.5">
          <button
            onClick={() => {
              setCode(DEFAULT_CODE[language] || '');
              setStdin('');
            }}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-steam-muted hover:text-steam-text border border-steam-border hover:border-steam-copper rounded-md bg-steam-bg/90 transition-all"
          >
            <svg viewBox="0 0 20 20" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M4 10a6 6 0 1 0 1.75-4.24L4 7.5M4 3.5v4h4" />
            </svg>
            <span>Reset Code</span>
          </button>
          <button
            onClick={handleAnalyze}
            disabled={analyzing}
            className="flex items-center gap-1.5 px-4 py-1.5 bg-gradient-to-b from-steam-bronze to-steam-copper hover:from-steam-amber hover:to-steam-bronze border border-steam-amber/50 text-steam-bg font-bold text-xs rounded-md transition-all disabled:opacity-50 disabled:cursor-not-allowed shadow-[0_0_12px_rgba(205,127,50,0.28)]"
          >
            <svg viewBox="0 0 20 20" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M10 3L3 6.5 10 10l7-3.5L10 3zM3 10l7 3.5 7-3.5M3 13.5L10 17l7-3.5" />
            </svg>
            <span>{analyzing ? 'Analyzing Phases...' : 'Analyze 6 Phases'}</span>
          </button>
          <button
            onClick={handleRun}
            disabled={running}
            className="flex items-center gap-1.5 px-4 py-1.5 bg-steam-bg hover:bg-steam-panel border border-steam-amber/80 hover:border-steam-gold text-steam-amber font-bold text-xs rounded-md transition-all disabled:opacity-50 disabled:cursor-not-allowed shadow-[0_0_12px_rgba(255,191,0,0.16)]"
          >
            <svg viewBox="0 0 20 20" className="w-3.5 h-3.5" fill="currentColor" aria-hidden="true">
              <path d="M6.5 4.5v11l9-5.5-9-5.5z" />
            </svg>
            <span>{running ? 'Running...' : 'Run Program'}</span>
          </button>
        </div>
      </header>

      {/* Main Workspace with Left Language Logo Rail + Two Columns */}
      <div className="flex-1 flex overflow-hidden p-3 gap-3">
        <LanguageToolbar selected={language} onSelect={handleLanguageChange} />

        <div className="flex-1 flex flex-col lg:flex-row overflow-hidden gap-3 min-w-0">
          {/* Left Column: Source Code Editor & Program Output/Stdin */}
          <div className="lg:w-1/2 flex flex-col h-full min-h-0 gap-3 overflow-hidden">
            {/* Editor Container (Top half) */}
            <div className="flex-1 flex flex-col border border-steam-border rounded-lg overflow-hidden bg-steam-panel min-h-0 shadow-inner">
              <div className="bg-steam-surface border-b border-steam-border px-3.5 py-2 flex items-center justify-between gap-2 shrink-0">
                <span className="text-steam-copper text-xs font-semibold uppercase tracking-wider font-mono">
                  Source Code ({language === 'cpp' ? 'C++' : language.toUpperCase()})
                </span>
              </div>
              <div className="flex-1 min-h-0 relative w-full">
                <Editor
                  key={language}
                  height="100%"
                  language={monacoLang}
                  value={code}
                  onChange={v => setCode(v ?? '')}
                  theme="vs-dark"
                  onMount={handleEditorMount}
                  options={EDITOR_OPTIONS}
                />
              </div>
            </div>

            {/* Bottom half: Stdin and Output Tabs */}
            <div className="h-56 flex flex-col border border-steam-border rounded-lg overflow-hidden bg-steam-panel shrink-0">
              {/* Tab header */}
              <div className="bg-steam-surface border-b border-steam-border px-3 flex items-center justify-between shrink-0">
                <div className="flex gap-2">
                  <button
                    onClick={() => setActiveTab('output')}
                    className={`px-3 py-1.5 text-xs font-semibold border-b-2 font-mono transition-colors ${
                      activeTab === 'output'
                        ? 'border-steam-amber text-steam-amber'
                        : 'border-transparent text-steam-muted hover:text-steam-text'
                    }`}
                  >
                    Program Output
                  </button>
                  <button
                    onClick={() => setActiveTab('stdin')}
                    className={`px-3 py-1.5 text-xs font-semibold border-b-2 font-mono transition-colors ${
                      activeTab === 'stdin'
                        ? 'border-steam-amber text-steam-amber'
                        : 'border-transparent text-steam-muted hover:text-steam-text'
                    }`}
                  >
                    Input (stdin)
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  {activeTab === 'output' && executeResult && (
                    <span className={`text-[11px] font-mono px-2 py-0.5 rounded border ${
                      executeResult.success
                        ? 'text-steam-success border-steam-success/50 bg-steam-success/10'
                        : 'text-steam-error border-steam-error/50 bg-steam-error/10'
                    }`}>
                      Exit: {executeResult.exit_code} | {executeResult.execution_time_ms.toFixed(1)}ms
                    </span>
                  )}
                  {activeTab === 'output' && (executeResult || executeError) && (
                    <button
                      onClick={() => {
                        setExecuteResult(null);
                        setExecuteError(null);
                      }}
                      className="text-[11px] font-mono text-steam-muted hover:text-steam-amber border border-steam-border hover:border-steam-copper rounded px-2 py-0.5 bg-steam-bg transition-colors"
                    >
                      Clear Output
                    </button>
                  )}
                </div>
              </div>

              {/* Tab content */}
              <div className="flex-1 overflow-auto p-3 bg-steam-bg font-mono text-xs">
                {activeTab === 'stdin' ? (
                  <textarea
                    value={stdin}
                    onChange={e => setStdin(e.target.value)}
                    data-ms-editor="false"
                    spellCheck={false}
                    placeholder="Enter standard input (stdin) for your program here..."
                    className="w-full h-full bg-transparent text-steam-text font-mono text-xs resize-none outline-none"
                  />
                ) : (
                <div>
                  {executeError && <p className="text-steam-error font-mono">{executeError}</p>}
                  {!executeResult && !executeError && !running && (
                    <p className="text-steam-muted italic">Click "Run Program" to compile and run your code.</p>
                  )}
                  {running && <p className="text-steam-amber animate-pulse">Compiling and executing code...</p>}
                  {executeResult && (
                    <div className="space-y-2">
                      {executeResult.compilation_error && (
                        <div>
                          <p className="text-steam-error font-semibold mb-1">Compilation Error:</p>
                          <pre className="text-steam-error whitespace-pre-wrap">{executeResult.compilation_error}</pre>
                        </div>
                      )}
                      {executeResult.stdout && (
                        <div>
                          <p className="text-steam-copper font-semibold mb-1">Standard Output:</p>
                          <pre className="text-steam-text whitespace-pre-wrap">{executeResult.stdout}</pre>
                        </div>
                      )}
                      {executeResult.stderr && (
                        <div>
                          <p className="text-steam-error font-semibold mb-1">Standard Error:</p>
                          <pre className="text-steam-error whitespace-pre-wrap">{executeResult.stderr}</pre>
                        </div>
                      )}
                      {!executeResult.stdout && !executeResult.stderr && !executeResult.compilation_error && (
                        <p className="text-steam-muted italic">(Program completed with no output)</p>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Right Column: 6 Compiler Design Phases (Scrolls independently) */}
        <div className="lg:w-1/2 flex flex-col h-full border border-steam-border rounded-lg bg-steam-panel overflow-hidden">
          {/* Header */}
          <div className="bg-steam-surface border-b border-steam-border px-3.5 py-2.5 flex items-center justify-between shrink-0">
            <div className="flex items-center gap-2">
              <span className="text-steam-amber font-semibold text-sm">
                Compiler Design Phases
              </span>
              <span className="text-[11px] font-mono text-steam-muted border border-steam-border px-1.5 py-0.5 rounded bg-steam-bg">
                6 Phases
              </span>
            </div>
            {analyzeResult && (
              <div className="flex gap-2">
                <button
                  onClick={() => setOpenPhases(new Set([1, 2, 3, 4, 5, 6]))}
                  className="text-steam-copper hover:text-steam-amber text-xs font-mono transition-colors"
                >
                  Expand All
                </button>
                <span className="text-steam-border font-mono">|</span>
                <button
                  onClick={() => setOpenPhases(new Set())}
                  className="text-steam-copper hover:text-steam-amber text-xs font-mono transition-colors"
                >
                  Collapse All
                </button>
              </div>
            )}
          </div>

          {/* Phase Panels List (Independent Scrollable Container) */}
          <div className="flex-1 overflow-y-auto p-3 space-y-2">
            {analyzeError && (
              <div className="bg-steam-bg border border-steam-error rounded-lg p-3.5 mb-2">
                <p className="text-steam-error font-semibold text-xs">Analysis Error</p>
                <p className="text-steam-error text-xs mt-1 font-mono">{analyzeError}</p>
              </div>
            )}

            {!analyzeResult && !analyzeError && !analyzing && (
              <div className="h-full flex flex-col items-center justify-center text-center p-6 text-steam-muted">
                <p className="font-semibold text-sm text-steam-text mb-1">No Analysis Run Yet</p>
                <p className="text-xs max-w-sm">
                  Click the <strong className="text-steam-copper">"Analyze 6 Phases"</strong> button above to inspect Lexical, Syntax, Semantic, IR Generation, Optimization, and Target Code generation for your code.
                </p>
              </div>
            )}

            {analyzing && (
              <div className="h-full flex flex-col items-center justify-center text-center p-6 text-steam-amber">
                <p className="font-mono text-xs animate-pulse">Running compiler analysis pipeline across all 6 phases...</p>
              </div>
            )}

            {analyzeResult && analyzeResult.phases.map(phase => (
              <PhasePanel
                key={phase.phase_number}
                phase={phase}
                isOpen={openPhases.has(phase.phase_number)}
                onToggle={() => togglePhase(phase.phase_number)}
              />
            ))}
          </div>
        </div>
        </div>
      </div>
    </div>
  );
}
