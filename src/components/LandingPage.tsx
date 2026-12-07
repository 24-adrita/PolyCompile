import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CursorStage } from './CursorStage';
import {
  clearCardSpotlight,
  updateCardSpotlight,
  useInteractivePointer,
} from '../utils/cursorSpotlight';

interface LandingPageProps {
  onOpenCompiler: (language?: 'c' | 'cpp' | 'java') => void;
}

type LangKey = 'c' | 'cpp' | 'java';

interface HeroSpecimen {
  label: string;
  filename: string;
  focusLineIndex: number;
  lines: string[];
  tokens: Array<{ kind: string; text: string }>;
  irLines: string[];
  optLines: string[];
  targetLabel: string;
  targetLines: string[];
  stdout: string;
}

const HERO_SPECIMENS: Record<LangKey, HeroSpecimen> = {
  c: {
    label: 'C',
    filename: 'main.c',
    focusLineIndex: 4,
    lines: [
      '// Sum and fold constants',
      '#include <stdio.h>',
      'int main(void) {',
      '    int a = 10, b = 20;',
      '    int sum = a + b;',
      '    printf("Sum = %d\\n", sum);',
      '    return 0;',
      '}',
    ],
    tokens: [
      { kind: 'KW', text: 'int' },
      { kind: 'ID', text: 'sum' },
      { kind: 'OP', text: '=' },
      { kind: 'ID', text: 'a' },
      { kind: 'OP', text: '+' },
      { kind: 'ID', text: 'b' },
      { kind: 'SEP', text: ';' },
    ],
    irLines: ['func main:', '  a = 10', '  b = 20', '  t0 = a + b', '  sum = t0'],
    optLines: ['func main:', '  sum = 30   // constant folded', '  param 30', '  call printf'],
    targetLabel: 'x86-64 Assembly',
    targetLines: ['main:', '  pushq   %rbp', '  movl    $30, %esi', '  call    printf@PLT', '  ret'],
    stdout: 'Sum = 30',
  },
  cpp: {
    label: 'C++',
    filename: 'main.cpp',
    focusLineIndex: 5,
    lines: [
      '// Stream arithmetic output',
      '#include <iostream>',
      'using namespace std;',
      'int main() {',
      '    int a = 10, b = 20;',
      '    int sum = a + b;',
      '    cout << sum << endl;',
      '}',
    ],
    tokens: [
      { kind: 'KW', text: 'int' },
      { kind: 'ID', text: 'sum' },
      { kind: 'OP', text: '=' },
      { kind: 'ID', text: 'a' },
      { kind: 'OP', text: '+' },
      { kind: 'ID', text: 'b' },
      { kind: 'ID', text: 'cout' },
    ],
    irLines: ['func main:', '  a = 10', '  b = 20', '  t0 = a + b', '  sum = t0'],
    optLines: ['func main:', '  sum = 30   // constant folded', '  param 30', '  call cout<<'],
    targetLabel: 'x86-64 Assembly',
    targetLines: ['main:', '  pushq   %rbp', '  movl    $30, %esi', '  call    _ZNSolsEi@PLT', '  ret'],
    stdout: '30',
  },
  java: {
    label: 'JAVA',
    filename: 'Main.java',
    focusLineIndex: 4,
    lines: [
      '// JVM bytecode compilation',
      'public class Main {',
      '    public static void main(String[] a) {',
      '        int x = 10, y = 20;',
      '        int sum = x + y;',
      '        System.out.println(sum);',
      '    }',
      '}',
    ],
    tokens: [
      { kind: 'KW', text: 'class' },
      { kind: 'ID', text: 'Main' },
      { kind: 'KW', text: 'int' },
      { kind: 'ID', text: 'sum' },
      { kind: 'OP', text: '=' },
      { kind: 'ID', text: 'x' },
      { kind: 'OP', text: '+' },
    ],
    irLines: ['class Main:', '  x = 10', '  y = 20', '  t0 = x + y', '  sum = t0'],
    optLines: ['class Main:', '  sum = 30   // constant folded', '  param 30', '  call println'],
    targetLabel: 'JVM Bytecode',
    targetLines: ['0: bipush 10', '2: istore_1', '3: bipush 20', '6: iload_1', '8: iadd'],
    stdout: '30',
  },
};

const SIX_PHASES = [
  {
    num: '01',
    name: 'Lexical',
    tag: 'Token Stream',
    preview: [
      'KEYWORD     int      L3:5',
      'IDENTIFIER  sum      L4:9',
      'OPERATOR    =        L4:13',
      'IDENTIFIER  a        L4:15',
      'OPERATOR    +        L4:17',
    ],
  },
  {
    num: '02',
    name: 'Syntax',
    tag: 'AST Validation',
    preview: [
      'Program',
      ' └─ FunctionDecl (main)',
      '     ├─ VarDecl (a = 10, b = 20)',
      '     ├─ VarDecl (sum = a + b)',
      '     └─ ReturnStmt (0)',
    ],
  },
  {
    num: '03',
    name: 'Semantic',
    tag: 'Symbol Table',
    preview: [
      'main   int    global         L2    -',
      'a      int    function:main  L3    L4',
      'b      int    function:main  L3    L4',
      'sum    int    function:main  L4    L5',
    ],
  },
  {
    num: '04',
    name: 'Intermediate Code',
    tag: 'Three-Address IR',
    preview: [
      'func main:',
      '  a = 10',
      '  b = 20',
      '  t0 = a + b',
      '  sum = t0',
    ],
  },
  {
    num: '05',
    name: 'Optimization',
    tag: 'Constant Folding & DCE',
    preview: [
      '- t0 = a + b',
      '- sum = t0',
      '+ sum = 30',
      'Delta: 7 → 5 instructions',
    ],
  },
  {
    num: '06',
    name: 'Target Code',
    tag: 'x86-64 / JVM Bytecode',
    preview: [
      'main:',
      '  pushq   %rbp',
      '  movl    $30, %esi',
      '  call    printf@PLT',
      '  ret',
    ],
  },
] as const;

const SHOWCASE_PHASES = [
  { num: 1, name: 'Lexical Analysis' },
  { num: 2, name: 'Syntax Analysis' },
  { num: 3, name: 'Semantic Analysis' },
  { num: 4, name: 'Intermediate Code Generation' },
  { num: 5, name: 'Code Optimization' },
  { num: 6, name: 'Target Code Generation' },
] as const;

const KEYWORDS = new Set(['return', 'using', 'namespace', 'public', 'static', 'class']);
const TYPES = new Set(['int', 'void', 'String', 'bool']);
const LANG_SEQUENCE: LangKey[] = ['c', 'cpp', 'java'];

function renderSyntaxLine(line: string): React.ReactNode {
  const trimmed = line.trim();
  if (trimmed.startsWith('//') || trimmed === '/') {
    return <span className="text-[#726a5f] italic">{line}</span>;
  }
  if (trimmed.startsWith('#')) {
    const spaceIdx = line.indexOf(' ');
    if (spaceIdx > 0) {
      return (
        <>
          <span className="text-[#b87333]">{line.slice(0, spaceIdx)}</span>
          <span className="text-[#8ec07c]">{line.slice(spaceIdx)}</span>
        </>
      );
    }
    return <span className="text-[#b87333]">{line}</span>;
  }

  const parts = line.split(
    /("[^"]*(?:"|$)|\/\/.*$|\b[A-Za-z_][A-Za-z0-9_]*(?=\s*\()|\b[A-Za-z_][A-Za-z0-9_]*\b|\b\d+\b|<<|[=+\-*/]|[(){}[\],.;])/g
  );
  return parts.map((part, idx) => {
    if (!part) return null;
    if (part.startsWith('//')) {
      return (
        <span key={idx} className="text-[#726a5f] italic">
          {part}
        </span>
      );
    }
    if (part.startsWith('"')) {
      return (
        <span key={idx} className="text-[#8ec07c]">
          {part}
        </span>
      );
    }
    if (KEYWORDS.has(part)) {
      return (
        <span key={idx} className="text-[#d49a6a] font-medium">
          {part}
        </span>
      );
    }
    if (TYPES.has(part)) {
      return (
        <span key={idx} className="text-[#cd7f32]">
          {part}
        </span>
      );
    }
    if (/^\d+$/.test(part)) {
      return (
        <span key={idx} className="text-[#e09153]">
          {part}
        </span>
      );
    }
    if (part === '<<' || /^[=+\-*/]$/.test(part)) {
      return (
        <span key={idx} className="text-[#b99672]">
          {part}
        </span>
      );
    }
    if (/^[(){}[\],.;]$/.test(part)) {
      return (
        <span key={idx} className="text-[#877e71]">
          {part}
        </span>
      );
    }
    const nextToken = parts[idx + 1] ?? '';
    const nextCharIsParen = typeof nextToken === 'string' && nextToken.trimStart().startsWith('(');
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(part) && nextCharIsParen) {
      return (
        <span key={idx} className="text-[#e2c6a4]">
          {part}
        </span>
      );
    }
    return (
      <span key={idx} className="text-[#cfc2ae]">
        {part}
      </span>
    );
  });
}

function sliceTypedCode(lines: string[], charBudget: number) {
  let remaining = charBudget;
  const visibleLines: string[] = [];
  let cursorLine = 0;
  let cursorCol = 1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (remaining >= line.length) {
      visibleLines.push(line);
      remaining -= line.length;
      cursorLine = i;
      cursorCol = line.length + 1;
      if (i < lines.length - 1) {
        if (remaining === 0) break;
        remaining -= 1; // newline step
      }
    } else {
      const slice = line.slice(0, remaining);
      visibleLines.push(slice);
      cursorLine = i;
      cursorCol = slice.length + 1;
      remaining = 0;
      break;
    }
  }

  if (visibleLines.length === 0) {
    visibleLines.push('');
  }

  const totalChars = lines.reduce((acc, l, idx) => acc + l.length + (idx < lines.length - 1 ? 1 : 0), 0);
  return {
    visibleLines,
    cursorLine,
    cursorCol,
    isComplete: charBudget >= totalChars,
  };
}

function PhaseIcon({ num, active }: { num: string; active: boolean }) {
  const stroke = active ? '#D49A6A' : '#857d72';
  switch (num) {
    case '01':
      return (
        <svg viewBox="0 0 20 20" className="w-3.5 h-3.5" fill="none" stroke={stroke} strokeWidth="1.5" aria-hidden="true">
          <path strokeLinecap="round" d="M6 5L3 10l3 5M14 5l3 5-3 5M11 4l-2 12" />
        </svg>
      );
    case '02':
      return (
        <svg viewBox="0 0 20 20" className="w-3.5 h-3.5" fill="none" stroke={stroke} strokeWidth="1.5" aria-hidden="true">
          <circle cx="10" cy="4" r="2" />
          <circle cx="5" cy="15" r="2" />
          <circle cx="15" cy="15" r="2" />
          <path strokeLinecap="round" d="M9 5.8L6 13M11 5.8l3 7.2" />
        </svg>
      );
    case '03':
      return (
        <svg viewBox="0 0 20 20" className="w-3.5 h-3.5" fill="none" stroke={stroke} strokeWidth="1.5" aria-hidden="true">
          <rect x="3" y="4" width="14" height="12" rx="1.5" />
          <path strokeLinecap="round" d="M3 8.5h14M8.5 8.5V16" />
        </svg>
      );
    case '04':
      return (
        <svg viewBox="0 0 20 20" className="w-3.5 h-3.5" fill="none" stroke={stroke} strokeWidth="1.5" aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h8M9 3.5L12 6 9 8.5M16 14H8M11 11.5L8 14l3 2.5" />
        </svg>
      );
    case '05':
      return (
        <svg viewBox="0 0 20 20" className="w-3.5 h-3.5" fill="none" stroke={stroke} strokeWidth="1.5" aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M4 14l4-4 3 3 5-7M13 6h3v3" />
        </svg>
      );
    default:
      return (
        <svg viewBox="0 0 20 20" className="w-3.5 h-3.5" fill="none" stroke={stroke} strokeWidth="1.5" aria-hidden="true">
          <rect x="5" y="5" width="10" height="10" rx="1.5" />
          <path strokeLinecap="round" d="M8 2v3M12 2v3M8 15v3M12 15v3M2 8h3M2 12h3M15 8h3M15 12h3" />
        </svg>
      );
  }
}

function useSectionReveal(reducedMotion: boolean) {
  const ref = useRef<HTMLElement | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (reducedMotion || typeof IntersectionObserver === 'undefined') {
      return;
    }
    const el = ref.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { threshold: 0.08 }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [reducedMotion]);

  return { ref, isShown: reducedMotion || visible };
}

export const LandingPage: React.FC<LandingPageProps> = ({ onOpenCompiler }) => {
  const [heroLang, setHeroLang] = useState<LangKey>('c');
  const [heroStage, setHeroStage] = useState<number>(0);
  const [typedChars, setTypedChars] = useState<number>(18);

  const [pipelineStage, setPipelineStage] = useState<number>(0);
  const [pipelinePaused, setPipelinePaused] = useState<boolean>(false);

  const [showcaseLang, setShowcaseLang] = useState<LangKey>('c');
  const [showcaseExpanded, setShowcaseExpanded] = useState<number>(4);
  const [showcaseRunPulse, setShowcaseRunPulse] = useState<boolean>(false);

  const [featureTick, setFeatureTick] = useState<number>(0);
  const [hoveredFeature, setHoveredFeature] = useState<number | null>(null);

  const [reducedMotion, setReducedMotion] = useState<boolean>(false);
  const pointerActive = useInteractivePointer(reducedMotion);
  const heroStageRef = useRef<HTMLDivElement | null>(null);

  const handleSpotMove = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      updateCardSpotlight(e, pointerActive);
    },
    [pointerActive]
  );

  const handleSpotLeave = useCallback((e: React.PointerEvent<HTMLElement>) => {
    clearCardSpotlight(e);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setReducedMotion(mq.matches);
    sync();
    mq.addEventListener?.('change', sync);
    return () => mq.removeEventListener?.('change', sync);
  }, []);

  // Realistic character-by-character typing with natural line-break pause + hold + multi-language rotation
  useEffect(() => {
    if (reducedMotion) return;
    const lines = HERO_SPECIMENS[heroLang].lines;
    const totalChars = lines.reduce(
      (acc, l, idx) => acc + l.length + (idx < lines.length - 1 ? 1 : 0),
      0
    );

    let timer = 0;
    let cancelled = false;
    let count = 12;

    const scheduleNext = () => {
      if (cancelled) return;
      if (count >= totalChars) {
        // Hold completed code briefly, then smoothly rotate to the next language
        timer = window.setTimeout(() => {
          if (cancelled) return;
          const nextLang =
            LANG_SEQUENCE[(LANG_SEQUENCE.indexOf(heroLang) + 1) % LANG_SEQUENCE.length];
          setHeroLang(nextLang);
          setHeroStage(0);
          setTypedChars(1);
        }, 2300);
        return;
      }

      // Compute whether the cursor is sitting right at a line break for a natural pause
      const { cursorCol, visibleLines } = sliceTypedCode(lines, count);
      const currentLine = visibleLines[visibleLines.length - 1] ?? '';
      const atLineEnd = cursorCol > currentLine.length && visibleLines.length < lines.length;
      const delay = atLineEnd ? 135 : 22;

      timer = window.setTimeout(() => {
        if (cancelled) return;
        count += 1;
        setTypedChars(count);
        scheduleNext();
      }, delay);
    };

    scheduleNext();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [heroLang, reducedMotion]);

  useEffect(() => {
    if (reducedMotion) return;
    const stageTimer = window.setInterval(() => {
      setHeroStage((prev) => (prev + 1) % 6);
    }, 1750);

    return () => {
      window.clearInterval(stageTimer);
    };
  }, [heroLang, reducedMotion]);

  useEffect(() => {
    if (reducedMotion || pipelinePaused) return;
    const id = window.setInterval(() => {
      setPipelineStage((prev) => (prev + 1) % 6);
    }, 2000);
    return () => window.clearInterval(id);
  }, [reducedMotion, pipelinePaused]);

  useEffect(() => {
    if (reducedMotion || typeof window === 'undefined') return;
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        const offset = Math.min(18, window.scrollY * 0.035);
        heroStageRef.current?.style.setProperty('--hero-parallax', `${offset.toFixed(1)}px`);
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [reducedMotion]);

  const pipelineReveal = useSectionReveal(reducedMotion);
  const workspaceReveal = useSectionReveal(reducedMotion);
  const featuresReveal = useSectionReveal(reducedMotion);
  const closingReveal = useSectionReveal(reducedMotion);

  useEffect(() => {
    if (reducedMotion || !featuresReveal.isShown || hoveredFeature !== null) return;
    const id = window.setInterval(() => {
      setFeatureTick((prev) => (prev + 1) % 6);
    }, 1350);
    return () => window.clearInterval(id);
  }, [reducedMotion, featuresReveal.isShown, hoveredFeature]);

  const specimen = HERO_SPECIMENS[heroLang];
  const showcaseSpecimen = HERO_SPECIMENS[showcaseLang];
  const typedState = reducedMotion
    ? {
        visibleLines: specimen.lines,
        cursorLine: specimen.focusLineIndex,
        cursorCol: (specimen.lines[specimen.focusLineIndex]?.length ?? 0) + 1,
        isComplete: true,
      }
    : sliceTypedCode(specimen.lines, typedChars);

  const handleShowcaseAction = (openPhaseNum: number) => {
    setShowcaseRunPulse(true);
    setShowcaseExpanded(openPhaseNum);
    window.setTimeout(() => setShowcaseRunPulse(false), 600);
  };

  const renderHeroOutputWindow = () => {
    if (heroStage === 0) {
      return (
        <div key="h0" className="space-y-2 font-mono text-[11px] animate-poly-stage">
          <div className="flex items-center justify-between text-[#9e978b]">
            <span>01 · Lexical</span>
            <span className="text-[#d49a6a]/80">{specimen.tokens.length} tokens</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {specimen.tokens.map((tok, i) => (
              <span
                key={`${tok.text}-${i}`}
                className="px-2 py-0.5 rounded bg-[#1f1812] border border-[#3a2a1c] text-[#cfc2ae]"
              >
                <span className="text-[#d49a6a] mr-1 text-[10px]">{tok.kind}</span>
                {tok.text}
              </span>
            ))}
          </div>
        </div>
      );
    }
    if (heroStage === 1) {
      return (
        <div key="h1" className="space-y-1 font-mono text-[11px] text-[#cfc2ae] animate-poly-stage">
          <div className="text-[#9e978b] mb-1">02 · Syntax AST</div>
          <div>Program</div>
          <div className="pl-3 text-[#d49a6a]">├─ FunctionDecl · main</div>
          <div className="pl-6">├─ VarDecl · sum = a + b</div>
          <div className="pl-6 text-[#9e978b]">└─ OutputStmt</div>
        </div>
      );
    }
    if (heroStage === 2) {
      return (
        <div key="h2" className="space-y-1.5 font-mono text-[11px] animate-poly-stage">
          <div className="text-[#9e978b]">03 · Semantic Scope</div>
          <div className="grid grid-cols-4 gap-2 text-[#9e978b]/80 border-b border-[#2e2217] pb-1">
            <span>Symbol</span>
            <span>Type</span>
            <span>Scope</span>
            <span>Check</span>
          </div>
          <div className="grid grid-cols-4 gap-2 text-[#cfc2ae]">
            <span className="text-[#d49a6a]">sum</span>
            <span>int</span>
            <span>main</span>
            <span className="text-[#27ae60]">Valid</span>
          </div>
        </div>
      );
    }
    if (heroStage === 3) {
      return (
        <div key="h3" className="space-y-0.5 font-mono text-[11px] animate-poly-stage">
          <div className="text-[#9e978b] mb-1">04 · Intermediate Code</div>
          {specimen.irLines.map((line, i) => (
            <div key={i} className="text-[#cfc2ae]">
              {line}
            </div>
          ))}
        </div>
      );
    }
    if (heroStage === 4) {
      return (
        <div key="h4" className="space-y-0.5 font-mono text-[11px] animate-poly-stage">
          <div className="flex items-center justify-between text-[#9e978b] mb-1">
            <span>05 · Optimization</span>
            <span className="text-[#d49a6a]">Folded</span>
          </div>
          {specimen.optLines.map((line, i) => (
            <div key={i} className={line.includes('30') ? 'text-[#d49a6a]' : 'text-[#cfc2ae]'}>
              {line}
            </div>
          ))}
        </div>
      );
    }
    return (
      <div key="h5" className="space-y-0.5 font-mono text-[11px] animate-poly-stage">
        <div className="flex items-center justify-between text-[#9e978b] mb-1">
          <span>06 · {specimen.targetLabel}</span>
          <span className="text-[#27ae60]">{specimen.stdout}</span>
        </div>
        {specimen.targetLines.map((line, i) => (
          <div key={i} className={line.endsWith(':') ? 'text-[#d49a6a]' : 'text-[#cfc2ae]'}>
            {line}
          </div>
        ))}
      </div>
    );
  };

  return (
    <div className="min-h-screen bg-[#1a1510] text-[#cfc2ae] flex flex-col relative overflow-x-hidden selection:bg-[#d49a6a]/25 selection:text-[#cfc2ae]">

      {/* Warm Overhead Ambient Illumination */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-24 left-1/2 -translate-x-1/2 w-[1080px] h-[540px] z-0 bg-[radial-gradient(ellipse_at_center,rgba(212,154,106,0.09)_0%,rgba(26,21,16,0)_68%)]"
      />

      {/* Interactive Cursor Glow, Illuminated Background Grid & Tapered Light Trail */}
      <CursorStage enabled={pointerActive} />

      {/* Refined Header */}
      <header className="sticky top-0 z-30 border-b border-[#2e2217] bg-[#1a1510]/90 backdrop-blur-sm">
        <div className="max-w-6xl mx-auto px-5 sm:px-8 h-14 flex items-center justify-between gap-4">
          <a href="#top" className="flex items-center gap-2.5 group focus-visible:outline-none">
            <div className="w-7 h-7 rounded-md bg-[#1f1812] border border-[#b87333]/45 flex items-center justify-center transition-all duration-200 group-hover:border-[#d49a6a]/80 group-hover:scale-[1.04] group-hover:shadow-[0_0_16px_-4px_rgba(212,154,106,0.5)]">
              <svg viewBox="0 0 36 36" className="w-4.5 h-4.5" aria-hidden="true">
                <polygon
                  points="18,2 32,10 32,26 18,34 4,26 4,10"
                  fill="#1a1510"
                  stroke="#b87333"
                  strokeWidth="2"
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
            <span className="font-sans font-semibold text-[15px] tracking-tight text-[#cfc2ae] group-hover:text-[#d49a6a] transition-colors duration-200">
              PolyCompile
            </span>
          </a>

          <nav className="flex items-center gap-7 text-xs sm:text-[13px]">
            <a
              href="#pipeline"
              className="hidden sm:inline poly-nav-link text-[#9e978b] hover:text-[#cfc2ae] transition-colors duration-150"
            >
              Pipeline
            </a>
            <a
              href="#workspace"
              className="hidden sm:inline poly-nav-link text-[#9e978b] hover:text-[#cfc2ae] transition-colors duration-150"
            >
              Workspace
            </a>
            <button
              type="button"
              onClick={() => onOpenCompiler(heroLang)}
              className="poly-cta-primary px-4 py-1.5 rounded-md bg-[#d49a6a] hover:bg-[#dfa87b] text-[#14100c] font-semibold text-xs sm:text-[13px] tracking-tight focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d49a6a]"
            >
              Start Coding
            </button>
          </nav>
        </div>
      </header>

      <main id="top" className="flex-1 relative z-10">
        {/* 1. HERO SECTION */}
        <section className="max-w-6xl mx-auto px-5 sm:px-8 pt-10 pb-16 lg:min-h-[calc(100vh-3.5rem)] lg:py-14 flex items-center">
          <div className="w-full grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-14 items-center">
            {/* Editorial Copy */}
            <div className="lg:col-span-5 space-y-7 animate-poly-fade-up">
              <div className="space-y-4">
                <div className="text-[10px] font-mono tracking-[0.26em] text-[#d49a6a] uppercase">
                  MULTI-LANGUAGE COMPILER
                </div>

                <h1 className="font-sans font-semibold text-4xl sm:text-5xl lg:text-[52px] leading-[1.06] tracking-[-0.03em] text-[#cfc2ae]">
                  Code Beyond{' '}
                  <span className="text-[#d49a6a] block sm:inline">the Surface.</span>
                </h1>

                <p className="text-sm sm:text-[15px] text-[#9e978b] font-normal tracking-wide">
                  Write. Compile. Execute. Understand.
                </p>
              </div>

              {/* Language Identifiers */}
              <div className="flex items-center gap-2 font-mono text-xs tracking-[0.18em]">
                {(['c', 'cpp', 'java'] as const).map((langKey, idx) => {
                  const active = heroLang === langKey;
                  return (
                    <React.Fragment key={langKey}>
                      {idx > 0 && <span className="text-[#3d2e20]">/</span>}
                      <button
                        type="button"
                        onClick={() => {
                          setHeroLang(langKey);
                          setHeroStage(0);
                          setTypedChars(1);
                        }}
                        className={`px-2 py-0.5 rounded border transition-all duration-200 hover:-translate-y-[1px] ${
                          active
                            ? 'text-[#d49a6a] font-semibold border-[#d49a6a]/35 bg-[#231b13]/80 shadow-[0_6px_16px_-8px_rgba(212,154,106,0.45)]'
                            : 'text-[#9e978b]/80 border-transparent hover:text-[#cfc2ae] hover:border-[#4a3520]/60 hover:bg-[#201811]/60'
                        }`}
                      >
                        {HERO_SPECIMENS[langKey].label}
                      </button>
                    </React.Fragment>
                  );
                })}
              </div>

              {/* Understated CTAs */}
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => onOpenCompiler(heroLang)}
                  className="poly-cta-primary px-5 py-2.5 rounded-md bg-[#d49a6a] hover:bg-[#dfa87b] text-[#14100c] font-semibold text-[13px] tracking-tight shadow-[inset_0_1px_0_rgba(255,255,255,0.24)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d49a6a]"
                >
                  Start Coding
                </button>
                <a
                  href="#pipeline"
                  className="poly-cta-secondary px-5 py-2.5 rounded-md border border-[#3a2b1d] hover:border-[#b87333]/85 bg-[#1f1812] hover:bg-[#261d15] text-[#cfc2ae] hover:text-[#d49a6a] text-[13px] font-medium"
                >
                  Explore
                </a>
              </div>
            </div>

            {/* Hero Main Visual Stage */}
            <div
              ref={heroStageRef}
              className="lg:col-span-7 translate-y-[var(--hero-parallax,0px)] transition-transform duration-200 ease-out"
            >
              <div
                onPointerMove={handleSpotMove}
                onPointerLeave={handleSpotLeave}
                className="poly-spotlight-frame rounded-xl border border-[#38291b] border-t-[#d49a6a]/25 bg-[#1b150f] shadow-[0_28px_80px_rgba(0,0,0,0.62)] overflow-hidden transition-shadow duration-300 hover:shadow-[0_32px_90px_rgba(0,0,0,0.72),0_0_32px_-12px_rgba(212,154,106,0.18)]"
              >
                {/* Editor Top Chrome */}
                <div className="bg-[#231b13] border-b border-[#322519] px-4 py-2.5 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#d49a6a] shrink-0" />
                    <span
                      key={specimen.filename}
                      className="font-mono text-xs text-[#cfc2ae] animate-poly-stage truncate"
                    >
                      {specimen.filename}
                    </span>
                    <span
                      key={specimen.label}
                      className="px-1.5 py-0.5 rounded bg-[#18120d] border border-[#38291b] font-mono text-[10px] text-[#d49a6a] tracking-wider animate-poly-stage shrink-0"
                    >
                      {specimen.label}
                    </span>
                  </div>
                  <div className="flex items-center gap-3 font-mono text-[11px] text-[#9e978b] tabular-nums shrink-0">
                    <span className="hidden sm:inline text-[#9e978b]/75">
                      Ln {typedState.cursorLine + 1}, Col {typedState.cursorCol}
                    </span>
                    <span>0{heroStage + 1} / 06</span>
                  </div>
                </div>

                {/* Live Character-Typed Syntax-Highlighted Code Editor */}
                <div className="relative bg-[#130f0b] py-3.5 border-b border-[#2e2217] font-mono text-[12px] sm:text-[12.5px] leading-[1.65] min-h-[196px]">
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top_left,rgba(212,154,106,0.045)_0%,rgba(19,15,11,0)_60%)]"
                  />
                  <div key={heroLang} className="relative z-10 animate-poly-stage">
                    {typedState.visibleLines.map((line, i) => {
                      const isActiveCursorLine = !typedState.isComplete
                        ? i === typedState.cursorLine
                        : i === specimen.focusLineIndex;
                      const showCursorOnLine = !reducedMotion && (
                        !typedState.isComplete
                          ? i === typedState.cursorLine
                          : i === typedState.visibleLines.length - 1
                      );

                      return (
                        <div
                          key={i}
                          className={`flex gap-4 pr-4 transition-colors duration-150 ${
                            isActiveCursorLine
                              ? 'bg-[#201811]/90 border-l-2 border-[#d49a6a]/75 pl-[14px]'
                              : 'border-l-2 border-transparent pl-[14px]'
                          }`}
                        >
                          <span
                            className={`select-none w-4 text-right tabular-nums transition-colors duration-150 ${
                              isActiveCursorLine ? 'text-[#d49a6a]/85' : 'text-[#9e978b]/35'
                            }`}
                          >
                            {i + 1}
                          </span>
                          <span className="whitespace-pre">
                            {renderSyntaxLine(line)}
                            {showCursorOnLine && (
                              <span
                                aria-hidden="true"
                                className="inline-block w-[2px] h-[15px] bg-[#d49a6a] shadow-[0_0_8px_rgba(212,154,106,0.6)] ml-[1px] align-middle animate-poly-caret"
                              />
                            )}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Token Conduit + Six Connected Stages */}
                <div className="bg-[#18120d] px-4 py-3.5 border-b border-[#2e2217] space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] font-mono uppercase tracking-[0.18em] text-[#9e978b]/80">
                      Tokens
                    </span>
                    <div className="flex items-center gap-1.5 overflow-hidden">
                      {specimen.tokens.slice(0, 6).map((tok, idx) => (
                        <span
                          key={`${tok.text}-${idx}`}
                          className={`px-2 py-0.5 rounded text-[10px] font-mono border transition-all duration-500 ${
                            heroStage === 0
                              ? 'border-[#d49a6a]/50 bg-[#231a12] text-[#d49a6a] animate-poly-token'
                              : 'border-[#322519] bg-[#14100c] text-[#9e978b]'
                          }`}
                        >
                          {tok.text}
                        </span>
                      ))}
                    </div>
                  </div>

                  {/* Synchronized Progress Conduit */}
                  <svg viewBox="0 0 600 10" className="w-full h-2.5" aria-hidden="true">
                    <line x1="12" y1="5" x2="588" y2="5" stroke="#2c2117" strokeWidth="1" />
                    <line
                      x1="12"
                      y1="5"
                      x2={12 + Math.round(((heroStage + 1) / 6) * 576)}
                      y2="5"
                      stroke="#d49a6a"
                      strokeWidth="1.5"
                      strokeOpacity="0.85"
                      className="transition-all duration-300 ease-out"
                    />
                    <line
                      x1="12"
                      y1="5"
                      x2="588"
                      y2="5"
                      stroke="#d49a6a"
                      strokeWidth="1"
                      strokeOpacity="0.4"
                      className="animate-poly-line-flow"
                    />
                  </svg>

                  {/* 6 Connected Stage Nodes */}
                  <div className="grid grid-cols-6 gap-1.5">
                    {SIX_PHASES.map((phase, idx) => {
                      const isActive = idx === heroStage;
                      const isPassed = idx < heroStage;
                      return (
                        <button
                          key={phase.num}
                          type="button"
                          onClick={() => setHeroStage(idx)}
                          className={`px-1.5 py-2 rounded-md border text-center transition-all duration-200 hover:-translate-y-[1px] ${
                            isActive
                              ? 'border-[#d49a6a]/85 bg-[#241b13] shadow-[inset_0_1px_0_rgba(212,154,106,0.2),0_6px_16px_-10px_rgba(212,154,106,0.45)]'
                              : isPassed
                                ? 'border-[#6d4b2d]/60 bg-[#1c150f] hover:border-[#b87333]/75'
                                : 'border-[#2c2117] bg-[#15100c] opacity-70 hover:opacity-100 hover:border-[#6e4c2e]/75'
                          }`}
                        >
                          <div
                            className={`font-mono text-[10px] tabular-nums ${
                              isActive ? 'text-[#d49a6a] font-semibold' : 'text-[#9e978b]'
                            }`}
                          >
                            {phase.num}
                          </div>
                          <div
                            className={`text-[10px] truncate mt-0.5 ${
                              isActive ? 'text-[#cfc2ae]' : 'text-[#9e978b]/85'
                            }`}
                          >
                            {phase.name.split(' ')[0]}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Live Stage Transformation Output */}
                <div className="bg-[#130f0b] px-4 py-3.5 min-h-[132px]">
                  {renderHeroOutputWindow()}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 2. SIX-PHASE ANIMATED VISUALIZATION */}
        <section
          id="pipeline"
          ref={pipelineReveal.ref}
          className={`border-t border-[#2d2116] py-14 sm:py-20 transition-all duration-300 ease-out ${
            pipelineReveal.isShown ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-2'
          }`}
        >
          <div className="max-w-6xl mx-auto px-5 sm:px-8 space-y-9">
            <div className="space-y-1.5">
              <div className="text-[10px] font-mono tracking-[0.26em] text-[#d49a6a] uppercase">
                Six-Phase Pipeline
              </div>
              <h2 className="font-sans font-semibold text-2xl sm:text-3xl tracking-[-0.02em] text-[#cfc2ae]">
                Every stage in sequence.
              </h2>
            </div>

            {/* Arched Connected Pipeline */}
            <div
              className="relative"
              onMouseEnter={() => setPipelinePaused(true)}
              onMouseLeave={() => setPipelinePaused(false)}
            >
              <svg
                viewBox="0 0 1000 56"
                preserveAspectRatio="none"
                className="hidden md:block w-full h-12 -mb-8 pointer-events-none"
                aria-hidden="true"
              >
                <path
                  d="M 60 38 Q 500 2 940 38"
                  fill="none"
                  stroke="#322519"
                  strokeWidth="1"
                />
                <path
                  d="M 60 38 Q 500 2 940 38"
                  fill="none"
                  stroke="#d49a6a"
                  strokeWidth="1.5"
                  strokeOpacity="0.8"
                  pathLength={100}
                  strokeDasharray="100"
                  strokeDashoffset={100 - Math.round(((pipelineStage + 1) / 6) * 100)}
                  className="transition-all duration-300 ease-out"
                />
              </svg>

              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2.5 relative z-10">
                {SIX_PHASES.map((phase, idx) => {
                  const active = idx === pipelineStage;
                  return (
                    <button
                      key={phase.num}
                      type="button"
                      onClick={() => setPipelineStage(idx)}
                      onPointerMove={handleSpotMove}
                      onPointerLeave={handleSpotLeave}
                      className={`poly-spotlight-card group text-left rounded-lg border p-3.5 transition-all duration-200 ease-out hover:-translate-y-0.5 hover:shadow-[0_12px_26px_-12px_rgba(212,154,106,0.28)] ${
                        active
                          ? 'bg-[#231b13] border-[#d49a6a]/80 shadow-[inset_0_1px_0_rgba(212,154,106,0.2),0_10px_24px_-12px_rgba(212,154,106,0.3)] -translate-y-0.5'
                          : 'bg-[#1a140f] border-[#2f2318] hover:border-[#6e4c2e]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-3">
                        <span
                          className={`font-mono text-[11px] tabular-nums transition-colors duration-200 ${
                            active ? 'text-[#d49a6a] font-semibold' : 'text-[#9e978b]/75 group-hover:text-[#d49a6a]/90'
                          }`}
                        >
                          {phase.num}
                        </span>
                        <span className="transition-transform duration-200 group-hover:scale-110">
                          <PhaseIcon num={phase.num} active={active} />
                        </span>
                      </div>
                      <div
                        className={`text-xs font-medium leading-snug transition-colors duration-150 ${
                          active ? 'text-[#cfc2ae]' : 'text-[#9e978b] group-hover:text-[#cfc2ae]'
                        }`}
                      >
                        {phase.name}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Active Phase Technical Preview */}
            <div
              onPointerMove={handleSpotMove}
              onPointerLeave={handleSpotLeave}
              className="poly-spotlight-frame rounded-lg border border-[#322519] bg-[#16110d] overflow-hidden transition-colors duration-200 hover:border-[#4a3520]"
            >
              <div className="bg-[#1e1711] border-b border-[#2d2116] px-4 py-2 flex items-center justify-between text-[11px] font-mono">
                <span className="text-[#d49a6a]">
                  {SIX_PHASES[pipelineStage].num} · {SIX_PHASES[pipelineStage].name}
                </span>
                <span className="text-[#9e978b]">{SIX_PHASES[pipelineStage].tag}</span>
              </div>
              <pre
                key={pipelineStage}
                className="p-4 sm:p-5 font-mono text-xs sm:text-[13px] leading-6 text-[#cfc2ae] overflow-x-auto animate-poly-stage"
              >
                {SIX_PHASES[pipelineStage].preview.join('\n')}
              </pre>
            </div>
          </div>
        </section>

        {/* 3. MINIMAL PRODUCT SHOWCASE */}
        <section
          id="workspace"
          ref={workspaceReveal.ref}
          className={`border-t border-[#2d2116] py-14 sm:py-20 transition-all duration-300 ease-out ${
            workspaceReveal.isShown ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-2'
          }`}
        >
          <div className="max-w-6xl mx-auto px-5 sm:px-8 space-y-8">
            <div className="flex items-baseline justify-between gap-4">
              <div className="text-[10px] font-mono tracking-[0.26em] text-[#d49a6a] uppercase">
                The Workspace
              </div>
              <button
                type="button"
                onClick={() => onOpenCompiler(showcaseLang)}
                className="poly-nav-link group text-xs font-mono text-[#9e978b] hover:text-[#d49a6a] transition-all duration-200 inline-flex items-center gap-1"
              >
                <span>Open Live Editor</span>
                <span className="inline-block transition-transform duration-200 group-hover:translate-x-0.5">→</span>
              </button>
            </div>

            {/* Realistic Product Preview Frame */}
            <div
              onPointerMove={handleSpotMove}
              onPointerLeave={handleSpotLeave}
              className="poly-spotlight-frame rounded-xl border border-[#38291b] border-t-[#d49a6a]/20 bg-[#1b150f] shadow-[0_32px_90px_rgba(0,0,0,0.6)] overflow-hidden transition-shadow duration-300 hover:shadow-[0_36px_96px_rgba(0,0,0,0.72),0_0_32px_-12px_rgba(212,154,106,0.16)]"
            >
              {/* IDE Top Header */}
              <div className="bg-[#231b13] border-b border-[#322519] px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3.5">
                  <span className="font-sans font-semibold text-[13px] text-[#d49a6a]">
                    PolyCompile
                  </span>
                  <div className="flex items-center border border-[#35271b] rounded bg-[#15100c] p-0.5">
                    {(['c', 'cpp', 'java'] as const).map((langKey) => (
                      <button
                        key={langKey}
                        type="button"
                        onClick={() => setShowcaseLang(langKey)}
                        className={`px-2.5 py-0.5 rounded text-[11px] font-mono transition-all duration-150 ${
                          showcaseLang === langKey
                            ? 'bg-[#261d14] text-[#d49a6a] font-semibold shadow-[inset_0_1px_0_rgba(212,154,106,0.2)]'
                            : 'text-[#9e978b] hover:text-[#cfc2ae] hover:bg-[#1e1711]'
                        }`}
                      >
                        {HERO_SPECIMENS[langKey].label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleShowcaseAction(6)}
                    className="poly-cta-primary px-3 py-1 rounded bg-[#cd7f32] hover:bg-[#d49a6a] text-[#14100c] font-semibold text-xs"
                  >
                    Run
                  </button>
                  <button
                    type="button"
                    onClick={() => handleShowcaseAction(4)}
                    className="poly-cta-secondary px-3 py-1 rounded border border-[#d49a6a]/45 bg-[#2a1f15] hover:bg-[#33261a] hover:border-[#d49a6a]/85 text-[#d49a6a] font-medium text-xs"
                  >
                    Compile
                  </button>
                </div>
              </div>

              {/* Split Workspace Body */}
              <div className="grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-[#2e2217]">
                {/* Left: Monaco-style Editor + Output */}
                <div className="lg:col-span-6 flex flex-col bg-[#130f0b]">
                  <div className="border-b border-[#2a1f16] px-3.5 py-2 flex items-center justify-between bg-[#1a140f]">
                    <div className="inline-flex items-center gap-2 px-2.5 py-0.5 rounded bg-[#130f0b] border border-[#322519] text-xs font-mono text-[#cfc2ae]">
                      <span className="w-1.5 h-1.5 rounded-full bg-[#d49a6a]" />
                      {showcaseSpecimen.filename}
                    </div>
                    <span className="text-[11px] font-mono text-[#9e978b]/70">Ln 1, Col 1</span>
                  </div>

                  <div className="py-4 font-mono text-xs leading-6 flex-1">
                    {showcaseSpecimen.lines.map((line, i) => {
                      const active = i === showcaseSpecimen.focusLineIndex;
                      return (
                        <div
                          key={i}
                          className={`flex gap-4 px-4 ${
                            active
                              ? 'bg-[#1f1710] border-l-2 border-[#d49a6a]/65 pl-[14px]'
                              : 'border-l-2 border-transparent pl-[14px]'
                          }`}
                        >
                          <span
                            className={`select-none w-4 text-right tabular-nums ${
                              active ? 'text-[#d49a6a]/75' : 'text-[#9e978b]/35'
                            }`}
                          >
                            {i + 1}
                          </span>
                          <span className="whitespace-pre">{renderSyntaxLine(line)}</span>
                        </div>
                      );
                    })}
                  </div>

                  <div
                    className={`border-t border-[#2e2217] bg-[#16110d] px-4 py-3 font-mono text-xs transition-colors duration-300 ${
                      showcaseRunPulse ? 'bg-[#231a12]' : ''
                    }`}
                  >
                    <div className="flex items-center justify-between text-[11px] text-[#9e978b] mb-1">
                      <span>Output</span>
                      <span className="text-[#27ae60]">✓ exited 0</span>
                    </div>
                    <div className="text-[#cfc2ae]">{showcaseSpecimen.stdout}</div>
                  </div>
                </div>

                {/* Right: 6 Expandable Phase Panels */}
                <div className="lg:col-span-6 p-3.5 space-y-1.5 bg-[#17120d]">
                  {SHOWCASE_PHASES.map((item) => {
                    const isOpen = showcaseExpanded === item.num;
                    const phaseDetail = SIX_PHASES[item.num - 1];
                    return (
                      <div
                        key={item.num}
                        className={`rounded-lg border transition-all duration-200 ${
                          isOpen
                            ? 'border-[#b87333]/75 bg-[#130f0b] shadow-[0_8px_20px_-12px_rgba(212,154,106,0.28)]'
                            : 'border-[#2c2117] bg-[#1c1610] hover:border-[#6e4c2e]/80 hover:bg-[#201912] hover:-translate-y-[0.5px]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setShowcaseExpanded(isOpen ? 0 : item.num)}
                          className="group w-full px-3 py-2 flex items-center justify-between gap-2 text-left"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span
                              className={`font-mono text-[11px] tabular-nums ${
                                isOpen ? 'text-[#d49a6a] font-semibold' : 'text-[#b87333]'
                              }`}
                            >
                              0{item.num}
                            </span>
                            <span className="text-xs font-medium text-[#cfc2ae] truncate">
                              {item.name}
                            </span>
                            <span className="text-[11px] font-mono text-[#27ae60] shrink-0">
                              ✓
                            </span>
                          </div>
                          <span className="text-[11px] font-mono text-[#9e978b] shrink-0">
                            {isOpen ? '−' : '+'}
                          </span>
                        </button>

                        {isOpen && phaseDetail && (
                          <div className="border-t border-[#2a1f16] px-3 py-2.5 bg-[#110d09] animate-poly-stage">
                            <pre className="font-mono text-[11px] leading-5 text-[#cfc2ae] overflow-x-auto">
                              {item.num === 6
                                ? showcaseSpecimen.targetLines.slice(0, 4).join('\n')
                                : phaseDetail.preview.join('\n')}
                            </pre>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 4. COMPACT ANIMATED TECHNICAL FEATURE MODULES */}
        <section
          ref={featuresReveal.ref}
          className="border-t border-[#2d2116]/70 py-10 sm:py-12 relative"
        >
          <div className="max-w-5xl mx-auto px-5 sm:px-8 relative">
            {/* Subtle Horizontal Copper Connecting Bus */}
            <div
              aria-hidden="true"
              className="hidden lg:block pointer-events-none absolute top-1/2 inset-x-10 -translate-y-1/2 h-[1px] bg-gradient-to-r from-transparent via-[#4a3520]/80 to-transparent"
            >
              <div className="w-1/4 h-[1px] bg-gradient-to-r from-transparent via-[#d49a6a]/70 to-transparent animate-poly-copper-sweep" />
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-3.5 relative z-10">
              {/* 01. Multi-Language */}
              {(() => {
                const isHovered = hoveredFeature === 0;
                const activeLangIdx = featureTick % 3;
                const langItems = [
                  { name: 'C', glyph: '{ }' },
                  { name: 'C++', glyph: '<T>' },
                  { name: 'JAVA', glyph: 'JVM' },
                ];
                return (
                  <div
                    onMouseEnter={() => setHoveredFeature(0)}
                    onMouseLeave={() => setHoveredFeature(null)}
                    onPointerMove={handleSpotMove}
                    onPointerLeave={handleSpotLeave}
                    className={`poly-spotlight-card group relative rounded-lg border bg-gradient-to-b from-[#1d1610] to-[#14100c] p-3.5 sm:p-4 flex flex-col justify-between gap-3 transition-all duration-200 ease-out delay-[0ms] hover:-translate-y-0.5 shadow-[0_10px_28px_rgba(0,0,0,0.35)] hover:shadow-[0_14px_34px_-10px_rgba(212,154,106,0.24)] ${
                      isHovered
                        ? 'border-[#b87333]/80 border-t-[#d49a6a]/55'
                        : 'border-[#2f2318] border-t-[#d49a6a]/20'
                    } ${featuresReveal.isShown ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-2'}`}
                  >
                    {/* Mini Sequential Language Visualizer */}
                    <div className="h-8 rounded border border-[#2a1f15] bg-[#110d09] px-2 flex items-center justify-between gap-1 font-mono text-[10px]">
                      <div className="flex items-center gap-1">
                        {langItems.map((item, idx) => {
                          const active = activeLangIdx === idx;
                          return (
                            <span
                              key={item.name}
                              className={`px-1.5 py-0.5 rounded transition-all duration-200 ${
                                active
                                  ? 'bg-[#261c14] text-[#d49a6a] border border-[#d49a6a]/45'
                                  : 'text-[#9e978b]/65 border border-transparent'
                              }`}
                            >
                              {item.name}
                            </span>
                          );
                        })}
                      </div>
                      <span
                        key={activeLangIdx}
                        className="text-[#9e978b] text-[10px] animate-poly-stage hidden sm:inline"
                      >
                        {langItems[activeLangIdx].glyph}
                      </span>
                    </div>

                    <div>
                      <div className="flex items-center gap-1.5 min-w-0">
                        <svg
                          viewBox="0 0 20 20"
                          className="w-3.5 h-3.5 text-[#d49a6a] shrink-0 transition-transform duration-200 group-hover:scale-110"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          aria-hidden="true"
                        >
                          <path strokeLinecap="round" strokeLinejoin="round" d="M7 6L3 10l4 4M13 6l4 4-4 4M11 4l-2 12" />
                        </svg>
                        <div className="font-sans font-medium text-[13px] tracking-[-0.01em] text-[#cfc2ae] group-hover:text-[#d49a6a] transition-colors duration-150 truncate">
                          Multi-Language
                        </div>
                      </div>
                      <div className="mt-1 pl-[20px] font-mono text-[10.5px] sm:text-[11px] text-[#9e978b] truncate">
                        C · C++ · Java
                      </div>
                    </div>

                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-x-3 bottom-0 h-[1px] bg-[#d49a6a]/80 scale-x-0 group-hover:scale-x-100 origin-left transition-transform duration-200 ease-out"
                    />
                  </div>
                );
              })()}

              {/* 02. Real Execution */}
              {(() => {
                const isHovered = hoveredFeature === 1;
                const runners = ['gcc', 'g++', 'javac'];
                const activeCmd = runners[featureTick % 3];
                return (
                  <div
                    onMouseEnter={() => setHoveredFeature(1)}
                    onMouseLeave={() => setHoveredFeature(null)}
                    onPointerMove={handleSpotMove}
                    onPointerLeave={handleSpotLeave}
                    className={`poly-spotlight-card group relative rounded-lg border bg-gradient-to-b from-[#1d1610] to-[#14100c] p-3.5 sm:p-4 flex flex-col justify-between gap-3 transition-all duration-200 ease-out delay-[60ms] hover:-translate-y-0.5 shadow-[0_10px_28px_rgba(0,0,0,0.35)] hover:shadow-[0_14px_34px_-10px_rgba(212,154,106,0.24)] ${
                      isHovered
                        ? 'border-[#b87333]/80 border-t-[#d49a6a]/55'
                        : 'border-[#2f2318] border-t-[#d49a6a]/20'
                    } ${featuresReveal.isShown ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-2'}`}
                  >
                    {/* Mini Terminal Execution Indicator */}
                    <div className="h-8 rounded border border-[#2a1f15] bg-[#110d09] px-2.5 flex items-center justify-between gap-2 font-mono text-[10px]">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className={`w-1.5 h-1.5 rounded-full shrink-0 transition-all duration-200 ${
                            isHovered || featureTick % 2 === 0
                              ? 'bg-[#27ae60] scale-110'
                              : 'bg-[#27ae60]/60 scale-100'
                          }`}
                        />
                        <span key={activeCmd} className="text-[#cfc2ae] truncate animate-poly-stage">
                          <span className="text-[#d49a6a] mr-1">$</span>
                          {activeCmd}
                        </span>
                        <span className="inline-block w-1 h-2.5 bg-[#d49a6a]/80 animate-poly-caret" />
                      </div>
                      <span className="text-[#27ae60]/90 shrink-0 tabular-nums">exit 0</span>
                    </div>

                    <div>
                      <div className="flex items-center gap-1.5 min-w-0">
                        <svg
                          viewBox="0 0 20 20"
                          className="w-3.5 h-3.5 text-[#d49a6a] shrink-0 transition-transform duration-200 group-hover:scale-110"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          aria-hidden="true"
                        >
                          <path strokeLinecap="round" strokeLinejoin="round" d="M6.5 4.5v11l9-5.5-9-5.5z" />
                        </svg>
                        <div className="font-sans font-medium text-[13px] tracking-[-0.01em] text-[#cfc2ae] group-hover:text-[#d49a6a] transition-colors duration-150 truncate">
                          Real Execution
                        </div>
                      </div>
                      <div className="mt-1 pl-[20px] font-mono text-[10.5px] sm:text-[11px] text-[#9e978b] truncate">
                        GCC · G++ · OpenJDK
                      </div>
                    </div>

                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-x-3 bottom-0 h-[1px] bg-[#d49a6a]/80 scale-x-0 group-hover:scale-x-100 origin-left transition-transform duration-200 ease-out"
                    />
                  </div>
                );
              })()}

              {/* 03. Six-Phase Analysis */}
              {(() => {
                const isHovered = hoveredFeature === 2;
                const activeNode = featureTick % 6;
                return (
                  <div
                    onMouseEnter={() => setHoveredFeature(2)}
                    onMouseLeave={() => setHoveredFeature(null)}
                    onPointerMove={handleSpotMove}
                    onPointerLeave={handleSpotLeave}
                    className={`poly-spotlight-card group relative rounded-lg border bg-gradient-to-b from-[#1d1610] to-[#14100c] p-3.5 sm:p-4 flex flex-col justify-between gap-3 transition-all duration-200 ease-out delay-[120ms] hover:-translate-y-0.5 shadow-[0_10px_28px_rgba(0,0,0,0.35)] hover:shadow-[0_14px_34px_-10px_rgba(212,154,106,0.24)] ${
                      isHovered
                        ? 'border-[#b87333]/80 border-t-[#d49a6a]/55'
                        : 'border-[#2f2318] border-t-[#d49a6a]/20'
                    } ${featuresReveal.isShown ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-2'}`}
                  >
                    {/* Miniature 6-Stage Flowing Copper Pipeline */}
                    <div className="h-8 rounded border border-[#2a1f15] bg-[#110d09] px-2.5 flex items-center justify-between relative">
                      <svg
                        viewBox="0 0 160 8"
                        className="absolute inset-x-3 top-1/2 -translate-y-1/2 w-[calc(100%-1.5rem)] h-2 pointer-events-none"
                        aria-hidden="true"
                      >
                        <line x1="0" y1="4" x2="160" y2="4" stroke="#2c2117" strokeWidth="1" />
                        <line
                          x1="0"
                          y1="4"
                          x2={Math.round(((activeNode + 1) / 6) * 160)}
                          y2="4"
                          stroke="#d49a6a"
                          strokeWidth="1.3"
                          strokeOpacity="0.85"
                          className="transition-all duration-200 ease-out"
                        />
                      </svg>
                      <div className="w-full flex items-center justify-between relative z-10">
                        {[0, 1, 2, 3, 4, 5].map((n) => {
                          const isCurrent = n === activeNode;
                          const isDone = n < activeNode;
                          return (
                            <span
                              key={n}
                              className={`w-2 h-2 rounded-full border transition-all duration-200 ${
                                isCurrent
                                  ? 'bg-[#d49a6a] border-[#d49a6a] scale-125'
                                  : isDone
                                    ? 'bg-[#b87333]/65 border-[#b87333]'
                                    : 'bg-[#1a140f] border-[#4a3520]'
                              }`}
                            />
                          );
                        })}
                      </div>
                    </div>

                    <div>
                      <div className="flex items-center gap-1.5 min-w-0">
                        <svg
                          viewBox="0 0 20 20"
                          className="w-3.5 h-3.5 text-[#d49a6a] shrink-0 transition-transform duration-200 group-hover:scale-110"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          aria-hidden="true"
                        >
                          <path strokeLinecap="round" strokeLinejoin="round" d="M10 3L3 6.5 10 10l7-3.5L10 3zM3 10l7 3.5 7-3.5M3 13.5L10 17l7-3.5" />
                        </svg>
                        <div className="font-sans font-medium text-[13px] tracking-[-0.01em] text-[#cfc2ae] group-hover:text-[#d49a6a] transition-colors duration-150 truncate">
                          Six-Phase Analysis
                        </div>
                      </div>
                      <div className="mt-1 pl-[20px] font-mono text-[10.5px] sm:text-[11px] text-[#9e978b] truncate">
                        Lexical to Target
                      </div>
                    </div>

                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-x-3 bottom-0 h-[1px] bg-[#d49a6a]/80 scale-x-0 group-hover:scale-x-100 origin-left transition-transform duration-200 ease-out"
                    />
                  </div>
                );
              })()}

              {/* 04. Explainable Results */}
              {(() => {
                const isHovered = hoveredFeature === 3;
                const morphSteps = [
                  { from: 'a + b', to: 't0 = a+b' },
                  { from: 't0 = a+b', to: 'sum = 30' },
                  { from: 'sum = 30', to: 'mov $30' },
                ];
                const step = morphSteps[featureTick % 3];
                return (
                  <div
                    onMouseEnter={() => setHoveredFeature(3)}
                    onMouseLeave={() => setHoveredFeature(null)}
                    onPointerMove={handleSpotMove}
                    onPointerLeave={handleSpotLeave}
                    className={`poly-spotlight-card group relative rounded-lg border bg-gradient-to-b from-[#1d1610] to-[#14100c] p-3.5 sm:p-4 flex flex-col justify-between gap-3 transition-all duration-200 ease-out delay-[180ms] hover:-translate-y-0.5 shadow-[0_10px_28px_rgba(0,0,0,0.35)] hover:shadow-[0_14px_34px_-10px_rgba(212,154,106,0.24)] ${
                      isHovered
                        ? 'border-[#b87333]/80 border-t-[#d49a6a]/55'
                        : 'border-[#2f2318] border-t-[#d49a6a]/20'
                    } ${featuresReveal.isShown ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-2'}`}
                  >
                    {/* Mini Token -> IR -> Assembly Morph */}
                    <div className="h-8 rounded border border-[#2a1f15] bg-[#110d09] px-2.5 flex items-center justify-between gap-1.5 font-mono text-[10px]">
                      <span
                        key={`${step.from}-${featureTick % 3}`}
                        className="text-[#9e978b] truncate animate-poly-stage"
                      >
                        {step.from}
                      </span>
                      <span className="text-[#d49a6a] shrink-0">→</span>
                      <span
                        key={`${step.to}-${featureTick % 3}`}
                        className="text-[#d49a6a] font-medium truncate animate-poly-stage"
                      >
                        {step.to}
                      </span>
                    </div>

                    <div>
                      <div className="flex items-center gap-1.5 min-w-0">
                        <svg
                          viewBox="0 0 20 20"
                          className="w-3.5 h-3.5 text-[#d49a6a] shrink-0 transition-transform duration-200 group-hover:scale-110"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          aria-hidden="true"
                        >
                          <circle cx="10" cy="10" r="2.75" />
                          <path strokeLinecap="round" strokeLinejoin="round" d="M2.5 10s3-5 7.5-5 7.5 5 7.5 5-3 5-7.5 5-7.5-5-7.5-5z" />
                        </svg>
                        <div className="font-sans font-medium text-[13px] tracking-[-0.01em] text-[#cfc2ae] group-hover:text-[#d49a6a] transition-colors duration-150 truncate">
                          Explainable Results
                        </div>
                      </div>
                      <div className="mt-1 pl-[20px] font-mono text-[10.5px] sm:text-[11px] text-[#9e978b] truncate">
                        Tokens, IR &amp; Assembly
                      </div>
                    </div>

                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-x-3 bottom-0 h-[1px] bg-[#d49a6a]/80 scale-x-0 group-hover:scale-x-100 origin-left transition-transform duration-200 ease-out"
                    />
                  </div>
                );
              })()}
            </div>
          </div>
        </section>

        {/* 5. FINAL CINEMATIC CLOSING SECTION */}
        <section
          ref={closingReveal.ref}
          className={`relative py-20 sm:py-24 overflow-hidden transition-all duration-300 ease-out ${
            closingReveal.isShown ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-2'
          }`}
        >
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgba(212,154,106,0.08)_0%,rgba(26,21,16,0)_62%)]"
          />
          <div className="relative z-10 max-w-4xl mx-auto px-5 sm:px-8 text-center space-y-7">
            <h2 className="font-sans font-semibold text-3xl sm:text-5xl tracking-[-0.025em] text-[#cfc2ae]">
              See Beyond <span className="text-[#d49a6a]">the Code.</span>
            </h2>
            <div>
              <button
                type="button"
                onClick={() => onOpenCompiler(heroLang)}
                className="poly-cta-primary px-7 py-3 rounded-md bg-[#d49a6a] hover:bg-[#dfa87b] text-[#14100c] font-semibold text-sm tracking-tight shadow-[inset_0_1px_0_rgba(255,255,255,0.24)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#d49a6a]"
              >
                Launch PolyCompile
              </button>
            </div>
          </div>
        </section>
      </main>

      {/* Quiet Footer */}
      <footer className="relative z-10 border-t border-[#2d2116] py-6">
        <div className="max-w-6xl mx-auto px-5 sm:px-8 flex items-center justify-between text-[11px] font-mono text-[#9e978b]/80">
          <span>PolyCompile</span>
          <span>C / C++ / JAVA</span>
        </div>
      </footer>
    </div>
  );
};
