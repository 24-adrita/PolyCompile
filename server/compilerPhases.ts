import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildAnalysisSummary,
  buildDiagnostic,
  defaultFilenameForLanguage,
  formatDiagnosticLine,
  numberDiagnostics,
  PHASE_NAMES,
} from './diagnostics.ts';
import { findJavap, getJdkSearchSummary, getSanitizedExecEnv, whichTool } from './environment.ts';
import {
  LEXICAL_JAVAC_CODES,
  runNativeJavaAnalyzer,
  type JavaNativeAnalysis,
} from './javaAnalyzer.ts';
import { extractJavaEntryMeta } from './runner.ts';
import type {
  AnalyzeResponse,
  AstNode,
  CompilerDiagnostic,
  PhaseResult,
  PhaseStatus,
  SymbolEntry,
  SyntaxAnalysisResult,
  SyntaxErrorDetail,
  SyntaxValidationCheck,
  Token,
} from './types.ts';

// ============================================================================
// SECTION 1: SHARED UTILITIES, LEXER ENGINE & DELIMITER VALIDATOR
// ============================================================================

interface LexerConfig {
  language: 'c' | 'cpp' | 'java';
  keywords: Set<string>;
  allowPreprocessor: boolean;
  allowRawStrings: boolean;
  allowTextBlocks: boolean;
  allowAnnotations: boolean;
  allowDigitQuoteSep: boolean;
  allowDollarId: boolean;
}

const FOUR_CHAR_OPS = new Set(['>>>=']);
const THREE_CHAR_OPS = new Set(['>>>', '>>=', '<<=', '...', '->*', '<=>']);
const TWO_CHAR_OPS = new Set([
  '::', '==', '!=', '<=', '>=', '&&', '||', '++', '--',
  '+=', '-=', '*=', '/=', '%=', '<<', '>>', '->', '&=', '|=', '^=', '.*', '##',
]);

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

function isAlpha(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z');
}

function isAlnum(ch: string): boolean {
  return isAlpha(ch) || isDigit(ch);
}

const VALID_CPP_UDL_SUFFIXES = new Set([
  's', 'ms', 'us', 'ns', 'min', 'h', 'i', 'if', 'il', 'u', 'ul', 'ull', 'l', 'll', 'llu', 'f', 'd',
]);

function isHexDigit(ch: string): boolean {
  return ch.length === 1 && '0123456789abcdefABCDEF'.includes(ch);
}

function isValidNumericSuffix(suffix: string, isFloat: boolean, allowUdl: boolean): boolean {
  if (!suffix) return true;
  if (isFloat) {
    if (/^(?:[fFlLdD]|f16|f32|f64|f128|bf16)$/i.test(suffix)) return true;
    if (allowUdl && VALID_CPP_UDL_SUFFIXES.has(suffix)) return true;
    return false;
  }
  if (/^(?:[uU](?:l|L|ll|LL|z|Z)?|(?:l|L|ll|LL|z|Z)[uU]?|[fFdD])$/.test(suffix)) {
    return true;
  }
  if (allowUdl && VALID_CPP_UDL_SUFFIXES.has(suffix)) return true;
  return false;
}

function runLexer(code: string, cfg: LexerConfig): { phase: PhaseResult; tokens: Token[] } {
  const tokens: Token[] = [];
  const diagnostics: CompilerDiagnostic[] = [];
  const filename =
    cfg.language === 'java'
      ? `${extractJavaEntryMeta(code).className}.java`
      : defaultFilenameForLanguage(cfg.language);
  let pos = 0;
  let line = 1;
  let col = 1;
  const n = code.length;

  const peek = (offset = 0): string => (pos + offset < n ? code[pos + offset] : '');
  const advance = (): string => {
    const ch = code[pos];
    pos += 1;
    if (ch === '\n') {
      line += 1;
      col = 1;
    } else {
      col += 1;
    }
    return ch;
  };
  const addToken = (token_type: string, lexeme: string, tokLine: number, tokCol: number) => {
    tokens.push({ token_type, lexeme, line: tokLine, column: tokCol });
  };
  const addLexError = (
    tokLine: number,
    tokCol: number,
    endCol: number,
    message: string,
    explanation?: string,
    suggestedFix?: string
  ) => {
    diagnostics.push(
      buildDiagnostic({
        language: cfg.language,
        phase: 1,
        severity: 'error',
        message,
        filename,
        line: tokLine,
        column: tokCol,
        end_column: Math.max(tokCol, endCol),
        codeText: code,
        explanation,
        suggested_fix: suggestedFix,
        source: 'PolyCompile Lexer',
        index: diagnostics.length + 1,
      })
    );
  };

  while (pos < n) {
    const tokLine = line;
    const tokCol = col;
    const ch = peek();

    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      advance();
      continue;
    }

    if (cfg.allowPreprocessor && ch === '#') {
      const start = pos;
      while (pos < n) {
        if (peek() === '\\' && (peek(1) === '\n' || (peek(1) === '\r' && peek(2) === '\n'))) {
          advance();
          if (peek() === '\r') advance();
          if (peek() === '\n') advance();
          continue;
        }
        if (peek() === '\n') break;
        advance();
      }
      addToken('PREPROCESSOR', code.slice(start, pos), tokLine, tokCol);
      continue;
    }

    if (ch === '/' && peek(1) === '/') {
      const start = pos;
      while (pos < n && peek() !== '\n') advance();
      addToken('COMMENT', code.slice(start, pos), tokLine, tokCol);
      continue;
    }

    if (ch === '/' && peek(1) === '*') {
      const start = pos;
      advance();
      advance();
      let closed = false;
      while (pos < n - 1) {
        if (peek() === '*' && peek(1) === '/') {
          advance();
          advance();
          closed = true;
          break;
        }
        advance();
      }
      if (!closed) {
        while (pos < n) advance();
        addLexError(
          tokLine,
          tokCol,
          tokCol + 2,
          'Unterminated block comment',
          'A block comment starting with /* was not closed with */ before the end of the file.',
          'Add */ where the comment should end.'
        );
      }
      addToken('COMMENT', code.slice(start, pos), tokLine, tokCol);
      continue;
    }

    // Java text blocks """..."""
    if (cfg.allowTextBlocks && ch === '"' && peek(1) === '"' && peek(2) === '"') {
      const start = pos;
      advance();
      advance();
      advance();
      let closed = false;
      while (pos < n) {
        if (peek() === '\\') {
          advance();
          if (pos < n) advance();
        } else if (peek() === '"' && peek(1) === '"' && peek(2) === '"') {
          advance();
          advance();
          advance();
          closed = true;
          break;
        } else {
          advance();
        }
      }
      if (!closed) {
        addLexError(
          tokLine,
          tokCol,
          col,
          'Unterminated text block',
          'A Java text block started with """ without a closing """ delimiter.',
          'Close the text block with """.'
        );
      }
      addToken('STRING', code.slice(start, pos), tokLine, tokCol);
      continue;
    }

    // C++ raw strings R"delim(...)delim"
    if (cfg.allowRawStrings && ch === 'R' && peek(1) === '"') {
      const start = pos;
      advance();
      advance();
      let delim = '';
      while (pos < n && peek() !== '(' && peek() !== '\n' && delim.length < 16) {
        delim += advance();
      }
      if (peek() === '(') {
        advance();
        const endSeq = `)${delim}"`;
        let closed = false;
        while (pos < n) {
          if (code.startsWith(endSeq, pos)) {
            for (let i = 0; i < endSeq.length; i += 1) advance();
            closed = true;
            break;
          }
          advance();
        }
        if (!closed) {
          addLexError(
            tokLine,
            tokCol,
            col,
            'Unterminated raw string literal',
            `The C++ raw string R"${delim}(..." did not find its closing delimiter '${endSeq}'.`,
            `Terminate the raw string with ${endSeq}.`
          );
        }
        addToken('STRING', code.slice(start, pos), tokLine, tokCol);
        continue;
      }
    }

    if (ch === '"') {
      const start = pos;
      advance();
      let closed = false;
      while (pos < n) {
        if (peek() === '\\') {
          const escLine = line;
          const escCol = col;
          advance();
          if (pos < n) {
            const esc = advance();
            if (cfg.language === 'java' && esc === 'u') {
              while (peek() === 'u') advance();
              let okHex = true;
              for (let k = 0; k < 4; k += 1) {
                if (pos < n && isHexDigit(peek())) advance();
                else {
                  okHex = false;
                  break;
                }
              }
              if (!okHex) {
                addLexError(
                  escLine,
                  escCol,
                  col,
                  'Illegal Unicode escape sequence in string literal',
                  'Java Unicode escapes require exactly 4 hexadecimal digits (\\uXXXX).',
                  'Provide 4 valid hex digits after \\u or escape the backslash as \\\\.'
                );
              }
            } else if (cfg.language === 'java' && !'btnfrs"\'\\01234567\r\n'.includes(esc)) {
              addLexError(
                escLine,
                escCol,
                escCol + 2,
                `Illegal escape character '\\${esc}' in string literal`,
                `Java only permits standard escapes (\\b, \\t, \\n, \\f, \\r, \\s, \\", \\', \\\\, octal, or \\uXXXX).`,
                'Use a valid escape sequence or double the backslash (\\\\).'
              );
            }
          }
        } else if (peek() === '"') {
          advance();
          closed = true;
          break;
        } else if (peek() === '\n') {
          break;
        } else {
          advance();
        }
      }
      if (!closed) {
        addLexError(
          tokLine,
          tokCol,
          col,
          'Unterminated string literal',
          'The string literal opened with " did not have a matching closing " before the end of the line.',
          'Add the closing " quote on this line.'
        );
      }
      addToken('STRING', code.slice(start, pos), tokLine, tokCol);
      continue;
    }

    if (ch === "'") {
      const start = pos;
      advance();
      let innerCount = 0;
      let hadEscape = false;
      while (pos < n) {
        if (peek() === '\\') {
          const escLine = line;
          const escCol = col;
          hadEscape = true;
          innerCount += 1;
          advance();
          if (pos < n) {
            const esc = advance();
            if (cfg.language === 'java' && esc === 'u') {
              while (peek() === 'u') advance();
              let okHex = true;
              for (let k = 0; k < 4; k += 1) {
                if (pos < n && isHexDigit(peek())) advance();
                else {
                  okHex = false;
                  break;
                }
              }
              if (!okHex) {
                addLexError(
                  escLine,
                  escCol,
                  col,
                  'Illegal Unicode escape sequence in character literal',
                  'Java Unicode escapes require 4 hexadecimal digits (\\uXXXX).',
                  'Provide 4 valid hex digits after \\u.'
                );
              }
            } else if (cfg.language === 'java' && !'btnfrs"\'\\01234567'.includes(esc)) {
              addLexError(
                escLine,
                escCol,
                escCol + 2,
                `Illegal escape character '\\${esc}' in character literal`,
                'The character literal contains an invalid Java escape sequence.',
                'Use a valid escape character or double backslash.'
              );
            } else if ('01234567'.includes(esc)) {
              for (let k = 0; k < 2 && pos < n && '01234567'.includes(peek()); k += 1) {
                advance();
              }
            } else if (cfg.language !== 'java' && esc === 'x') {
              while (pos < n && isHexDigit(peek())) advance();
            }
          }
        } else if (peek() === "'" || peek() === '\n') {
          break;
        } else {
          innerCount += 1;
          advance();
        }
      }
      const lexEnd = () => code.slice(start, pos);
      if (pos < n && peek() === "'") {
        advance();
        if (innerCount === 0) {
          addLexError(
            tokLine,
            tokCol,
            col,
            "Empty character literal ''",
            'Character literals cannot be empty; they must hold exactly one character or escape sequence.',
            'Put a single character inside single quotes or use "" for an empty string.'
          );
        } else if (cfg.language === 'java' && !hadEscape && innerCount > 1) {
          addLexError(
            tokLine,
            tokCol,
            col,
            `Malformed character literal ${lexEnd()}`,
            'In Java, a char literal enclosed in single quotes can hold only a single character.',
            'Use double quotes "..." for a String literal, or keep a single character in single quotes.'
          );
        }
      } else {
        addLexError(
          tokLine,
          tokCol,
          col,
          'Unterminated char literal',
          'A character literal opened with \' was not closed with a matching single quote.',
          "Close the literal with ' or use double quotes for multi-character strings."
        );
      }
      addToken('CHAR', lexEnd(), tokLine, tokCol);
      continue;
    }

    if (cfg.allowAnnotations && ch === '@') {
      const start = pos;
      advance();
      while (pos < n && (isAlnum(peek()) || peek() === '_' || peek() === '.')) advance();
      const lexeme = code.slice(start, pos);
      if (lexeme === '@') {
        addLexError(
          tokLine,
          tokCol,
          col,
          "Invalid annotation '@' missing type identifier",
          'An annotation symbol @ must be followed by a valid annotation type name.',
          'Specify an annotation name such as @Override.'
        );
      }
      addToken('ANNOTATION', lexeme, tokLine, tokCol);
      continue;
    }

    if (isDigit(ch) || (ch === '.' && isDigit(peek(1)))) {
      const start = pos;
      let isFloat = false;
      const isSep = () => peek() === '_' || (cfg.allowDigitQuoteSep && peek() === "'");
      let malformedReason: string | null = null;

      if (ch === '0' && (peek(1) === 'x' || peek(1) === 'X')) {
        advance();
        advance();
        let hexDigits = 0;
        while (pos < n && (isHexDigit(peek()) || isSep())) {
          if (isHexDigit(peek())) hexDigits += 1;
          advance();
        }
        if (pos < n && peek() === '.' && peek(1) !== '.') {
          isFloat = true;
          advance();
          while (pos < n && (isHexDigit(peek()) || isSep())) {
            if (isHexDigit(peek())) hexDigits += 1;
            advance();
          }
        }
        if (pos < n && (peek() === 'p' || peek() === 'P')) {
          isFloat = true;
          advance();
          if (pos < n && (peek() === '+' || peek() === '-')) advance();
          let expDigits = 0;
          while (pos < n && (isDigit(peek()) || isSep())) {
            if (isDigit(peek())) expDigits += 1;
            advance();
          }
          if (expDigits === 0) {
            malformedReason = 'hexadecimal float literal has incomplete exponent';
          }
        }
        if (hexDigits === 0) {
          malformedReason = 'hexadecimal literal has no hex digits after prefix';
        }
      } else if (ch === '0' && (peek(1) === 'b' || peek(1) === 'B')) {
        advance();
        advance();
        let binDigits = 0;
        while (pos < n && (isDigit(peek()) || isSep())) {
          const d = peek();
          if (d === '0' || d === '1') {
            binDigits += 1;
          } else if (d >= '2' && d <= '9') {
            malformedReason = `invalid digit '${d}' in binary literal (only 0 and 1 allowed)`;
          }
          advance();
        }
        if (binDigits === 0 && !malformedReason) {
          malformedReason = 'binary literal has no digits after 0b prefix';
        }
      } else {
        while (pos < n && (isDigit(peek()) || isSep())) advance();
        if (pos < n && peek() === '.' && peek(1) !== '.') {
          isFloat = true;
          advance();
          while (pos < n && (isDigit(peek()) || isSep())) advance();
          // Detect multiple decimal points such as 1.2.3
          if (pos < n && peek() === '.' && isDigit(peek(1))) {
            malformedReason = 'multiple decimal points in floating-point literal';
            while (pos < n && (peek() === '.' || isDigit(peek()) || isSep())) advance();
          }
        }
        if (pos < n && (peek() === 'e' || peek() === 'E')) {
          isFloat = true;
          advance();
          if (pos < n && (peek() === '+' || peek() === '-')) advance();
          let expDigits = 0;
          while (pos < n && (isDigit(peek()) || isSep())) {
            if (isDigit(peek())) expDigits += 1;
            advance();
          }
          if (expDigits === 0 && !malformedReason) {
            malformedReason = 'floating-point literal has incomplete exponent';
          }
        }
      }

      const bodyEnd = pos;
      // Consume trailing identifier/alphanumeric characters attached directly to the number
      while (pos < n && (isAlnum(peek()) || peek() === '_')) {
        advance();
      }
      const suffix = code.slice(bodyEnd, pos);
      const lexeme = code.slice(start, pos);

      if (suffix && !malformedReason) {
        if (!isValidNumericSuffix(suffix, isFloat, cfg.allowDigitQuoteSep)) {
          malformedReason = `invalid numeric suffix '${suffix}' (identifiers cannot start with a digit)`;
        } else if (suffix.toLowerCase().includes('f') || suffix.toLowerCase().includes('d')) {
          isFloat = true;
        }
      } else if (suffix && (suffix.toLowerCase().includes('f') || suffix.toLowerCase().includes('d'))) {
        isFloat = true;
      }

      const bodyOnly = code.slice(start, bodyEnd);
      if (!malformedReason && (bodyOnly.endsWith('_') || bodyOnly.endsWith("'"))) {
        malformedReason = 'trailing digit separator in numeric literal';
      }
      if (!malformedReason && !isFloat && /^0[0-7_']*[89]/.test(bodyOnly)) {
        malformedReason = 'invalid digit in octal constant (only 0-7 allowed with leading 0)';
      }

      if (malformedReason) {
        addLexError(
          tokLine,
          tokCol,
          col,
          `Malformed numeric literal '${lexeme}': ${malformedReason}`
        );
      }

      addToken(isFloat ? 'FLOAT' : 'INTEGER', lexeme, tokLine, tokCol);
      continue;
    }

    if (isAlpha(ch) || ch === '_' || (cfg.allowDollarId && ch === '$')) {
      const start = pos;
      while (pos < n && (isAlnum(peek()) || peek() === '_' || (cfg.allowDollarId && peek() === '$'))) {
        advance();
      }
      const lexeme = code.slice(start, pos);
      const ttype = cfg.keywords.has(lexeme) ? 'KEYWORD' : 'IDENTIFIER';
      addToken(ttype, lexeme, tokLine, tokCol);
      continue;
    }

    const four = ch + peek(1) + peek(2) + peek(3);
    if (FOUR_CHAR_OPS.has(four)) {
      advance();
      advance();
      advance();
      advance();
      addToken('OPERATOR', four, tokLine, tokCol);
      continue;
    }

    const three = ch + peek(1) + peek(2);
    if (THREE_CHAR_OPS.has(three)) {
      advance();
      advance();
      advance();
      addToken(three === '...' ? 'SEPARATOR' : 'OPERATOR', three, tokLine, tokCol);
      continue;
    }

    const two = ch + peek(1);
    if (TWO_CHAR_OPS.has(two)) {
      advance();
      advance();
      addToken('OPERATOR', two, tokLine, tokCol);
      continue;
    }

    if ('+-*/%=<>!&|^~?'.includes(ch)) {
      advance();
      addToken('OPERATOR', ch, tokLine, tokCol);
      continue;
    }

    if (ch === '.') {
      advance();
      addToken(cfg.language === 'java' ? 'SEPARATOR' : 'OPERATOR', ch, tokLine, tokCol);
      continue;
    }

    if ('(){}[];,:'.includes(ch)) {
      advance();
      addToken('SEPARATOR', ch, tokLine, tokCol);
      continue;
    }

    advance();
    addLexError(
      tokLine,
      tokCol,
      tokCol + 1,
      `Unexpected character '${ch}'`,
      `The character '${ch}' is not a valid token start in ${cfg.language === 'cpp' ? 'C++' : cfg.language.toUpperCase()}.`,
      `Remove or replace '${ch}' with valid syntax.`
    );
  }

  const numbered = numberDiagnostics(diagnostics);
  const errors = numbered.filter((d) => d.severity === 'error').map(formatDiagnosticLine);

  return {
    tokens,
    phase: {
      phase_number: 1,
      phase_name: 'Lexical Analysis',
      status: errors.length === 0 ? 'PASSED' : 'FAILED',
      executed: true,
      success: errors.length === 0,
      description: `Scanned ${code.length} characters, produced ${tokens.length} tokens`,
      result: tokens,
      explanation: '',
      errors,
      warnings: [],
      diagnostics: numbered,
    },
  };
}

function checkBalancedDelimiters(tokens: Token[]): SyntaxErrorDetail[] {
  const errs: SyntaxErrorDetail[] = [];
  const stack: Array<{ ch: string; line: number; col: number }> = [];
  const pairs: Record<string, string> = { '(': ')', '{': '}', '[': ']' };
  const closeToOpen: Record<string, string> = { ')': '(', '}': '{', ']': '[' };

  for (const tok of tokens) {
    if (tok.token_type !== 'SEPARATOR') continue;
    if (tok.lexeme in pairs) {
      stack.push({ ch: tok.lexeme, line: tok.line, col: tok.column });
    } else if (tok.lexeme in closeToOpen) {
      const expectedOpen = closeToOpen[tok.lexeme];
      if (stack.length === 0) {
        errs.push({
          line: tok.line,
          column: tok.column,
          message: `Unmatched closing '${tok.lexeme}' with no corresponding '${expectedOpen}'`,
        });
      } else {
        const top = stack[stack.length - 1];
        if (top.ch !== expectedOpen) {
          errs.push({
            line: tok.line,
            column: tok.column,
            message: `Mismatched delimiter '${tok.lexeme}': expected '${pairs[top.ch]}' to close '${top.ch}' opened at line ${top.line}, col ${top.col}`,
          });
        } else {
          stack.pop();
        }
      }
    }
  }

  for (const unclosed of stack) {
    errs.push({
      line: unclosed.line,
      column: unclosed.col,
      message: `Unclosed '${unclosed.ch}' opened at line ${unclosed.line}, col ${unclosed.col}`,
    });
  }
  return errs;
}

function parseIntLit(lexeme: string): number {
  const cleaned = lexeme.replace(/[uUlL]+$/, '').replaceAll('_', '').replaceAll("'", '');
  if (!cleaned) return 0;
  if (/^0[xX]/.test(cleaned)) {
    const v = Number.parseInt(cleaned.slice(2), 16);
    return Number.isNaN(v) ? 0 : v;
  }
  if (/^0[bB]/.test(cleaned)) {
    const v = Number.parseInt(cleaned.slice(2), 2);
    return Number.isNaN(v) ? 0 : v;
  }
  if (/^0[0-7]+$/.test(cleaned)) {
    const v = Number.parseInt(cleaned, 8);
    return Number.isNaN(v) ? 0 : v;
  }
  const v = Number.parseInt(cleaned, 10);
  return Number.isNaN(v) ? 0 : v;
}

function parseFloatLit(lexeme: string): number {
  const cleaned = lexeme.replace(/[fFdDlL]+$/, '').replaceAll('_', '').replaceAll("'", '');
  const v = Number.parseFloat(cleaned);
  return Number.isNaN(v) ? 0.0 : v;
}

// ============================================================================
// SECTION 2: INTERNAL AST & PHASE 2 SYNTAX ANALYSIS (NO PARSE TREE OUTPUT)
// ============================================================================

type LangId = 'c' | 'cpp' | 'java';

interface AstProgram {
  type: 'Program';
  language: LangId;
  macros: Array<{ name: string; line: number }>;
  headers: string[];
  namespaces: string[];
  declarations: AstNode[];
}

const SIZE_SIGN_SPECIFIERS = new Set(['signed', 'unsigned', 'short', 'long']);

const C_PRIMITIVE_TYPES = new Set([
  'void', 'char', 'short', 'int', 'long', 'float', 'double', 'signed', 'unsigned',
  'bool', '_Bool', 'size_t', 'ssize_t', 'ptrdiff_t', 'int8_t', 'int16_t', 'int32_t',
  'int64_t', 'uint8_t', 'uint16_t', 'uint32_t', 'uint64_t', 'FILE',
]);

const CPP_PRIMITIVE_TYPES = new Set([
  ...C_PRIMITIVE_TYPES,
  'auto', 'wchar_t', 'char8_t', 'char16_t', 'char32_t',
]);

const JAVA_PRIMITIVE_TYPES = new Set([
  'void', 'boolean', 'byte', 'short', 'char', 'int', 'long', 'float', 'double', 'var',
]);

const C_TYPE_KEYWORDS = C_PRIMITIVE_TYPES;

const CPP_EXTRA_TYPE_KEYWORDS = new Set([
  'auto', 'wchar_t', 'char8_t', 'char16_t', 'char32_t', 'string', 'vector', 'map',
  'unordered_map', 'set', 'unordered_set', 'stack', 'queue', 'priority_queue',
  'deque', 'list', 'pair', 'tuple', 'array', 'bitset', 'shared_ptr', 'unique_ptr',
  'weak_ptr', 'optional', 'variant', 'ifstream', 'ofstream', 'fstream', 'stringstream',
]);

const JAVA_TYPE_KEYWORDS = new Set([
  'void', 'boolean', 'byte', 'short', 'char', 'int', 'long', 'float', 'double',
  'var', 'String', 'Object', 'Integer', 'Long', 'Double', 'Float', 'Boolean',
  'Character', 'Byte', 'Short', 'List', 'ArrayList', 'LinkedList', 'Map', 'HashMap',
  'TreeMap', 'LinkedHashMap', 'Set', 'HashSet', 'TreeSet', 'Stack', 'Queue',
  'Deque', 'ArrayDeque', 'PriorityQueue', 'Arrays', 'Collections', 'Scanner',
  'StringBuilder', 'StringBuffer', 'Math', 'System', 'Exception', 'RuntimeException',
]);

const C_MODIFIERS = new Set([
  'const', 'volatile', 'restrict', 'static', 'extern', 'inline', 'register', 'auto',
]);

const CPP_MODIFIERS = new Set([
  'const', 'volatile', 'static', 'extern', 'inline', 'constexpr', 'consteval',
  'mutable', 'virtual', 'explicit', 'friend', 'thread_local', 'typename',
]);

const JAVA_MODIFIERS = new Set([
  'public', 'private', 'protected', 'static', 'final', 'abstract', 'synchronized',
  'volatile', 'transient', 'native', 'strictfp', 'default', 'sealed', 'non-sealed',
]);

const JAVA_CONTEXTUAL_KEYWORDS = new Set(['var', 'record', 'sealed', 'permits', 'yield']);

const EXPR_OP_PRECEDENCE: Record<string, number> = {
  '=': 1, '+=': 1, '-=': 1, '*=': 1, '/=': 1, '%=': 1, '&=': 1, '|=': 1, '^=': 1, '<<=': 1, '>>=': 1, '>>>=': 1,
  '?': 2,
  '||': 3,
  '&&': 4,
  '|': 5,
  '^': 6,
  '&': 7,
  '==': 8, '!=': 8,
  '<': 9, '>': 9, '<=': 9, '>=': 9, '<=>': 9, 'instanceof': 9,
  '<<': 10, '>>': 10, '>>>': 10,
  '+': 11, '-': 11,
  '*': 12, '/': 12, '%': 12,
};

const ASSIGNMENT_OPS = new Set([
  '=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>=', '>>>=',
]);

class UnifiedParser {
  private language: LangId;
  private tokens: Token[];
  private pos = 0;
  private errors: SyntaxErrorDetail[] = [];
  private constructs = new Set<string>();
  private knownTypes = new Set<string>();
  private macros: Array<{ name: string; line: number }> = [];
  private headers: string[] = [];
  private namespaces: string[] = [];
  private counts = {
    functions: 0,
    classes_or_structs: 0,
    declarations: 0,
    control_flow_statements: 0,
    total_statements: 0,
  };
  private hasEntryPoint = false;
  private semicolonErrors = 0;
  private inSwitchCaseLabel = false;

  constructor(language: LangId, rawTokens: Token[]) {
    this.language = language;
    this.tokens = rawTokens.filter(
      (t) => t.token_type !== 'COMMENT' && t.token_type !== 'PREPROCESSOR'
    );

    // Pre-register known built-in & standard library types
    if (language === 'c') {
      for (const kw of C_TYPE_KEYWORDS) this.knownTypes.add(kw);
    } else if (language === 'cpp') {
      for (const kw of C_TYPE_KEYWORDS) this.knownTypes.add(kw);
      for (const kw of CPP_EXTRA_TYPE_KEYWORDS) this.knownTypes.add(kw);
    } else {
      for (const kw of JAVA_TYPE_KEYWORDS) this.knownTypes.add(kw);
    }

    // Collect preprocessor headers & #define macros (C / C++)
    for (const t of rawTokens) {
      if (t.token_type === 'PREPROCESSOR') {
        this.constructs.add('Preprocessor Directives');
        const incMatch = t.lexeme.match(/^#\s*include\s*[<"]([^>"]+)[>"]/);
        if (incMatch) {
          this.headers.push(incMatch[1]);
        }
        const defMatch = t.lexeme.match(/^#\s*define\s+([A-Za-z_][A-Za-z0-9_]*)/);
        if (defMatch) {
          this.macros.push({ name: defMatch[1], line: t.line });
        }
      }
    }

    // Pre-scan user-defined struct/class/enum/interface/typedef names so pointer/var declarations parse cleanly
    for (let i = 0; i < this.tokens.length - 1; i += 1) {
      const cur = this.tokens[i];
      const nxt = this.tokens[i + 1];
      if (
        (cur.lexeme === 'struct' ||
          cur.lexeme === 'union' ||
          cur.lexeme === 'enum' ||
          cur.lexeme === 'class' ||
          cur.lexeme === 'interface' ||
          cur.lexeme === 'record') &&
        nxt.token_type === 'IDENTIFIER'
      ) {
        this.knownTypes.add(nxt.lexeme);
      } else if (cur.lexeme === 'enum' && nxt.lexeme === 'class' && i + 2 < this.tokens.length) {
        const nameTok = this.tokens[i + 2];
        if (nameTok.token_type === 'IDENTIFIER') this.knownTypes.add(nameTok.lexeme);
      } else if (cur.lexeme === 'using' && nxt.token_type === 'IDENTIFIER' && i + 2 < this.tokens.length && this.tokens[i + 2].lexeme === '=') {
        this.knownTypes.add(nxt.lexeme);
      }
    }
  }

  private isAtEnd(): boolean {
    return this.pos >= this.tokens.length;
  }

  private peek(offset = 0): Token | null {
    const idx = this.pos + offset;
    return idx >= 0 && idx < this.tokens.length ? this.tokens[idx] : null;
  }

  private prev(): Token | null {
    return this.pos > 0 ? this.tokens[this.pos - 1] : null;
  }

  private advance(): Token | null {
    if (this.pos < this.tokens.length) {
      const t = this.tokens[this.pos];
      this.pos += 1;
      return t;
    }
    return null;
  }

  private check(lexeme: string, offset = 0): boolean {
    const t = this.peek(offset);
    return t !== null && t.lexeme === lexeme;
  }

  private match(...lexemes: string[]): Token | null {
    const t = this.peek();
    if (t && lexemes.includes(t.lexeme)) {
      return this.advance();
    }
    return null;
  }

  private addError(tok: Token | null, message: string) {
    const fallback = this.prev() ?? this.tokens[this.tokens.length - 1];
    const line = tok ? tok.line : fallback ? fallback.line : 1;
    const column = tok ? tok.column : fallback ? fallback.column : 1;
    // Deduplicate identical line+message
    if (!this.errors.some((e) => e.line === line && e.message === message)) {
      this.errors.push({ line, column, message });
    }
  }

  private expect(lexeme: string, message?: string): Token | null {
    const t = this.peek();
    if (t && t.lexeme === lexeme) {
      return this.advance();
    }
    if (lexeme === ';') this.semicolonErrors += 1;
    this.addError(t, message || `Expected '${lexeme}'${t ? ` before '${t.lexeme}'` : ' at end of input'}`);
    return null;
  }

  private synchronize(stopAt: string[] = [';', '}']) {
    let safety = 0;
    while (!this.isAtEnd() && safety < 5000) {
      safety += 1;
      const t = this.peek();
      if (!t) break;
      if (stopAt.includes(t.lexeme)) {
        if (t.lexeme === ';') this.advance();
        return;
      }
      if (t.lexeme === '{') return;
      this.advance();
    }
  }

  private isModifier(lex: string): boolean {
    if (this.language === 'c') return C_MODIFIERS.has(lex);
    if (this.language === 'cpp') return CPP_MODIFIERS.has(lex);
    return JAVA_MODIFIERS.has(lex);
  }

  private isBuiltinTypeKeyword(lex: string): boolean {
    if (this.language === 'c') return C_TYPE_KEYWORDS.has(lex);
    if (this.language === 'cpp') return C_TYPE_KEYWORDS.has(lex) || CPP_EXTRA_TYPE_KEYWORDS.has(lex);
    return JAVA_TYPE_KEYWORDS.has(lex);
  }

  private isIdentToken(t: Token | null | undefined): boolean {
    if (!t) return false;
    if (t.token_type === 'IDENTIFIER') return true;
    return this.language === 'java' && JAVA_CONTEXTUAL_KEYWORDS.has(t.lexeme);
  }

  private skipAnnotations() {
    while (!this.isAtEnd() && this.peek()?.token_type === 'ANNOTATION') {
      this.constructs.add('Annotations');
      this.advance();
      if (this.check('(')) {
        this.skipBalanced('(', ')');
      }
    }
  }

  private skipBalanced(openLex: string, closeLex: string): string {
    const parts: string[] = [];
    if (!this.check(openLex)) return '';
    this.advance();
    parts.push(openLex);
    let depth = 1;
    while (!this.isAtEnd() && depth > 0) {
      const t = this.advance();
      if (!t) break;
      parts.push(t.lexeme);
      if (t.lexeme === openLex) depth += 1;
      else if (t.lexeme === closeLex) depth -= 1;
    }
    return parts.join(' ');
  }

  private skipTemplateArgs(): string {
    if (!this.check('<')) return '';
    const savePos = this.pos;
    this.advance();
    let depth = 1;
    const parts = ['<'];
    while (!this.isAtEnd() && depth > 0 && parts.length < 80) {
      const t = this.advance();
      if (!t) break;
      if (t.lexeme === ';' || t.lexeme === '{' || t.lexeme === '}') {
        this.pos = savePos;
        return '';
      }
      parts.push(t.lexeme);
      if (t.lexeme === '<') depth += 1;
      else if (t.lexeme === '>') depth -= 1;
      else if (t.lexeme === '>>') depth -= 2;
      else if (t.lexeme === '>>>') depth -= 3;
    }
    if (depth > 0) {
      this.pos = savePos;
      return '';
    }
    return parts.join('');
  }

  private looksLikeTemplateArgs(startIdx: number): boolean {
    let i = startIdx;
    if (i >= this.tokens.length || this.tokens[i].lexeme !== '<') return false;
    let depth = 0;
    let steps = 0;
    while (i < this.tokens.length && steps < 60) {
      const lex = this.tokens[i].lexeme;
      if (lex === '<') depth += 1;
      else if (lex === '>') {
        depth -= 1;
        if (depth <= 0) return true;
      } else if (lex === '>>') {
        depth -= 2;
        if (depth <= 0) return true;
      } else if (lex === '>>>') {
        depth -= 3;
        if (depth <= 0) return true;
      } else if (
        lex === ';' || lex === '{' || lex === '}' || lex === '=' ||
        lex === '(' || lex === ')' || lex === '||' || lex === '==' ||
        lex === '!=' || lex === '<=' || lex === '>=' || lex === '!' ||
        lex === '+=' || lex === '-=' || lex === '*=' || lex === '/=' || lex === '%=' ||
        (this.language === 'java' && (
          lex === '&&' || lex === '+' || lex === '-' || lex === '*' || lex === '/' ||
          lex === '%' || lex === '~' || lex === '^' || lex === '++' || lex === '--' || lex === '->'
        ))
      ) {
        return false;
      }
      i += 1;
      steps += 1;
    }
    return false;
  }

  private isPrimitiveTypeKeyword(lex: string): boolean {
    if (this.language === 'c') return C_PRIMITIVE_TYPES.has(lex);
    if (this.language === 'cpp') return CPP_PRIMITIVE_TYPES.has(lex);
    return JAVA_PRIMITIVE_TYPES.has(lex);
  }

  private looksLikeDeclarationStart(): boolean {
    let i = this.pos;
    while (i < this.tokens.length && this.tokens[i].token_type === 'ANNOTATION') {
      i += 1;
      if (i < this.tokens.length && this.tokens[i].lexeme === '(') {
        let d = 1;
        i += 1;
        while (i < this.tokens.length && d > 0) {
          if (this.tokens[i].lexeme === '(') d += 1;
          else if (this.tokens[i].lexeme === ')') d -= 1;
          i += 1;
        }
      }
    }
    if (i >= this.tokens.length) return false;
    const first = this.tokens[i];
    if (
      first.lexeme === 'typedef' ||
      first.lexeme === 'using' ||
      first.lexeme === 'struct' ||
      first.lexeme === 'union' ||
      first.lexeme === 'enum' ||
      first.lexeme === 'class' ||
      first.lexeme === 'interface' ||
      first.lexeme === 'template' ||
      (this.language === 'java' && first.lexeme === 'record' && this.isIdentToken(this.tokens[i + 1]))
    ) {
      return true;
    }
    while (i < this.tokens.length && this.isModifier(this.tokens[i].lexeme)) {
      i += 1;
    }
    if (i >= this.tokens.length) return false;
    const t = this.tokens[i];
    if (this.language === 'java' && t.lexeme === 'var') {
      return this.isIdentToken(this.tokens[i + 1]);
    }
    if (this.isPrimitiveTypeKeyword(t.lexeme)) {
      // Avoid misclassifying `int.class` / `void.class` in Java expressions as declarations
      if (this.language === 'java' && this.tokens[i + 1]?.lexeme === '.') {
        return false;
      }
      return true;
    }

    // Qualified, library, or custom type followed by identifier, *, &, []
    if (this.isIdentToken(t) || this.knownTypes.has(t.lexeme)) {
      let j = i + 1;
      while (
        j + 1 < this.tokens.length &&
        (this.tokens[j].lexeme === '::' || (this.language === 'java' && this.tokens[j].lexeme === '.'))
      ) {
        j += 2;
      }
      if (j < this.tokens.length && this.tokens[j].lexeme === '<' && this.looksLikeTemplateArgs(j)) {
        let d = 0;
        while (j < this.tokens.length) {
          if (this.tokens[j].lexeme === '<') d += 1;
          else if (this.tokens[j].lexeme === '>') d -= 1;
          else if (this.tokens[j].lexeme === '>>') d -= 2;
          else if (this.tokens[j].lexeme === '>>>') d -= 3;
          j += 1;
          if (d <= 0) break;
        }
        while (j + 1 < this.tokens.length && this.tokens[j].lexeme === '::') {
          j += 2;
        }
      }
      // Array type brackets e.g. int[] or Node[] in Java
      while (j + 1 < this.tokens.length && this.tokens[j].lexeme === '[' && this.tokens[j + 1].lexeme === ']') {
        j += 2;
      }
      if (j >= this.tokens.length) return false;
      const after = this.tokens[j];
      // e.g., Node head; or vector<int> v; or String[] args;
      if (this.isIdentToken(after)) return true;
      // e.g., Node* cur; or string& s;
      if (
        (after.lexeme === '*' || after.lexeme === '&' || after.lexeme === '&&') &&
        this.knownTypes.has(t.lexeme) &&
        j + 1 < this.tokens.length &&
        (this.tokens[j + 1].token_type === 'IDENTIFIER' || this.tokens[j + 1].lexeme === '*')
      ) {
        return true;
      }
      // Function pointer declaration: Type (*fp)(...)
      if (
        this.knownTypes.has(t.lexeme) &&
        after.lexeme === '(' &&
        j + 1 < this.tokens.length &&
        this.tokens[j + 1].lexeme === '*'
      ) {
        return true;
      }
    }
    return false;
  }

  private parseTypeSpec(): string {
    const parts: string[] = [];
    let hasSizeSign = false;

    while (!this.isAtEnd()) {
      const t = this.peek();
      if (!t) break;

      if (this.isModifier(t.lexeme)) {
        parts.push(this.advance()!.lexeme);
        continue;
      }
      if (
        this.language === 'java' &&
        t.lexeme === '<' &&
        parts.every((p) => this.isModifier(p)) &&
        this.looksLikeTemplateArgs(this.pos)
      ) {
        const tpl = this.skipTemplateArgs();
        if (tpl) {
          this.constructs.add('Generics');
        }
        continue;
      }
      if (SIZE_SIGN_SPECIFIERS.has(t.lexeme)) {
        parts.push(this.advance()!.lexeme);
        hasSizeSign = true;
        continue;
      }
      if (t.lexeme === 'struct' || t.lexeme === 'union' || t.lexeme === 'enum' || t.lexeme === 'class') {
        if (hasSizeSign) break;
        parts.push(this.advance()!.lexeme);
        if (this.check('class')) parts.push(this.advance()!.lexeme);
        if (this.peek()?.token_type === 'IDENTIFIER') {
          const name = this.advance()!.lexeme;
          this.knownTypes.add(name);
          parts.push(name);
        }
        if (this.check('<') && this.looksLikeTemplateArgs(this.pos)) {
          const tpl = this.skipTemplateArgs();
          if (tpl) parts.push(tpl);
        }
        break;
      }
      if (this.isBuiltinTypeKeyword(t.lexeme)) {
        parts.push(this.advance()!.lexeme);
        while (this.check('::') || (this.language === 'java' && this.check('.'))) {
          const sep = this.advance()!.lexeme;
          if (this.peek()?.token_type === 'IDENTIFIER') {
            parts[parts.length - 1] = `${parts[parts.length - 1]}${sep}${this.advance()!.lexeme}`;
          }
        }
        if (this.check('<') && this.looksLikeTemplateArgs(this.pos)) {
          const tpl = this.skipTemplateArgs();
          if (tpl) {
            parts.push(tpl);
            this.constructs.add(this.language === 'java' ? 'Generics' : 'Templates / STL');
          }
        }
        break;
      }
      if (t.token_type === 'IDENTIFIER') {
        if (hasSizeSign) break;
        parts.push(this.advance()!.lexeme);
        while (this.check('::') || (this.language === 'java' && this.check('.'))) {
          const sep = this.advance()!.lexeme;
          if (this.peek()?.token_type === 'IDENTIFIER') {
            parts[parts.length - 1] = `${parts[parts.length - 1]}${sep}${this.advance()!.lexeme}`;
          }
        }
        if (this.check('<') && this.looksLikeTemplateArgs(this.pos)) {
          const tpl = this.skipTemplateArgs();
          if (tpl) {
            parts.push(tpl);
            this.constructs.add(this.language === 'java' ? 'Generics' : 'Templates / STL');
          }
        }
        break;
      }
      break;
    }

    // Consume pointer/reference suffixes & post-const
    while (!this.isAtEnd()) {
      const t = this.peek();
      if (!t) break;
      if (t.lexeme === '*' || t.lexeme === '&' || t.lexeme === '&&') {
        const op = this.advance()!.lexeme;
        parts.push(op);
        if (op.includes('*')) this.constructs.add('Pointers');
        if (op.includes('&')) this.constructs.add('References');
      } else if (t.lexeme === 'const' || t.lexeme === 'volatile' || t.lexeme === 'restrict') {
        parts.push(this.advance()!.lexeme);
      } else if (this.language === 'java' && this.check('[') && this.peek(1)?.lexeme === ']') {
        this.advance();
        this.advance();
        parts.push('[]');
        this.constructs.add('Arrays');
      } else {
        break;
      }
    }

    // Handle trailing ::member type after template e.g. std::vector<int>::iterator
    while (this.check('::') && this.peek(1)?.token_type === 'IDENTIFIER') {
      this.advance();
      parts.push(`::${this.advance()!.lexeme}`);
    }

    return parts.join(' ').replace(/\s+([*&])/g, '$1') || 'int';
  }

  parse(): { ast: AstProgram; analysis: SyntaxAnalysisResult } {
    const declarations: AstNode[] = [];

    while (!this.isAtEnd()) {
      const startPos = this.pos;
      try {
        const item = this.parseTopLevel();
        if (item) {
          if (Array.isArray(item)) {
            declarations.push(...item);
          } else {
            declarations.push(item);
          }
        }
      } catch {
        this.synchronize([';', '}']);
      }
      if (this.pos === startPos && !this.isAtEnd()) {
        const bad = this.advance();
        this.addError(bad, `Unexpected token '${bad?.lexeme}' at top level`);
      }
    }

    if (this.tokens.length === 0 && declarations.length === 0) {
      this.addError(null, 'No top-level declarations or statements found');
    }

    const delimiterErrors = checkBalancedDelimiters(this.tokens);
    for (const derr of delimiterErrors) {
      this.addError({ line: derr.line, column: derr.column, token_type: 'SEPARATOR', lexeme: '' }, derr.message);
    }

    const valid = this.errors.length === 0;
    const validations: SyntaxValidationCheck[] = [
      {
        check: 'Balanced Delimiters ((), {}, [])',
        passed: delimiterErrors.length === 0,
        detail:
          delimiterErrors.length === 0
            ? 'All parentheses, braces, and brackets are properly paired and closed.'
            : `${delimiterErrors.length} delimiter mismatch/unclosed issue(s) detected.`,
      },
      {
        check: 'Statement Terminators & Block Structure',
        passed: this.semicolonErrors === 0 && delimiterErrors.length === 0,
        detail:
          this.semicolonErrors === 0
            ? 'Statement terminators (;) and compound block boundaries validated.'
            : `${this.semicolonErrors} missing or misplaced statement terminator(s).`,
      },
      {
        check: `${this.language === 'cpp' ? 'C++' : this.language.toUpperCase()} Top-Level Grammar`,
        passed: declarations.length > 0,
        detail:
          this.tokens.length === 0
            ? 'Source file contains no executable tokens.'
            : `Parsed ${this.counts.functions} function(s)/method(s), ${this.counts.classes_or_structs} type definition(s), and ${this.counts.declarations} declaration(s).`,
      },
      {
        check: 'Program Entry Point Presence',
        passed: true,
        detail: this.hasEntryPoint
          ? `Valid ${this.language === 'java' ? 'main(String[] args)' : 'main()'} entry point detected.`
          : 'No main() entry point found (valid for library/header/module unit).',
      },
    ];

    const ast: AstProgram = {
      type: 'Program',
      language: this.language,
      macros: this.macros,
      headers: this.headers,
      namespaces: this.namespaces,
      declarations,
    };

    const analysis: SyntaxAnalysisResult = {
      status: valid ? 'valid' : 'invalid',
      summary: { ...this.counts },
      constructs: Array.from(this.constructs),
      validations,
      syntax_errors: this.errors,
    };

    return { ast, analysis };
  }

  private parseTopLevel(): AstNode | AstNode[] | null {
    this.skipAnnotations();
    const t = this.peek();
    if (!t) return null;

    if (t.lexeme === ';') {
      this.advance();
      return null;
    }
    if (t.lexeme === '}') {
      this.addError(t, "Unexpected closing brace '}' at top level");
      this.advance();
      return null;
    }

    // Java package / import
    if (this.language === 'java' && (t.lexeme === 'package' || t.lexeme === 'import')) {
      const kw = this.advance()!.lexeme;
      this.constructs.add(kw === 'package' ? 'Package Declaration' : 'Import Declarations');
      const parts: string[] = [];
      while (!this.isAtEnd() && !this.check(';') && !this.check('{')) {
        parts.push(this.advance()!.lexeme);
      }
      this.expect(';', `Expected ';' after ${kw} statement`);
      const name =
        kw === 'import' && parts[0] === 'static'
          ? `static ${parts.slice(1).join('')}`
          : parts.join('');
      if (kw === 'import') this.headers.push(name);
      return { type: kw === 'package' ? 'PackageDecl' : 'ImportDecl', name, line: t.line };
    }

    // C++ namespace / using
    if (this.language === 'cpp' && t.lexeme === 'namespace') {
      this.advance();
      this.constructs.add('Namespaces');
      let nsName = 'anonymous';
      if (this.peek()?.token_type === 'IDENTIFIER') nsName = this.advance()!.lexeme;
      this.namespaces.push(nsName);
      if (this.check('{')) {
        this.advance();
        const body: AstNode[] = [];
        while (!this.isAtEnd() && !this.check('}')) {
          const sp = this.pos;
          const item = this.parseTopLevel();
          if (item) {
            if (Array.isArray(item)) body.push(...item);
            else body.push(item);
          }
          if (this.pos === sp) this.advance();
        }
        this.expect('}', `Expected '}' to close namespace '${nsName}'`);
        return { type: 'NamespaceDecl', name: nsName, body, line: t.line };
      }
      this.synchronize([';']);
      return null;
    }

    if ((this.language === 'cpp' || this.language === 'c') && t.lexeme === 'using') {
      this.advance();
      if (this.check('namespace')) {
        this.advance();
        this.constructs.add('Namespaces');
        const nsParts: string[] = [];
        while (!this.isAtEnd() && !this.check(';')) nsParts.push(this.advance()!.lexeme);
        this.expect(';', "Expected ';' after using namespace directive");
        const ns = nsParts.join('');
        this.namespaces.push(ns);
        return { type: 'UsingNamespace', name: ns, line: t.line };
      }
      const aliasName = this.peek()?.token_type === 'IDENTIFIER' ? this.advance()!.lexeme : 'alias';
      this.knownTypes.add(aliasName);
      this.constructs.add('Type Aliases');
      while (!this.isAtEnd() && !this.check(';')) this.advance();
      this.expect(';', "Expected ';' after using declaration");
      return { type: 'TypedefDecl', name: aliasName, target_type: 'alias', line: t.line };
    }

    // C++ template<...> prefix
    if (this.language === 'cpp' && t.lexeme === 'template') {
      this.advance();
      this.constructs.add('Templates / STL');
      const tplParams: string[] = [];
      if (this.check('<')) {
        const raw = this.skipTemplateArgs();
        for (const m of raw.matchAll(/(?:typename|class)\s+([A-Za-z_][A-Za-z0-9_]*)/g)) {
          tplParams.push(m[1]);
          this.knownTypes.add(m[1]);
        }
      }
      const inner = this.parseTopLevel();
      if (inner && !Array.isArray(inner)) {
        inner.template_params = tplParams;
      }
      return inner;
    }

    // typedef
    if (t.lexeme === 'typedef') {
      return this.parseTypedef();
    }

    // struct / union / enum / class / interface / record
    const savedForMod = this.pos;
    while (!this.isAtEnd() && this.isModifier(this.peek()!.lexeme)) {
      this.advance();
    }
    const afterMods = this.peek();
    if (
      afterMods &&
      (afterMods.lexeme === 'struct' ||
        afterMods.lexeme === 'union' ||
        afterMods.lexeme === 'enum' ||
        afterMods.lexeme === 'class' ||
        afterMods.lexeme === 'interface' ||
        afterMods.lexeme === 'record')
    ) {
      // Distinguish `struct Node foo(...)` or `struct Node* head;` from `struct Node { ... };` or `record Point(int x, int y) { ... }`
      let look = this.pos + 1;
      if (afterMods.lexeme === 'enum' && this.tokens[look]?.lexeme === 'class') look += 1;
      if (this.tokens[look]?.token_type === 'IDENTIFIER') look += 1;
      if (this.tokens[look]?.lexeme === '<') {
        let d = 0;
        while (look < this.tokens.length) {
          if (this.tokens[look].lexeme === '<') d += 1;
          else if (this.tokens[look].lexeme === '>') d -= 1;
          else if (this.tokens[look].lexeme === '>>') d -= 2;
          else if (this.tokens[look].lexeme === '>>>') d -= 3;
          look += 1;
          if (d <= 0) break;
        }
      }
      if (afterMods.lexeme === 'record' && this.tokens[look]?.lexeme === '(') {
        let pd = 0;
        while (look < this.tokens.length) {
          if (this.tokens[look].lexeme === '(') pd += 1;
          else if (this.tokens[look].lexeme === ')') pd -= 1;
          look += 1;
          if (pd <= 0) break;
        }
      }
      const nextLex = this.tokens[look]?.lexeme;
      if (
        nextLex === '{' ||
        nextLex === ':' ||
        nextLex === 'extends' ||
        nextLex === 'implements' ||
        nextLex === 'permits' ||
        nextLex === ';'
      ) {
        this.pos = savedForMod;
        return this.parseAggregateOrEnum();
      }
    }
    this.pos = savedForMod;

    return this.parseDeclOrFunc();
  }

  private parseTypedef(): AstNode {
    const startTok = this.advance()!; // typedef
    this.constructs.add('Type Aliases');
    const line = startTok.line;

    if (this.check('struct') || this.check('union') || this.check('enum')) {
      const rawAgg = this.parseAggregateOrEnum(true);
      const agg = Array.isArray(rawAgg) ? rawAgg[0] : rawAgg;
      const aliasNames: string[] = [];
      while (!this.isAtEnd() && !this.check(';')) {
        const tk = this.advance()!;
        if (tk.token_type === 'IDENTIFIER') {
          aliasNames.push(tk.lexeme);
          this.knownTypes.add(tk.lexeme);
        }
      }
      this.expect(';', "Expected ';' after typedef declaration");
      if (aliasNames.length > 0 && (!agg.name || agg.name === 'anonymous')) {
        agg.name = aliasNames[0];
      }
      agg.aliases = aliasNames;
      return agg;
    }

    // Regular typedef e.g. typedef long long ll; or typedef int (*Cmp)(const void*, const void*);
    const collected: Token[] = [];
    while (!this.isAtEnd() && !this.check(';')) {
      collected.push(this.advance()!);
    }
    this.expect(';', "Expected ';' after typedef");
    let aliasName = 'alias';
    const fnPtrIdx = collected.findIndex((x, idx) => x.lexeme === '(' && collected[idx + 1]?.lexeme === '*');
    if (fnPtrIdx >= 0 && collected[fnPtrIdx + 2]?.token_type === 'IDENTIFIER') {
      aliasName = collected[fnPtrIdx + 2].lexeme;
    } else {
      for (let i = collected.length - 1; i >= 0; i -= 1) {
        if (collected[i].token_type === 'IDENTIFIER') {
          aliasName = collected[i].lexeme;
          break;
        }
      }
    }
    this.knownTypes.add(aliasName);
    this.counts.declarations += 1;
    return { type: 'TypedefDecl', name: aliasName, line };
  }

  private parseAggregateOrEnum(fromTypedef = false): AstNode | AstNode[] {
    const startTok = this.peek()!;
    const modifiers: string[] = [];
    while (!this.isAtEnd() && this.isModifier(this.peek()!.lexeme)) {
      modifiers.push(this.advance()!.lexeme);
    }
    const kindTok = this.advance()!; // struct/union/enum/class/interface/record
    let kind = kindTok.lexeme;
    if (kind === 'enum' && this.check('class')) {
      this.advance();
      kind = 'enum';
    }
    let name = 'anonymous';
    if (this.peek()?.token_type === 'IDENTIFIER') {
      name = this.advance()!.lexeme;
      this.knownTypes.add(name);
    }
    if (this.check('<') && this.looksLikeTemplateArgs(this.pos)) {
      const tpl = this.skipTemplateArgs();
      for (const m of tpl.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\b/g)) {
        if (!this.isBuiltinTypeKeyword(m[1]) && m[1] !== 'extends' && m[1] !== 'super') {
          this.knownTypes.add(m[1]);
        }
      }
      this.constructs.add(this.language === 'java' ? 'Generics' : 'Templates / STL');
    }
    const recordMembers: AstNode[] = [];
    if (kind === 'record' && this.check('(')) {
      this.advance(); // (
      while (!this.isAtEnd() && !this.check(')')) {
        this.skipAnnotations();
        const rLine = this.peek()?.line || startTok.line;
        const rType = this.parseTypeSpec();
        const rName = this.isIdentToken(this.peek()) ? this.advance()!.lexeme : `comp_${recordMembers.length}`;
        recordMembers.push({ type: 'VarDecl', var_type: rType, name: rName, value: null, line: rLine });
        this.counts.declarations += 1;
        if (!this.match(',')) break;
      }
      this.expect(')', `Expected ')' after record components of '${name}'`);
    }

    const bases: string[] = [];
    if (this.language === 'cpp' && this.match(':')) {
      this.constructs.add('Inheritance');
      while (!this.isAtEnd() && !this.check('{') && !this.check(';')) {
        const tk = this.advance()!;
        if (tk.token_type === 'IDENTIFIER' && !['public', 'private', 'protected', 'virtual'].includes(tk.lexeme)) {
          bases.push(tk.lexeme);
        }
      }
    } else if (this.language === 'java') {
      while (this.check('extends') || this.check('implements') || this.check('permits')) {
        const rel = this.advance()!.lexeme;
        if (rel === 'extends' || rel === 'implements') this.constructs.add('Inheritance / Interfaces');
        while (!this.isAtEnd() && !this.check('{') && !this.check('extends') && !this.check('implements') && !this.check('permits')) {
          const tk = this.advance()!;
          if (tk.lexeme === '<') {
            this.pos -= 1;
            this.skipTemplateArgs();
          } else if (tk.token_type === 'IDENTIFIER') {
            bases.push(tk.lexeme);
          }
        }
      }
    }

    if (kind === 'struct') this.constructs.add('Structs');
    else if (kind === 'union') this.constructs.add('Unions');
    else if (kind === 'enum') this.constructs.add('Enums');
    else if (kind === 'class' || kind === 'record') this.constructs.add('Classes & Objects');
    else if (kind === 'interface') this.constructs.add('Interfaces');

    // Forward declaration `struct Node;`
    if (this.check(';')) {
      if (!fromTypedef) this.advance();
      this.counts.declarations += 1;
      return { type: 'ForwardDecl', kind, name, line: startTok.line };
    }

    this.counts.classes_or_structs += 1;

    if (kind === 'enum') {
      const enumerators: string[] = [];
      const enumMembers: AstNode[] = [];
      if (this.match('{')) {
        while (!this.isAtEnd() && !this.check('}')) {
          if (this.check(';')) {
            this.advance();
            while (!this.isAtEnd() && !this.check('}')) {
              const sp = this.pos;
              const member = this.parseClassMember(name);
              if (member) {
                if (Array.isArray(member)) enumMembers.push(...member);
                else enumMembers.push(member);
              }
              if (this.pos === sp) this.advance();
            }
            break;
          }
          if (this.isIdentToken(this.peek())) {
            enumerators.push(this.advance()!.lexeme);
          }
          while (!this.isAtEnd() && !this.check(',') && !this.check('}') && !this.check(';')) {
            if (this.check('(')) this.skipBalanced('(', ')');
            else if (this.check('{')) this.skipBalanced('{', '}');
            else this.advance();
          }
          this.match(',');
        }
        this.expect('}', `Expected '}' to close enum '${name}'`);
      }
      if (!fromTypedef && (this.language === 'c' || this.language === 'cpp')) {
        if (this.check(';')) this.advance();
      }
      return { type: 'EnumDecl', name, enumerators, members: enumMembers, line: startTok.line };
    }

    const members: AstNode[] = [...recordMembers];
    if (!this.match('{')) {
      this.addError(this.peek(), `Expected '{' for ${kind} '${name}'`);
      return { type: 'ClassDecl', kind, name, bases, members, modifiers, line: startTok.line };
    }

    while (!this.isAtEnd() && !this.check('}')) {
      const sp = this.pos;
      // Access specifiers in C++ (`public:`, `private:`, `protected:`)
      if (
        this.language === 'cpp' &&
        (this.check('public') || this.check('private') || this.check('protected')) &&
        this.peek(1)?.lexeme === ':'
      ) {
        this.advance();
        this.advance();
        continue;
      }
      // Java static or instance initializer block `static { ... }` or `{ ... }`
      if (this.language === 'java' && this.check('static') && this.peek(1)?.lexeme === '{') {
        this.advance();
        members.push(this.parseBlock());
        continue;
      }
      if (this.language === 'java' && this.check('{')) {
        members.push(this.parseBlock());
        continue;
      }
      const member = this.parseClassMember(name);
      if (member) {
        if (Array.isArray(member)) members.push(...member);
        else members.push(member);
      }
      if (this.pos === sp) this.advance();
    }

    this.expect('}', `Expected '}' to close ${kind} '${name}'`);
    if (!fromTypedef && (this.language === 'c' || this.language === 'cpp')) {
      // Optional trailing variables after struct/class definition: `struct Node { ... } head, *tail;`
      if (this.peek()?.token_type === 'IDENTIFIER' || this.check('*')) {
        const trailing = this.parseDeclaratorList(`${kind} ${name}`, startTok.line, true);
        return [{ type: 'ClassDecl', kind, name, bases, members, modifiers, line: startTok.line }, ...trailing];
      }
      this.match(';');
    }

    return { type: 'ClassDecl', kind, name, bases, members, modifiers, line: startTok.line };
  }

  private parseClassMember(ownerName: string): AstNode | AstNode[] | null {
    this.skipAnnotations();
    const t = this.peek();
    if (!t || t.lexeme === '}') return null;
    if (t.lexeme === ';') {
      this.advance();
      return null;
    }

    // Nested struct/union/enum/class/interface
    const save = this.pos;
    while (!this.isAtEnd() && this.isModifier(this.peek()!.lexeme)) this.advance();
    const afterMod = this.peek();
    if (
      afterMod &&
      (afterMod.lexeme === 'struct' ||
        afterMod.lexeme === 'union' ||
        afterMod.lexeme === 'enum' ||
        afterMod.lexeme === 'class' ||
        afterMod.lexeme === 'interface' ||
        afterMod.lexeme === 'record')
    ) {
      let look = this.pos + 1;
      if (afterMod.lexeme === 'enum' && this.tokens[look]?.lexeme === 'class') look += 1;
      if (this.tokens[look]?.token_type === 'IDENTIFIER') look += 1;
      if (this.tokens[look]?.lexeme === '<' && this.looksLikeTemplateArgs(look)) {
        let d = 0;
        while (look < this.tokens.length) {
          if (this.tokens[look].lexeme === '<') d += 1;
          else if (this.tokens[look].lexeme === '>') d -= 1;
          else if (this.tokens[look].lexeme === '>>') d -= 2;
          else if (this.tokens[look].lexeme === '>>>') d -= 3;
          look += 1;
          if (d <= 0) break;
        }
      }
      if (afterMod.lexeme === 'record' && this.tokens[look]?.lexeme === '(') {
        let pd = 0;
        while (look < this.tokens.length) {
          if (this.tokens[look].lexeme === '(') pd += 1;
          else if (this.tokens[look].lexeme === ')') pd -= 1;
          look += 1;
          if (pd <= 0) break;
        }
      }
      if (['{', ':', 'extends', 'implements', 'permits', ';'].includes(this.tokens[look]?.lexeme || '')) {
        this.pos = save;
        return this.parseAggregateOrEnum();
      }
    }
    this.pos = save;

    if (this.language === 'cpp' && t.lexeme === 'template') {
      return this.parseTopLevel();
    }
    if (this.language === 'cpp' && t.lexeme === 'using') {
      return this.parseTopLevel();
    }

    return this.parseDeclOrFunc(ownerName);
  }

  private parseDeclOrFunc(ownerClassName?: string, insideBlock = false): AstNode | AstNode[] | null {
    this.skipAnnotations();
    const startTok = this.peek();
    if (!startTok) return null;

    // C++ Destructor `~ClassName()` or Constructor `ClassName(...)` / Java Constructor `ClassName(...)`
    const save = this.pos;
    while (!this.isAtEnd() && this.isModifier(this.peek()!.lexeme)) this.advance();

    // Generic method `<T> ReturnType method(...)` in Java
    if (this.language === 'java' && this.check('<') && this.looksLikeTemplateArgs(this.pos)) {
      this.skipTemplateArgs();
      this.constructs.add('Generics');
    }

    const maybeName = this.peek();
    if (
      ownerClassName &&
      ((maybeName?.lexeme === '~' && this.peek(1)?.lexeme === ownerClassName) ||
        (maybeName?.lexeme === ownerClassName && this.peek(1)?.lexeme === '('))
    ) {
      let ctorName = this.advance()!.lexeme;
      if (ctorName === '~') {
        ctorName += this.advance()!.lexeme;
        this.constructs.add('Destructors');
      } else {
        this.constructs.add('Constructors');
      }
      return this.parseFunctionRest(ctorName, ownerClassName, maybeName!.line, true);
    }
    if (
      this.language === 'java' &&
      ownerClassName &&
      maybeName?.lexeme === ownerClassName &&
      this.peek(1)?.lexeme === '{'
    ) {
      // Java compact record constructor `public Point { ... }`
      const ctorName = this.advance()!.lexeme;
      this.constructs.add('Constructors');
      this.counts.functions += 1;
      const body = this.parseBlock();
      return {
        type: 'FunctionDecl',
        name: ctorName,
        return_type: ownerClassName,
        is_constructor: true,
        params: [],
        body,
        line: maybeName.line,
      };
    }
    this.pos = save;

    const varType = this.parseTypeSpec();

    // Handle C++ operator overloading `Type operator+(...)`
    let name = '';
    const nameTok = this.peek();
    if (this.language === 'cpp' && nameTok?.lexeme === 'operator') {
      this.advance();
      const opParts: string[] = ['operator'];
      while (!this.isAtEnd() && !this.check('(')) {
        opParts.push(this.advance()!.lexeme);
      }
      name = opParts.join('');
      this.constructs.add('Operator Overloading');
    } else if (nameTok?.lexeme === '(' && this.peek(1)?.lexeme === '*') {
      // Function pointer variable declaration: `int (*fp)(int, int) = add;`
      this.advance(); // (
      this.advance(); // *
      name = this.isIdentToken(this.peek()) ? this.advance()!.lexeme : 'fn_ptr';
      this.skipBalanced('(', ')');
      if (this.check('(')) this.skipBalanced('(', ')');
      this.constructs.add('Function Pointers');
      let init: AstNode | null = null;
      if (this.match('=')) {
        init = this.parseExpr();
      }
      this.expect(';', "Expected ';' after function pointer declaration");
      this.counts.declarations += 1;
      return { type: 'VarDecl', var_type: `${varType} (*)`, name, value: init, line: startTok.line };
    } else if (this.isIdentToken(nameTok)) {
      name = this.advance()!.lexeme;
      // C++ out-of-line method definition `ClassName::methodName(...)`
      while (this.language === 'cpp' && this.check('::') && this.peek(1)) {
        this.advance();
        if (this.check('~')) {
          this.advance();
          name += `::~${this.advance()?.lexeme || ''}`;
        } else {
          name += `::${this.advance()?.lexeme || ''}`;
        }
      }
    } else {
      // Malformed declaration
      this.addError(nameTok, `Expected identifier in declaration after type '${varType}'`);
      this.synchronize([';', '}']);
      return null;
    }

    // Function or Method declaration / definition (or C++ direct constructor initialization inside a block)
    if (this.check('(')) {
      if (insideBlock && this.language === 'cpp') {
        let look = this.pos + 1;
        let depth = 1;
        while (look < this.tokens.length && depth > 0) {
          if (this.tokens[look].lexeme === '(') depth += 1;
          else if (this.tokens[look].lexeme === ')') depth -= 1;
          look += 1;
        }
        if (this.tokens[look]?.lexeme !== '{') {
          return this.parseVariableRest(varType, name, startTok.line);
        }
      }
      return this.parseFunctionRest(name, varType, startTok.line, false);
    }

    // Otherwise variable / array / field declaration list
    return this.parseVariableRest(varType, name, startTok.line);
  }

  private parseFunctionRest(
    name: string,
    returnType: string,
    line: number,
    isCtorOrDtor: boolean
  ): AstNode {
    const params: Array<{ name: string; param_type: string; is_varargs?: boolean; line: number }> = [];
    this.expect('(', `Expected '(' in function '${name}'`);

    if (!this.check(')')) {
      if (this.check('void') && this.peek(1)?.lexeme === ')') {
        this.advance();
      } else {
        while (!this.isAtEnd() && !this.check(')')) {
          this.skipAnnotations();
          if (this.check('...')) {
            this.advance();
            params.push({ name: '...', param_type: 'varargs', is_varargs: true, line: this.peek()?.line || line });
            break;
          }
          const pTok = this.peek();
          const pLine = pTok ? pTok.line : line;
          let pType = this.parseTypeSpec();
          let pName = `param_${params.length}`;
          let isVarargs = false;
          // Handle function pointer parameter `int (*cmp)(const void*, const void*)`
          if (this.check('(') && this.peek(1)?.lexeme === '*') {
            this.advance();
            this.advance();
            if (this.isIdentToken(this.peek())) pName = this.advance()!.lexeme;
            this.match(')');
            if (this.check('(')) this.skipBalanced('(', ')');
          } else {
            if (this.check('...')) {
              // Java varargs `String... args`
              this.advance();
              isVarargs = true;
              pType = `${pType}...`;
            }
            if (this.isIdentToken(this.peek())) {
              pName = this.advance()!.lexeme;
            }
            // C/C++ array param dims `int arr[]`, `int mat[][10]`
            while (this.check('[')) {
              this.skipBalanced('[', ']');
              pType = `${pType}[]`;
              this.constructs.add('Arrays');
            }
            // Default parameter value `int x = 0`
            if (this.match('=')) {
              this.parseAssignExpr();
            }
          }
          params.push({ name: pName, param_type: pType, is_varargs: isVarargs, line: pLine });
          if (this.match(',')) {
            if (this.check(')')) {
              this.addError(this.peek(), "Expected parameter declaration after ','");
              break;
            }
          } else {
            break;
          }
        }
      }
    }
    this.expect(')', `Expected ')' after parameter list of '${name}'`);

    // Optional C++ `const`, `override`, `final`, `noexcept`, `= 0`, `= default`, `= delete`
    while (
      this.language === 'cpp' &&
      (this.check('const') ||
        this.check('override') ||
        this.check('final') ||
        this.check('noexcept') ||
        this.check('volatile'))
    ) {
      if (this.check('override')) this.constructs.add('Polymorphism / Virtual');
      this.advance();
      if (this.check('(')) this.skipBalanced('(', ')');
    }

    // Java `throws Ex1, Ex2`
    if (this.language === 'java' && this.match('throws')) {
      this.constructs.add('Exception Handling');
      while (!this.isAtEnd() && !this.check('{') && !this.check(';')) {
        this.advance();
      }
    }

    // C++ constructor member initializer list `: a(x), b(y)`
    if (this.language === 'cpp' && isCtorOrDtor && this.match(':')) {
      while (!this.isAtEnd() && !this.check('{') && !this.check(';')) {
        if (this.check('(')) this.skipBalanced('(', ')');
        else if (this.check('{')) break;
        else this.advance();
      }
    }

    // Pure virtual / default / deleted or prototype declaration `;`
    if (this.language === 'cpp' && this.match('=')) {
      while (!this.isAtEnd() && !this.check(';')) this.advance();
    }

    if (name === 'main') {
      this.hasEntryPoint = true;
    }

    if (this.match(';')) {
      this.counts.declarations += 1;
      return {
        type: 'FunctionPrototype',
        name,
        return_type: returnType,
        params,
        line,
      };
    }

    if (!this.check('{')) {
      this.addError(this.peek(), `Expected '{' or ';' after signature of '${name}'`);
      this.synchronize([';', '}']);
      return {
        type: 'FunctionDecl',
        name,
        return_type: returnType,
        is_constructor: isCtorOrDtor,
        params,
        body: { type: 'Block', statements: [], line },
        line,
      };
    }

    this.counts.functions += 1;
    this.constructs.add(this.language === 'c' ? 'Functions' : 'Functions / Methods');
    const body = this.parseBlock();
    return {
      type: 'FunctionDecl',
      name,
      return_type: returnType,
      is_constructor: isCtorOrDtor,
      params,
      body,
      line,
    };
  }

  private parseVariableRest(baseType: string, firstName: string, line: number): AstNode[] {
    const decls: AstNode[] = [];

    const parseOne = (name: string, nameLine: number): AstNode => {
      const dims: AstNode[] = [];
      let isArray = false;
      while (this.check('[')) {
        isArray = true;
        this.constructs.add('Arrays');
        this.advance(); // [
        if (!this.check(']')) {
          dims.push(this.parseExpr());
        } else {
          dims.push({ type: 'Literal', value: 0, literal_type: 'int', line: nameLine });
        }
        this.expect(']', `Expected ']' in array declaration '${name}'`);
      }

      let value: AstNode | null = null;
      if (this.match('=')) {
        if (this.check('{')) {
          value = this.parseInitializerList();
        } else {
          value = this.parseAssignExpr();
        }
      } else if (this.language === 'cpp' && this.check('(')) {
        // C++ direct constructor initialization e.g. `vector<int> v(n, 0);`
        const args: AstNode[] = [];
        this.advance();
        if (!this.check(')')) {
          do {
            args.push(this.parseAssignExpr());
          } while (this.match(','));
        }
        this.expect(')', `Expected ')' in constructor initializer for '${name}'`);
        value = { type: 'CallExpr', callee: baseType, args, line: nameLine };
      } else if (this.language === 'cpp' && this.check('{')) {
        value = this.parseInitializerList();
      }

      this.counts.declarations += 1;
      return {
        type: 'VarDecl',
        var_type: isArray || dims.length > 0 ? `${baseType}${'[]'.repeat(Math.max(1, dims.length))}` : baseType,
        name,
        dimensions: dims,
        value,
        line: nameLine,
      };
    };

    decls.push(parseOne(firstName, line));

    while (this.match(',')) {
      // Consume extra `*` or `&` per declarator e.g. `int *a, *b;`
      while (this.check('*') || this.check('&')) {
        this.advance();
      }
      const nextNameTok = this.peek();
      if (this.isIdentToken(nextNameTok)) {
        this.advance();
        decls.push(parseOne(nextNameTok!.lexeme, nextNameTok!.line));
      } else {
        this.addError(nextNameTok, "Expected variable identifier after ','");
        break;
      }
    }

    this.expect(';', `Expected ';' after declaration of '${firstName}'`);
    return decls;
  }

  private parseDeclaratorList(baseType: string, line: number, expectSemi: boolean): AstNode[] {
    const first = this.check('*') ? (() => { this.advance(); return this.advance()?.lexeme || 'var'; })() : (this.advance()?.lexeme || 'var');
    if (expectSemi) {
      return this.parseVariableRest(baseType, first, line);
    }
    return [{ type: 'VarDecl', var_type: baseType, name: first, value: null, line }];
  }

  private parseInitializerList(): AstNode {
    const start = this.advance()!; // {
    const elements: AstNode[] = [];
    while (!this.isAtEnd() && !this.check('}')) {
      if (this.check('{')) {
        elements.push(this.parseInitializerList());
      } else {
        elements.push(this.parseAssignExpr());
      }
      if (!this.match(',')) break;
    }
    this.expect('}', "Expected '}' to close initializer list");
    return { type: 'InitializerList', elements, line: start.line };
  }

  private parseBlock(): AstNode {
    const startTok = this.expect('{', "Expected '{'");
    const line = startTok ? startTok.line : (this.peek()?.line ?? 1);
    const statements: AstNode[] = [];

    while (!this.isAtEnd() && !this.check('}')) {
      const sp = this.pos;
      const stmt = this.parseStatement();
      if (stmt) {
        if (Array.isArray(stmt)) statements.push(...stmt);
        else statements.push(stmt);
      }
      if (this.pos === sp && !this.isAtEnd()) {
        const bad = this.advance();
        this.addError(bad, `Unexpected token '${bad?.lexeme}' inside block`);
      }
    }
    this.expect('}', "Expected '}' to close block");
    return { type: 'Block', statements, line };
  }

  private parseStatement(): AstNode | AstNode[] | null {
    this.skipAnnotations();
    const t = this.peek();
    if (!t) return null;

    if (t.lexeme === ';') {
      this.advance();
      return null;
    }
    if (t.lexeme === '{') {
      return this.parseBlock();
    }

    // Labelled statement e.g. `done: return 0;` (exclude `case`/`default`)
    if (this.isIdentToken(t) && this.peek(1)?.lexeme === ':') {
      this.advance();
      this.advance();
      const followed = this.check('}') ? null : this.parseStatement();
      this.counts.total_statements += 1;
      return { type: 'LabelStmt', label: t.lexeme, statement: followed, line: t.line };
    }

    if (t.lexeme === 'if') return this.parseIf();
    if (t.lexeme === 'while') return this.parseWhile();
    if (t.lexeme === 'do') return this.parseDoWhile();
    if (t.lexeme === 'for') return this.parseFor();
    if (t.lexeme === 'switch') return this.parseSwitch();
    if (t.lexeme === 'return') return this.parseReturn();
    if (
      this.language === 'java' &&
      t.lexeme === 'yield' &&
      !['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>=', '>>>=', '++', '--', ';', ',', '.', '+', '-', '*', '/', '%', '[', ')', ']'].includes(this.peek(1)?.lexeme || '')
    ) {
      this.advance();
      const val = this.check(';') ? null : this.parseExpr();
      this.expect(';', "Expected ';' after 'yield'");
      this.counts.total_statements += 1;
      return { type: 'YieldStmt', value: val, line: t.line };
    }
    if (this.language === 'java' && t.lexeme === 'assert') {
      this.advance();
      const cond = this.parseExpr();
      let detail: AstNode | null = null;
      if (this.match(':')) {
        detail = this.parseExpr();
      }
      this.expect(';', "Expected ';' after 'assert' statement");
      this.counts.total_statements += 1;
      return { type: 'AssertStmt', condition: cond, detail, line: t.line };
    }
    if (this.language === 'java' && t.lexeme === 'synchronized' && this.peek(1)?.lexeme === '(') {
      this.advance();
      this.expect('(', "Expected '(' after 'synchronized'");
      const lock = this.parseExpr();
      this.expect(')', "Expected ')' after synchronized target");
      const body = this.parseBlock();
      this.counts.total_statements += 1;
      return { type: 'SynchronizedStmt', lock, body, line: t.line };
    }
    if (t.lexeme === 'break') {
      this.advance();
      let label: string | null = null;
      if (this.language === 'java' && this.isIdentToken(this.peek())) {
        label = this.advance()!.lexeme;
      }
      this.expect(';', "Expected ';' after 'break'");
      this.counts.total_statements += 1;
      return { type: 'BreakStmt', label, line: t.line };
    }
    if (t.lexeme === 'continue') {
      this.advance();
      let label: string | null = null;
      if (this.language === 'java' && this.isIdentToken(this.peek())) {
        label = this.advance()!.lexeme;
      }
      this.expect(';', "Expected ';' after 'continue'");
      this.counts.total_statements += 1;
      return { type: 'ContinueStmt', label, line: t.line };
    }
    if (t.lexeme === 'goto') {
      this.advance();
      const lbl = this.peek()?.token_type === 'IDENTIFIER' ? this.advance()!.lexeme : '';
      this.expect(';', "Expected ';' after 'goto'");
      this.counts.total_statements += 1;
      return { type: 'GotoStmt', label: lbl, line: t.line };
    }
    if (t.lexeme === 'try') return this.parseTryCatch();
    if (t.lexeme === 'throw') {
      this.advance();
      const expr = this.check(';') ? null : this.parseExpr();
      this.expect(';', "Expected ';' after 'throw'");
      this.counts.total_statements += 1;
      this.constructs.add('Exception Handling');
      return { type: 'ThrowStmt', value: expr, line: t.line };
    }
    if (this.language === 'cpp' && t.lexeme === 'delete') {
      this.advance();
      this.match('[');
      this.match(']');
      const expr = this.parseExpr();
      this.expect(';', "Expected ';' after 'delete'");
      this.counts.total_statements += 1;
      this.constructs.add('Dynamic Memory (new/delete)');
      return { type: 'DeleteStmt', target: expr, line: t.line };
    }

    if (
      t.lexeme === 'typedef' ||
      t.lexeme === 'struct' ||
      t.lexeme === 'union' ||
      t.lexeme === 'enum' ||
      (this.language === 'java' && (t.lexeme === 'class' || (t.lexeme === 'record' && this.isIdentToken(this.peek(1)))))
    ) {
      const look = this.pos + 1;
      if (
        t.lexeme === 'typedef' ||
        t.lexeme === 'class' ||
        t.lexeme === 'record' ||
        this.tokens[look + 1]?.lexeme === '{'
      ) {
        return this.parseTopLevel();
      }
    }

    if (this.looksLikeDeclarationStart()) {
      this.counts.total_statements += 1;
      return this.parseDeclOrFunc(undefined, true);
    }

    // Expression statement
    this.counts.total_statements += 1;
    const expr = this.parseExpr();
    this.expect(';', "Expected ';' after expression");
    return { type: 'ExprStmt', expression: expr, line: t.line };
  }

  private parseIf(): AstNode {
    const tok = this.advance()!; // if
    this.counts.control_flow_statements += 1;
    this.counts.total_statements += 1;
    this.constructs.add('Conditional Statements (if/else)');

    this.expect('(', "Expected '(' after 'if'");
    if (this.check(')')) {
      this.addError(this.peek(), "Expected condition inside 'if (...)'");
    }
    const condition = this.check(')') ? { type: 'Literal', value: 1, literal_type: 'int', line: tok.line } : this.parseExpr();
    this.expect(')', "Expected ')' after 'if' condition");
    const thenBranch = this.parseStatement() ?? { type: 'Block', statements: [], line: tok.line };
    let elseBranch: AstNode | AstNode[] | null = null;
    if (this.match('else')) {
      elseBranch = this.parseStatement();
    }
    return { type: 'IfStmt', condition, then_branch: thenBranch, else_branch: elseBranch, line: tok.line };
  }

  private parseWhile(): AstNode {
    const tok = this.advance()!; // while
    this.counts.control_flow_statements += 1;
    this.counts.total_statements += 1;
    this.constructs.add('Loops (while)');

    this.expect('(', "Expected '(' after 'while'");
    if (this.check(')')) {
      this.addError(this.peek(), "Expected condition inside 'while (...)'");
    }
    const condition = this.check(')') ? { type: 'Literal', value: 1, literal_type: 'int', line: tok.line } : this.parseExpr();
    this.expect(')', "Expected ')' after 'while' condition");
    const body = this.parseStatement() ?? { type: 'Block', statements: [], line: tok.line };
    return { type: 'WhileStmt', condition, body, line: tok.line };
  }

  private parseDoWhile(): AstNode {
    const tok = this.advance()!; // do
    this.counts.control_flow_statements += 1;
    this.counts.total_statements += 1;
    this.constructs.add('Loops (do-while)');

    const body = this.parseStatement() ?? { type: 'Block', statements: [], line: tok.line };
    this.expect('while', "Expected 'while' after 'do' loop body");
    this.expect('(', "Expected '(' after 'while'");
    const condition = this.check(')') ? { type: 'Literal', value: 1, literal_type: 'int', line: tok.line } : this.parseExpr();
    this.expect(')', "Expected ')' after 'do-while' condition");
    this.expect(';', "Expected ';' after 'do-while' statement");
    return { type: 'DoWhileStmt', condition, body, line: tok.line };
  }

  private parseFor(): AstNode {
    const tok = this.advance()!; // for
    this.counts.control_flow_statements += 1;
    this.counts.total_statements += 1;
    this.constructs.add('Loops (for)');

    this.expect('(', "Expected '(' after 'for'");

    // Detect range-based for: `for (type var : iterable)` (look for ':' at paren depth 0 before ';')
    let isRangeFor = false;
    {
      let i = this.pos;
      let depth = 0;
      while (i < this.tokens.length) {
        const lex = this.tokens[i].lexeme;
        if (lex === '(') depth += 1;
        else if (lex === ')') {
          if (depth === 0) break;
          depth -= 1;
        } else if (depth === 0 && lex === ';') {
          break;
        } else if (depth === 0 && lex === ':' && (this.language === 'cpp' || this.language === 'java')) {
          isRangeFor = true;
          break;
        }
        i += 1;
      }
    }

    if (isRangeFor) {
      this.constructs.add('Range-Based Loops');
      // Structured binding e.g. `for (auto [k, v] : map)` or standard `for (auto& x : arr)`
      let varType = 'auto';
      let varName = 'item';
      const extraNames: string[] = [];
      if (this.looksLikeDeclarationStart()) {
        varType = this.parseTypeSpec();
      }
      if (this.check('[')) {
        this.advance();
        while (!this.isAtEnd() && !this.check(']')) {
          if (this.peek()?.token_type === 'IDENTIFIER') extraNames.push(this.advance()!.lexeme);
          else this.advance();
        }
        this.expect(']', "Expected ']' in structured binding");
        varName = extraNames[0] || 'item';
      } else if (this.isIdentToken(this.peek())) {
        varName = this.advance()!.lexeme;
      }
      this.expect(':', "Expected ':' in range-based for loop");
      const iterable = this.parseExpr();
      this.expect(')', "Expected ')' after range-based for header");
      const body = this.parseStatement() ?? { type: 'Block', statements: [], line: tok.line };
      return {
        type: 'RangeForStmt',
        var_type: varType,
        var_name: varName,
        extra_names: extraNames,
        iterable,
        body,
        line: tok.line,
      };
    }

    let init: AstNode | AstNode[] | null = null;
    if (!this.check(';')) {
      if (this.looksLikeDeclarationStart()) {
        init = this.parseDeclOrFunc();
      } else {
        init = this.parseExpr();
        this.expect(';', "Expected ';' after 'for' initializer");
      }
    } else {
      this.advance();
    }

    let condition: AstNode | null = null;
    if (!this.check(';')) {
      condition = this.parseExpr();
    }
    this.expect(';', "Expected ';' after 'for' condition");

    let update: AstNode | null = null;
    if (!this.check(')')) {
      update = this.parseExpr();
    }
    this.expect(')', "Expected ')' after 'for' header");

    const body = this.parseStatement() ?? { type: 'Block', statements: [], line: tok.line };
    return { type: 'ForStmt', init, condition, update, body, line: tok.line };
  }

  private parseSwitch(asExpr = false): AstNode {
    const tok = this.advance()!; // switch
    this.counts.control_flow_statements += 1;
    if (!asExpr) this.counts.total_statements += 1;
    this.constructs.add('Switch Statements');

    this.expect('(', "Expected '(' after 'switch'");
    const discriminant = this.parseExpr();
    this.expect(')', "Expected ')' after switch expression");
    this.expect('{', "Expected '{' for switch body");

    const cases: Array<{ test: AstNode | null; tests?: AstNode[]; statements: AstNode[]; arrow?: boolean; line: number }> = [];
    const parseArrowArm = (): AstNode[] => {
      if (this.check('{')) {
        const blk = this.parseBlock();
        return [blk];
      }
      if (this.check('throw')) {
        const s = this.parseStatement();
        return s ? (Array.isArray(s) ? s : [s]) : [];
      }
      const expr = this.parseExpr();
      this.expect(';', "Expected ';' after switch arrow arm");
      if (asExpr) {
        return [{ type: 'YieldStmt', value: expr, line: expr.line }];
      }
      return [{ type: 'ExprStmt', expression: expr, line: expr.line }];
    };

    while (!this.isAtEnd() && !this.check('}')) {
      if (this.match('case')) {
        const cLine = this.prev()!.line;
        const tests: AstNode[] = [];
        this.inSwitchCaseLabel = true;
        try {
          if (this.language === 'java') {
            do {
              tests.push(this.parseAssignExpr());
            } while (this.match(','));
          } else {
            tests.push(this.parseExpr());
          }
        } finally {
          this.inSwitchCaseLabel = false;
        }
        const test = tests[0] ?? null;
        if (this.language === 'java' && this.match('->')) {
          const stmts = parseArrowArm();
          cases.push({ test, tests, statements: stmts, arrow: true, line: cLine });
        } else {
          this.expect(':', "Expected ':' after case label");
          const stmts: AstNode[] = [];
          while (!this.isAtEnd() && !this.check('case') && !this.check('default') && !this.check('}')) {
            const s = this.parseStatement();
            if (s) {
              if (Array.isArray(s)) stmts.push(...s);
              else stmts.push(s);
            }
          }
          cases.push({ test, tests, statements: stmts, line: cLine });
        }
      } else if (this.match('default')) {
        const cLine = this.prev()!.line;
        if (this.language === 'java' && this.match('->')) {
          const stmts = parseArrowArm();
          cases.push({ test: null, tests: [], statements: stmts, arrow: true, line: cLine });
        } else {
          this.expect(':', "Expected ':' after default label");
          const stmts: AstNode[] = [];
          while (!this.isAtEnd() && !this.check('case') && !this.check('default') && !this.check('}')) {
            const s = this.parseStatement();
            if (s) {
              if (Array.isArray(s)) stmts.push(...s);
              else stmts.push(s);
            }
          }
          cases.push({ test: null, tests: [], statements: stmts, line: cLine });
        }
      } else {
        const bad = this.advance();
        this.addError(bad, `Unexpected token '${bad?.lexeme}' inside switch block (expected 'case' or 'default')`);
      }
    }
    this.expect('}', "Expected '}' to close switch");
    return { type: 'SwitchStmt', discriminant, cases, is_expr: asExpr, line: tok.line };
  }

  private parseReturn(): AstNode {
    const tok = this.advance()!; // return
    this.counts.total_statements += 1;
    let value: AstNode | null = null;
    if (!this.check(';')) {
      value = this.parseExpr();
    }
    this.expect(';', "Expected ';' after return statement");
    return { type: 'ReturnStmt', value, line: tok.line };
  }

  private parseTryCatch(): AstNode {
    const tok = this.advance()!; // try
    this.constructs.add('Exception Handling');
    this.counts.total_statements += 1;
    const resources: AstNode[] = [];
    if (this.match('(')) {
      // Java try-with-resources: `try (Type res = expr; ...)` or `try (existingVar)`
      while (!this.isAtEnd() && !this.check(')')) {
        if (this.looksLikeDeclarationStart()) {
          const rLine = this.peek()?.line || tok.line;
          const rType = this.parseTypeSpec();
          const rName = this.isIdentToken(this.peek()) ? this.advance()!.lexeme : `res_${resources.length}`;
          let rVal: AstNode | null = null;
          if (this.match('=')) {
            rVal = this.parseAssignExpr();
          }
          resources.push({ type: 'VarDecl', var_type: rType, name: rName, value: rVal, line: rLine });
          this.counts.declarations += 1;
        } else {
          resources.push({ type: 'ExprStmt', expression: this.parseExpr(), line: this.peek()?.line || tok.line });
        }
        if (!this.match(';')) break;
      }
      this.expect(')', "Expected ')' after try-with-resources");
    }
    const tryBlock = this.parseBlock();
    const catches: Array<{ param_type: string; param_name: string; body: AstNode; line: number }> = [];
    while (this.match('catch')) {
      const cLine = this.prev()!.line;
      this.expect('(', "Expected '(' after 'catch'");
      let pType = 'Exception';
      let pName = 'e';
      if (this.check('...')) {
        this.advance();
        pType = '...';
      } else if (!this.check(')')) {
        pType = this.parseTypeSpec();
        // Java multi-catch: `catch (IOException | SQLException e)`
        while (this.language === 'java' && this.match('|')) {
          pType += ` | ${this.parseTypeSpec()}`;
        }
        if (this.isIdentToken(this.peek())) {
          pName = this.advance()!.lexeme;
        }
      }
      this.expect(')', "Expected ')' after catch parameter");
      const cBody = this.parseBlock();
      catches.push({ param_type: pType, param_name: pName, body: cBody, line: cLine });
    }
    let finallyBlock: AstNode | null = null;
    if (this.match('finally')) {
      finallyBlock = this.parseBlock();
    }
    return { type: 'TryStmt', resources, try_block: tryBlock, catches, finally_block: finallyBlock, line: tok.line };
  }

  private parseExpr(): AstNode {
    let expr = this.parseAssignExpr();
    while (this.check(',')) {
      const op = this.advance()!;
      const right = this.parseAssignExpr();
      expr = { type: 'SequenceExpr', left: expr, right, line: op.line };
    }
    return expr;
  }

  private parseAssignExpr(): AstNode {
    return this.parseBinaryExpr(1);
  }

  private parseBinaryExpr(minPrec: number): AstNode {
    let left = this.parseUnaryExpr();

    while (!this.isAtEnd()) {
      const opTok = this.peek();
      if (!opTok) break;
      const op = opTok.lexeme;
      const prec = EXPR_OP_PRECEDENCE[op];
      if (prec === undefined || prec < minPrec) break;

      this.advance();

      if (op === '?') {
        this.constructs.add('Ternary Operator');
        const trueExpr = this.parseExpr();
        this.expect(':', "Expected ':' in ternary expression");
        const falseExpr = this.parseBinaryExpr(2);
        left = { type: 'TernaryExpr', condition: left, true_expr: trueExpr, false_expr: falseExpr, line: opTok.line };
        continue;
      }

      if (['&', '|', '^', '<<', '>>', '>>>', '&=', '|=', '^=', '<<=', '>>='].includes(op)) {
        // Distinguish bitshift vs C++ stream I/O conservatively when identifier isn't cout/cin/cerr
        if (op !== '<<' && op !== '>>') {
          this.constructs.add('Bitwise Operations');
        }
      }

      const nextMinPrec = ASSIGNMENT_OPS.has(op) ? prec : prec + 1;
      const right = this.parseBinaryExpr(nextMinPrec);

      // Java pattern matching instanceof: `obj instanceof String s`
      let patternVar: string | null = null;
      let patternType: string | null = null;
      if (this.language === 'java' && op === 'instanceof') {
        if (this.isIdentToken(this.peek())) {
          patternVar = this.advance()!.lexeme;
          if (right.type === 'Identifier') patternType = String(right.name || 'Object');
          else if (right.type === 'MemberAccess') patternType = String(right.member || 'Object');
        }
      }

      if (ASSIGNMENT_OPS.has(op)) {
        left = { type: 'Assignment', op, target: left, value: right, line: opTok.line };
      } else {
        left = { type: 'BinaryOp', op, left, right, pattern_var: patternVar, pattern_type: patternType, line: opTok.line };
      }
    }

    return left;
  }

  private parseUnaryExpr(): AstNode {
    const t = this.peek();
    if (!t) {
      this.addError(null, 'Unexpected end of input in expression');
      return { type: 'Literal', value: 0, literal_type: 'int', line: 1 };
    }

    // sizeof(...) / alignof(...)
    if (t.lexeme === 'sizeof' || t.lexeme === 'alignof') {
      this.advance();
      if (this.check('(')) {
        this.skipBalanced('(', ')');
      } else {
        this.parseUnaryExpr();
      }
      return { type: 'SizeofExpr', line: t.line };
    }

    // C++ casts: static_cast<T>(expr), dynamic_cast<T>(expr), reinterpret_cast<T>(expr), const_cast<T>(expr)
    if (
      this.language === 'cpp' &&
      ['static_cast', 'dynamic_cast', 'reinterpret_cast', 'const_cast'].includes(t.lexeme) &&
      this.peek(1)?.lexeme === '<'
    ) {
      this.advance();
      this.skipTemplateArgs();
      this.expect('(', 'Expected ( after cast target type');
      const inner = this.parseExpr();
      this.expect(')', 'Expected ) after cast expression');
      return { type: 'CastExpr', expr: inner, line: t.line };
    }

    // C-style cast `(Type)expr` vs parenthesized expression `(expr)`
    if (t.lexeme === '(' && this.looksLikeCast()) {
      this.advance(); // (
      const targetType = this.parseTypeSpec();
      this.expect(')', "Expected ')' after cast type");
      const operand = this.parseUnaryExpr();
      return { type: 'CastExpr', target_type: targetType, expr: operand, line: t.line };
    }

    if (['++', '--', '+', '-', '!', '~', '*', '&'].includes(t.lexeme)) {
      this.advance();
      if (t.lexeme === '*' || t.lexeme === '&') this.constructs.add('Pointers');
      if (t.lexeme === '~') this.constructs.add('Bitwise Operations');
      const operand = this.parseUnaryExpr();
      return { type: 'UnaryOp', op: t.lexeme, operand, prefix: true, line: t.line };
    }

    return this.parsePostfixExpr();
  }

  private looksLikeCast(): boolean {
    let i = this.pos + 1;
    if (i >= this.tokens.length) return false;
    if (this.tokens[i].lexeme === 'struct' || this.tokens[i].lexeme === 'union' || this.tokens[i].lexeme === 'enum') {
      return true;
    }
    while (i < this.tokens.length && this.isModifier(this.tokens[i].lexeme)) i += 1;
    if (i >= this.tokens.length) return false;
    const tk = this.tokens[i];
    if (!this.isBuiltinTypeKeyword(tk.lexeme) && !this.knownTypes.has(tk.lexeme)) return false;
    i += 1;
    while (i < this.tokens.length && (this.tokens[i].lexeme === '*' || this.tokens[i].lexeme === '&' || this.isModifier(this.tokens[i].lexeme) || this.tokens[i].lexeme === '[' || this.tokens[i].lexeme === ']')) {
      i += 1;
    }
    if (i >= this.tokens.length || this.tokens[i].lexeme !== ')') return false;
    const afterClose = this.tokens[i + 1];
    if (!afterClose) return false;
    // In C/C++/Java, `(Type)` followed by binary op / `;` / `)` is a paren expr; followed by operand/prefix op is a cast
    return (
      afterClose.token_type === 'IDENTIFIER' ||
      afterClose.token_type === 'INTEGER' ||
      afterClose.token_type === 'FLOAT' ||
      afterClose.token_type === 'CHAR' ||
      afterClose.token_type === 'STRING' ||
      afterClose.lexeme === '(' ||
      afterClose.lexeme === '-' ||
      afterClose.lexeme === '+' ||
      afterClose.lexeme === '!' ||
      afterClose.lexeme === '~' ||
      afterClose.lexeme === '*' ||
      afterClose.lexeme === '&'
    );
  }

  private parsePostfixExpr(): AstNode {
    let expr = this.parsePrimaryExpr();

    while (!this.isAtEnd()) {
      const t = this.peek();
      if (!t) break;

      if (t.lexeme === '(') {
        this.advance();
        const args: AstNode[] = [];
        if (!this.check(')')) {
          do {
            if (this.check(')')) {
              this.addError(this.peek(), "Expected argument expression after ','");
              break;
            }
            args.push(this.parseAssignExpr());
          } while (this.match(','));
        }
        this.expect(')', "Expected ')' after function arguments");
        const formatCallee = (node: AstNode): string => {
          if (typeof node.name === 'string') return node.name;
          if (typeof node.member === 'string' && node.object && typeof node.object === 'object') {
            const sep = node.type === 'PtrMemberAccess' ? '->' : '.';
            return `${formatCallee(node.object as AstNode)}${sep}${node.member}`;
          }
          return typeof node.member === 'string' ? node.member : 'call';
        };
        const calleeName = formatCallee(expr);
        expr = { type: 'CallExpr', callee: calleeName, target: expr, args, line: t.line };
        continue;
      }

      if (t.lexeme === '[') {
        if (this.language === 'java' && this.peek(1)?.lexeme === ']' && (this.peek(2)?.lexeme === '::' || this.peek(2)?.lexeme === '[')) {
          this.advance();
          this.advance();
          this.constructs.add('Arrays');
          continue;
        }
        this.advance();
        this.constructs.add('Arrays');
        const index = this.parseExpr();
        this.expect(']', "Expected ']' after array index");
        expr = { type: 'ArrayAccess', array: expr, index, line: t.line };
        continue;
      }

      if (t.lexeme === '.' || (this.language !== 'java' && t.lexeme === '->') || t.lexeme === '::') {
        this.advance();
        if (t.lexeme === '->') this.constructs.add('Pointers');
        if (this.language === 'java' && t.lexeme === '::') {
          if (this.check('<') && this.looksLikeTemplateArgs(this.pos)) {
            this.skipTemplateArgs();
          }
          const memberTok = this.peek();
          const memberName = memberTok ? this.advance()!.lexeme : 'ref';
          expr = { type: 'MethodRefExpr', target: expr, member: memberName, line: t.line };
          continue;
        }
        if (this.language === 'java' && t.lexeme === '.' && this.check('new')) {
          expr = this.parseNewExpr(expr);
          continue;
        }
        if (this.language === 'java' && t.lexeme === '.' && this.check('<') && this.looksLikeTemplateArgs(this.pos)) {
          this.skipTemplateArgs();
          this.constructs.add('Generics');
        }
        const memberTok = this.peek();
        const memberName = memberTok ? this.advance()!.lexeme : '';
        if (t.lexeme === '::' && expr.type === 'Identifier') {
          expr = { type: 'Identifier', name: `${String(expr.name)}::${memberName}`, line: t.line };
        } else {
          expr = {
            type: t.lexeme === '->' ? 'PtrMemberAccess' : 'MemberAccess',
            object: expr,
            member: memberName,
            line: t.line,
          };
        }
        continue;
      }

      if (t.lexeme === '++' || t.lexeme === '--') {
        this.advance();
        expr = { type: 'UnaryOp', op: t.lexeme, operand: expr, prefix: false, line: t.line };
        continue;
      }

      // C++ template method/function call e.g. `func<int>(x)`
      if (this.language === 'cpp' && t.lexeme === '<' && this.looksLikeTemplateArgs(this.pos)) {
        const save = this.pos;
        const tpl = this.skipTemplateArgs();
        if (tpl && this.check('(')) {
          this.constructs.add('Templates / STL');
          continue;
        }
        this.pos = save;
      }

      break;
    }

    return expr;
  }

  private parseNewExpr(qualifier?: AstNode): AstNode {
    const t = this.advance()!; // new
    this.constructs.add(this.language === 'cpp' ? 'Dynamic Memory (new/delete)' : 'Object Instantiation');
    const allocType = this.parseTypeSpec();
    const dims: AstNode[] = [];
    const args: AstNode[] = [];
    let hadBrackets = allocType.includes('[]');
    while (this.check('[')) {
      hadBrackets = true;
      this.advance();
      if (!this.check(']')) dims.push(this.parseExpr());
      this.expect(']', "Expected ']' in array allocation");
      this.constructs.add('Arrays');
    }
    if (this.check('(')) {
      this.advance();
      if (!this.check(')')) {
        do {
          if (this.check(')')) {
            this.addError(this.peek(), "Expected argument expression after ','");
            break;
          }
          args.push(this.parseAssignExpr());
        } while (this.match(','));
      }
      this.expect(')', "Expected ')' after constructor arguments");
    }
    let initializer: AstNode | null = null;
    const anonymousMembers: AstNode[] = [];
    if (this.check('{')) {
      if (hadBrackets || dims.length > 0) {
        initializer = this.parseInitializerList();
      } else {
        // Anonymous class body e.g. `new Comparator<Integer>() { public int compare(...) { ... } }`
        this.advance(); // {
        const cleanName = allocType.replace(/<.*>/g, '').trim() || 'Anonymous';
        while (!this.isAtEnd() && !this.check('}')) {
          const sp = this.pos;
          if (this.language === 'java' && this.check('{')) {
            anonymousMembers.push(this.parseBlock());
            continue;
          }
          const m = this.parseClassMember(cleanName);
          if (m) {
            if (Array.isArray(m)) anonymousMembers.push(...m);
            else anonymousMembers.push(m);
          }
          if (this.pos === sp) this.advance();
        }
        this.expect('}', "Expected '}' to close anonymous class body");
      }
    }
    return {
      type: 'NewExpr',
      alloc_type: allocType,
      qualifier: qualifier ?? null,
      args,
      dimensions: dims,
      initializer,
      anonymous_members: anonymousMembers,
      line: t.line,
    };
  }

  private parsePrimaryExpr(): AstNode {
    const t = this.peek();
    if (!t) {
      this.addError(null, 'Expected expression');
      return { type: 'Literal', value: 0, literal_type: 'int', line: 1 };
    }

    // Java switch expression: `int x = switch (day) { case 1 -> 10; default -> 20; };`
    if (this.language === 'java' && t.lexeme === 'switch' && this.peek(1)?.lexeme === '(') {
      return this.parseSwitch(true);
    }

    // C++ / Java `new Type(...)` or `new Type[n]` (in primary so postfix chaining like `new Item().weight()` works)
    if ((this.language === 'cpp' || this.language === 'java') && t.lexeme === 'new') {
      return this.parseNewExpr();
    }

    // C++ lambda `[captures](params) { body }`
    if (this.language === 'cpp' && t.lexeme === '[' && this.looksLikeCppLambda()) {
      this.constructs.add('Lambda Expressions');
      this.skipBalanced('[', ']');
      const params: Array<{ name: string; param_type: string; line: number }> = [];
      if (this.check('(')) {
        this.advance();
        while (!this.isAtEnd() && !this.check(')')) {
          const pLine = this.peek()?.line || t.line;
          const pType = this.parseTypeSpec();
          const pName = this.peek()?.token_type === 'IDENTIFIER' ? this.advance()!.lexeme : `p_${params.length}`;
          params.push({ name: pName, param_type: pType, line: pLine });
          if (!this.match(',')) break;
        }
        this.expect(')', "Expected ')' after lambda parameters");
      }
      if (this.check('mutable')) this.advance();
      if (this.check('->')) {
        this.advance();
        this.parseTypeSpec();
      }
      const body = this.check('{') ? this.parseBlock() : { type: 'Block', statements: [], line: t.line };
      return { type: 'LambdaExpr', params, body, line: t.line };
    }

    // Java lambda `(a, b) -> expr` or `x -> expr`
    if (
      this.language === 'java' &&
      !this.inSwitchCaseLabel &&
      ((t.lexeme === '(' && this.looksLikeJavaLambda()) || (t.token_type === 'IDENTIFIER' && this.peek(1)?.lexeme === '->'))
    ) {
      this.constructs.add('Lambda Expressions');
      const params: Array<{ name: string; param_type: string; line: number }> = [];
      if (this.check('(')) {
        this.advance();
        while (!this.isAtEnd() && !this.check(')')) {
          const pLine = this.peek()?.line || t.line;
          if (this.peek()?.token_type === 'IDENTIFIER' && (this.peek(1)?.lexeme === ',' || this.peek(1)?.lexeme === ')')) {
            params.push({ name: this.advance()!.lexeme, param_type: 'var', line: pLine });
          } else {
            const pType = this.parseTypeSpec();
            const pName = this.peek()?.token_type === 'IDENTIFIER' ? this.advance()!.lexeme : `p_${params.length}`;
            params.push({ name: pName, param_type: pType, line: pLine });
          }
          if (!this.match(',')) break;
        }
        this.expect(')', "Expected ')' after lambda parameters");
      } else {
        params.push({ name: this.advance()!.lexeme, param_type: 'var', line: t.line });
      }
      this.expect('->', "Expected '->' in lambda expression");
      const body = this.check('{') ? this.parseBlock() : this.parseAssignExpr();
      return { type: 'LambdaExpr', params, body, line: t.line };
    }

    if (t.lexeme === '(') {
      this.advance();
      const expr = this.parseExpr();
      this.expect(')', "Expected ')'");
      return expr;
    }

    if (t.lexeme === '{') {
      return this.parseInitializerList();
    }

    if (t.token_type === 'INTEGER') {
      this.advance();
      return { type: 'Literal', value: parseIntLit(t.lexeme), literal_type: 'int', line: t.line };
    }
    if (t.token_type === 'FLOAT') {
      this.advance();
      return { type: 'Literal', value: parseFloatLit(t.lexeme), literal_type: 'float', line: t.line };
    }
    if (t.token_type === 'STRING') {
      this.advance();
      this.constructs.add('Strings');
      // Adjacent C/C++ string literal concatenation `"a" "b"`
      let val = t.lexeme;
      while (this.peek()?.token_type === 'STRING') {
        val += this.advance()!.lexeme;
      }
      return { type: 'Literal', value: val, literal_type: 'string', line: t.line };
    }
    if (t.token_type === 'CHAR') {
      this.advance();
      return { type: 'Literal', value: t.lexeme, literal_type: 'char', line: t.line };
    }
    if (t.lexeme === 'true' || t.lexeme === 'false') {
      this.advance();
      return { type: 'Literal', value: t.lexeme === 'true', literal_type: 'bool', line: t.line };
    }
    if (t.lexeme === 'NULL' || t.lexeme === 'nullptr' || t.lexeme === 'null') {
      this.advance();
      return { type: 'Literal', value: 0, literal_type: 'null', line: t.line };
    }
    if (t.lexeme === 'this' || t.lexeme === 'super') {
      this.advance();
      return { type: 'Identifier', name: t.lexeme, line: t.line };
    }
    if (this.isIdentToken(t) || this.isBuiltinTypeKeyword(t.lexeme)) {
      this.advance();
      return { type: 'Identifier', name: t.lexeme, line: t.line };
    }

    this.addError(t, `Unexpected token '${t.lexeme}' in expression`);
    this.advance();
    return { type: 'Literal', value: 0, literal_type: 'int', line: t.line };
  }

  private looksLikeCppLambda(): boolean {
    let i = this.pos;
    if (this.tokens[i]?.lexeme !== '[') return false;
    let d = 1;
    i += 1;
    while (i < this.tokens.length && d > 0) {
      if (this.tokens[i].lexeme === '[') d += 1;
      else if (this.tokens[i].lexeme === ']') d -= 1;
      i += 1;
    }
    const next = this.tokens[i]?.lexeme;
    return next === '(' || next === '{' || next === 'mutable' || next === '->';
  }

  private looksLikeJavaLambda(): boolean {
    let i = this.pos;
    if (this.tokens[i]?.lexeme !== '(') return false;
    let d = 1;
    i += 1;
    while (i < this.tokens.length && d > 0) {
      if (this.tokens[i].lexeme === '(') d += 1;
      else if (this.tokens[i].lexeme === ')') d -= 1;
      i += 1;
    }
    return this.tokens[i]?.lexeme === '->';
  }
}

interface GccJsonLocationPoint {
  line?: number;
  column?: number;
  'display-column'?: number;
}

interface GccJsonLocation {
  caret?: GccJsonLocationPoint;
  start?: GccJsonLocationPoint;
  finish?: GccJsonLocationPoint;
}

interface GccJsonDiag {
  kind?: string;
  message?: string;
  option?: string;
  locations?: GccJsonLocation[];
  fixits?: Array<{ string?: string; start?: GccJsonLocationPoint; next?: GccJsonLocationPoint }>;
  children?: GccJsonDiag[];
}

interface GccFrontendResult {
  available: boolean;
  exitCode: number;
  syntaxDiagnostics: CompilerDiagnostic[];
  semanticDiagnostics: CompilerDiagnostic[];
  allErrors: CompilerDiagnostic[];
  allWarnings: CompilerDiagnostic[];
}

function isGccSyntaxMessage(message: string): boolean {
  const m = message.toLowerCase();
  return (
    m.startsWith('expected ') ||
    m.includes('expected declaration') ||
    m.includes('expected expression') ||
    m.includes('expected identifier') ||
    m.includes('expected statement') ||
    m.includes("expected ';'") ||
    m.includes("expected ')'") ||
    m.includes("expected '}'") ||
    m.includes("expected ']'") ||
    m.includes("expected '('") ||
    m.includes("expected '{'") ||
    m.startsWith('stray ') ||
    m.includes('unterminated comment') ||
    m.includes('missing terminating ') ||
    m.includes('empty character constant') ||
    m.includes("before '}' token") ||
    m.includes("before ')' token") ||
    m.includes("before ';' token") ||
    m.includes('at end of input')
  );
}

function extractGccNotesAndFix(diag: GccJsonDiag): { notes: string[]; fixHint: string | null } {
  const notes: string[] = [];
  let fixHint: string | null = null;
  if (Array.isArray(diag.fixits) && diag.fixits.length > 0) {
    const f = diag.fixits.find((fx) => typeof fx.string === 'string' && fx.string.trim().length > 0);
    if (f?.string) {
      fixHint = `Suggested change: ${f.string.trim()}`;
    }
  }
  if (Array.isArray(diag.children)) {
    for (const child of diag.children) {
      if (child.message) notes.push(child.message.trim());
      if (!fixHint && Array.isArray(child.fixits)) {
        const cf = child.fixits.find((fx) => typeof fx.string === 'string' && fx.string.trim().length > 0);
        if (cf?.string) {
          fixHint = `Suggested change: ${cf.string.trim()}`;
        }
      }
    }
  }
  return { notes, fixHint };
}

function runGccFrontendCheck(language: 'c' | 'cpp', code: string): GccFrontendResult {
  const tool = language === 'c' ? 'gcc' : 'g++';
  const toolPath = whichTool(tool);
  if (!toolPath) {
    return {
      available: false,
      exitCode: 0,
      syntaxDiagnostics: [],
      semanticDiagnostics: [],
      allErrors: [],
      allWarnings: [],
    };
  }

  const args = [
    '-x',
    language === 'c' ? 'c' : 'c++',
    ...(language === 'cpp' ? ['-std=c++17'] : []),
    '-S',
    '-O1',
    '-fdiagnostics-format=json',
    '-Wall',
    '-Wextra',
    '-o',
    '/dev/null',
    '-',
  ];

  const proc = spawnSync(toolPath, args, {
    input: code,
    encoding: 'utf-8',
    timeout: 15_000,
    env: getSanitizedExecEnv(),
  });

  const stderrText = (proc.stderr || '').trim();
  const syntaxDiagnostics: CompilerDiagnostic[] = [];
  const semanticDiagnostics: CompilerDiagnostic[] = [];
  const allErrors: CompilerDiagnostic[] = [];
  const allWarnings: CompilerDiagnostic[] = [];

  if (!stderrText) {
    return {
      available: true,
      exitCode: proc.status ?? 0,
      syntaxDiagnostics,
      semanticDiagnostics,
      allErrors,
      allWarnings,
    };
  }

  const filename = defaultFilenameForLanguage(language);
  let rawDiags: GccJsonDiag[] = [];
  const jsonStart = stderrText.indexOf('[');
  if (jsonStart >= 0) {
    try {
      rawDiags = JSON.parse(stderrText.slice(jsonStart)) as GccJsonDiag[];
    } catch {
      rawDiags = [];
    }
  }

  const seen = new Set<string>();
  for (const item of rawDiags) {
    const rawKind = (item.kind || '').toLowerCase();
    if (rawKind === 'note') continue;
    const severity = rawKind === 'warning' ? 'warning' : 'error';
    const message = (item.message || '').trim();
    if (!message) continue;

    const loc = Array.isArray(item.locations) ? item.locations[0] : undefined;
    const caret = loc?.caret || loc?.start;
    const finish = loc?.finish;
    const lineNum = typeof caret?.line === 'number' && caret.line >= 1 ? caret.line : null;
    const colNum = typeof caret?.column === 'number' && caret.column >= 1 ? caret.column : null;
    const endLine = typeof finish?.line === 'number' && finish.line >= 1 ? finish.line : lineNum;
    const endCol = typeof finish?.column === 'number' && finish.column >= 1 ? finish.column : colNum;

    const dedupKey = `${severity}:${lineNum}:${colNum}:${message}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    const isSyntax = severity === 'error' && isGccSyntaxMessage(message);
    const phase = isSyntax ? 2 : 3;
    const { notes, fixHint } = extractGccNotesAndFix(item);
    const noteSuffix = notes.length > 0 ? ` (${notes.join('; ')})` : '';
    const diag = buildDiagnostic({
      language,
      phase,
      severity,
      message: item.option ? `${message} [${item.option}]` : message,
      filename,
      line: lineNum,
      column: colNum,
      end_line: endLine,
      end_column: endCol,
      codeText: code,
      explanation: noteSuffix ? `${message}${noteSuffix}` : undefined,
      suggested_fix: fixHint,
      source: `${tool.toUpperCase()} Frontend`,
      code: item.option || null,
    });

    if (isSyntax) syntaxDiagnostics.push(diag);
    else semanticDiagnostics.push(diag);

    if (severity === 'error') allErrors.push(diag);
    else allWarnings.push(diag);
  }

  return {
    available: true,
    exitCode: proc.status ?? 0,
    syntaxDiagnostics,
    semanticDiagnostics,
    allErrors,
    allWarnings,
  };
}

function enrichSyntaxDiagnostic(
  language: LangId,
  code: string,
  filename: string,
  err: SyntaxErrorDetail,
  idx: number,
  source = 'PolyCompile Parser'
): CompilerDiagnostic {
  let expected = err.expected;
  let actual = err.actual;
  const expMatch = err.message.match(/Expected\s+('[^']+'|"[^"]+"|[^\s]+)(?:\s+before\s+('[^']+'))?/i);
  if (expMatch && !expected) {
    expected = expMatch[1];
    if (expMatch[2] && !actual) actual = expMatch[2];
  }
  const extraExp = expected && actual ? `Parser expected ${expected} but encountered ${actual}.` : err.explanation;

  return buildDiagnostic({
    language,
    phase: 2,
    severity: 'error',
    message: err.message,
    filename,
    line: err.line,
    column: err.column,
    codeText: code,
    explanation: extraExp,
    suggested_fix: err.suggested_fix,
    source,
    index: idx + 1,
  });
}

function runSyntaxPhase(
  language: LangId,
  code: string,
  tokens: Token[],
  nativeJava?: JavaNativeAnalysis,
  gccFrontend?: GccFrontendResult
): { phase: PhaseResult; ast: AstProgram; promotedLexicalDiags?: CompilerDiagnostic[] } {
  const parser = new UnifiedParser(language, tokens);
  const { ast, analysis } = parser.parse();
  const langName = language === 'cpp' ? 'C++' : language.toUpperCase();
  const filename =
    language === 'java'
      ? `${extractJavaEntryMeta(code).className}.java`
      : defaultFilenameForLanguage(language);

  const diagnostics: CompilerDiagnostic[] = [];
  const promotedLexicalDiags: CompilerDiagnostic[] = [];

  if (language === 'java' && nativeJava?.available) {
    if (!nativeJava.parseOk) {
      for (const jd of nativeJava.diagnostics.filter((d) => d.stage === 'parse' && d.kind === 'error')) {
        if (jd.code && LEXICAL_JAVAC_CODES.has(jd.code)) {
          promotedLexicalDiags.push(
            buildDiagnostic({
              language: 'java',
              phase: 1,
              severity: 'error',
              message: jd.message,
              filename,
              line: jd.line,
              column: jd.column,
              codeText: code,
              source: 'javac Parse/Lexer',
              code: jd.code,
            })
          );
          continue;
        }
        diagnostics.push(
          buildDiagnostic({
            language: 'java',
            phase: 2,
            severity: 'error',
            message: jd.message,
            filename,
            line: jd.line,
            column: jd.column,
            codeText: code,
            source: 'javac Parser',
            code: jd.code,
            index: diagnostics.length + 1,
          })
        );
      }
      // Keep AST/syntax_errors aligned with real javac parse errors
      analysis.syntax_errors = diagnostics.map((d) => ({
        line: d.line ?? 1,
        column: d.column ?? 1,
        message: d.message,
      }));
      analysis.status = diagnostics.length === 0 ? 'valid' : 'invalid';
    } else {
      // javac.parse() succeeded cleanly; respect delimiter balance only if unbalanced, otherwise clear parser quirks
      const delimiterCheck = analysis.validations.find((v) => v.check.startsWith('Balanced Delimiters'));
      if (delimiterCheck && delimiterCheck.passed) {
        analysis.syntax_errors = [];
        analysis.status = 'valid';
      } else {
        analysis.syntax_errors.forEach((e, idx) => {
          diagnostics.push(enrichSyntaxDiagnostic(language, code, filename, e, idx));
        });
      }
    }
  } else {
    // C / C++: merge UnifiedParser diagnostics + any GCC syntax diagnostics caught by GCC parser
    if (gccFrontend?.available && gccFrontend.syntaxDiagnostics.length > 0) {
      const seenLine = new Set(analysis.syntax_errors.map((e) => `${e.line}:${e.message}`));
      for (const gd of gccFrontend.syntaxDiagnostics) {
        if (!seenLine.has(`${gd.line ?? 0}:${gd.message}`)) {
          diagnostics.push(gd);
          analysis.syntax_errors.push({
            line: gd.line ?? 1,
            column: gd.column ?? 1,
            message: gd.message,
          });
        }
      }
    }
    for (let i = 0; i < analysis.syntax_errors.length; i += 1) {
      const e = analysis.syntax_errors[i];
      if (!diagnostics.some((d) => d.line === e.line && d.message === e.message)) {
        diagnostics.push(enrichSyntaxDiagnostic(language, code, filename, e, i));
      }
    }
    if (gccFrontend?.available && gccFrontend.exitCode === 0) {
      // GCC compiled C/C++ with 0 errors -> clear any JS heuristic parser quirk
      const delimiterCheck = analysis.validations.find((v) => v.check.startsWith('Balanced Delimiters'));
      if (delimiterCheck && delimiterCheck.passed) {
        analysis.syntax_errors = [];
        diagnostics.length = 0;
      }
    }
    analysis.status = diagnostics.length === 0 && analysis.syntax_errors.length === 0 ? 'valid' : 'invalid';
  }

  const numbered = numberDiagnostics(diagnostics);
  const errorMsgs = numbered.map(formatDiagnosticLine);
  const isValid = numbered.length === 0;

  return {
    ast,
    promotedLexicalDiags,
    phase: {
      phase_number: 2,
      phase_name: 'Syntax Analysis',
      status: isValid ? 'PASSED' : 'FAILED',
      executed: true,
      success: isValid,
      description: isValid
        ? `Validated ${langName} grammar across ${code.split(/\r?\n/).length} lines (${analysis.summary.functions} function/method(s), ${analysis.summary.total_statements} statement(s))`
        : `Detected ${numbered.length} syntax error(s) in ${langName} source`,
      result: analysis,
      explanation: '',
      errors: errorMsgs,
      warnings: [],
      diagnostics: numbered,
    },
  };
}

// ============================================================================
// SECTION 3: PHASE 3 SEMANTIC ANALYSIS (C, C++, JAVA)
// ============================================================================

const C_BUILTINS = new Set([
  'printf', 'scanf', 'fprintf', 'fscanf', 'sprintf', 'sscanf', 'snprintf', 'vprintf',
  'puts', 'putchar', 'getchar', 'gets', 'fgets', 'fputs', 'fgetc', 'fputc',
  'fopen', 'fclose', 'fread', 'fwrite', 'fseek', 'ftell', 'rewind', 'feof', 'ferror', 'fflush',
  'malloc', 'calloc', 'realloc', 'free', 'abort', 'exit', 'atexit', 'system', 'getenv',
  'atoi', 'atol', 'atoll', 'atof', 'strtol', 'strtoll', 'strtod', 'rand', 'srand',
  'qsort', 'bsearch', 'abs', 'labs', 'llabs', 'div', 'ldiv',
  'strlen', 'strcpy', 'strncpy', 'strcat', 'strncat', 'strcmp', 'strncmp', 'strchr',
  'strrchr', 'strstr', 'strtok', 'strdup', 'memcpy', 'memmove', 'memset', 'memcmp',
  'isalpha', 'isdigit', 'isalnum', 'islower', 'isupper', 'tolower', 'toupper', 'isspace', 'ispunct',
  'sqrt', 'cbrt', 'pow', 'exp', 'log', 'log2', 'log10', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2',
  'ceil', 'floor', 'round', 'fabs', 'fmod', 'hypot', 'isnan', 'isinf',
  'time', 'clock', 'difftime', 'mktime', 'assert', 'errno', 'perror', 'strerror',
  'NULL', 'EOF', 'stdin', 'stdout', 'stderr', 'true', 'false',
  'INT_MAX', 'INT_MIN', 'UINT_MAX', 'LONG_MAX', 'LONG_MIN', 'LLONG_MAX', 'LLONG_MIN',
  'SHRT_MAX', 'SHRT_MIN', 'CHAR_MAX', 'CHAR_MIN', 'FLT_MAX', 'DBL_MAX', 'SIZE_MAX',
  'SEEK_SET', 'SEEK_CUR', 'SEEK_END', 'EXIT_SUCCESS', 'EXIT_FAILURE', 'RAND_MAX', 'M_PI',
]);

const CPP_BUILTINS = new Set([
  ...C_BUILTINS,
  'std', 'cout', 'cin', 'cerr', 'clog', 'wcout', 'wcin', 'endl', 'flush', 'ws',
  'string', 'wstring', 'string_view', 'vector', 'array', 'deque', 'list', 'forward_list',
  'set', 'multiset', 'unordered_set', 'map', 'multimap', 'unordered_map',
  'stack', 'queue', 'priority_queue', 'pair', 'tuple', 'bitset', 'optional', 'variant', 'any',
  'make_pair', 'make_tuple', 'tie', 'get', 'swap', 'min', 'max', 'minmax', 'clamp',
  'sort', 'stable_sort', 'partial_sort', 'nth_element', 'reverse', 'rotate', 'unique',
  'lower_bound', 'upper_bound', 'binary_search', 'equal_range', 'find', 'find_if',
  'count', 'count_if', 'accumulate', 'fill', 'fill_n', 'copy', 'transform', 'for_each',
  'next_permutation', 'prev_permutation', 'gcd', 'lcm', 'iota', 'merge',
  'stoi', 'stol', 'stoll', 'stoul', 'stoull', 'stof', 'stod', 'to_string', 'getline',
  'ifstream', 'ofstream', 'fstream', 'stringstream', 'istringstream', 'ostringstream',
  'shared_ptr', 'unique_ptr', 'weak_ptr', 'make_shared', 'make_unique', 'move', 'forward',
  'ios', 'ios_base', 'fixed', 'setprecision', 'setw', 'setfill', 'left', 'right', 'boolalpha',
  'numeric_limits', 'greater', 'less', 'function', 'exception', 'runtime_error', 'logic_error',
  'nullptr', 'npos', 'this', 'auto', 'size_t',
]);

const JAVA_BUILTINS = new Set([
  'System', 'Math', 'StrictMath', 'Arrays', 'Collections', 'Objects', 'String', 'StringBuilder', 'StringBuffer',
  'Integer', 'Long', 'Double', 'Float', 'Boolean', 'Character', 'Byte', 'Short', 'Number', 'Object', 'Void',
  'Scanner', 'BufferedReader', 'BufferedWriter', 'InputStreamReader', 'OutputStreamWriter',
  'PrintWriter', 'StringTokenizer', 'File', 'FileReader', 'FileWriter', 'Files', 'Paths', 'Path',
  'List', 'ArrayList', 'LinkedList', 'Vector', 'Stack', 'Queue', 'Deque', 'ArrayDeque', 'PriorityQueue',
  'Set', 'HashSet', 'LinkedHashSet', 'TreeSet', 'Map', 'HashMap', 'LinkedHashMap', 'TreeMap',
  'Comparator', 'Comparable', 'Iterator', 'Iterable', 'Optional', 'Stream', 'Collectors', 'IntStream',
  'Thread', 'ThreadLocal', 'Runnable', 'Runtime', 'Process', 'CharSequence', 'AutoCloseable', 'Cloneable',
  'Exception', 'RuntimeException', 'IOException', 'IllegalArgumentException', 'IllegalStateException',
  'UnsupportedOperationException', 'NumberFormatException', 'IndexOutOfBoundsException',
  'ArrayIndexOutOfBoundsException', 'StringIndexOutOfBoundsException', 'ClassCastException',
  'NullPointerException', 'ArithmeticException', 'SecurityException', 'ClassNotFoundException',
  'InterruptedException', 'Throwable', 'Error', 'AssertionError', 'StackTraceElement',
  'Class', 'Enum', 'Record', 'BigInteger', 'BigDecimal', 'Random', 'Pattern', 'Matcher',
  'Override', 'SuppressWarnings', 'FunctionalInterface', 'Deprecated', 'SafeVarargs',
  'out', 'err', 'in', 'this', 'super', 'null', 'true', 'false', 'length', 'args',
]);

const JAVA_PACKAGE_ROOTS = new Set(['java', 'javax', 'jakarta', 'jdk', 'sun', 'org', 'com', 'net', 'io']);

interface ScopeFrame {
  name: string;
  symbols: Map<string, SymbolEntry>;
}

class UnifiedSemanticAnalyzer {
  private language: LangId;
  private builtins: Set<string>;
  private scopes: ScopeFrame[] = [];
  private totalScopes = 0;
  private allSymbols: SymbolEntry[] = [];
  private errors: string[] = [];
  private checksPassed: string[] = [];
  private functions = new Map<string, { returnType: string; paramCount: number; variadic: boolean }>();
  private javaClassMethods = new Map<
    string,
    Map<string, Array<{ returnType: string; params: Array<{ name: string; param_type: string; is_varargs?: boolean }>; variadic: boolean }>>
  >();
  private currentReturnType: string | null = null;
  private currentFunctionName = '';
  private currentIsConstructor = false;
  private loopDepth = 0;
  private switchDepth = 0;
  private labelsDeclared = new Set<string>();
  private gotosUsed: Array<{ label: string; line: number }> = [];
  private classBases = new Map<string, string[]>();
  private classMembers = new Map<string, Map<string, SymbolEntry>>();
  private classStack: string[] = [];
  private inferredVarKinds = new Map<SymbolEntry, 'string' | 'bool' | 'numeric'>();
  private immutableSymbols = new Set<SymbolEntry>();
  private importedJavaNames = new Set<string>();
  private hasJavaWildcardPackageImport = false;
  private hasJavaWildcardStaticImport = false;

  constructor(language: LangId) {
    this.language = language;
    this.builtins =
      language === 'c' ? C_BUILTINS : language === 'cpp' ? CPP_BUILTINS : JAVA_BUILTINS;
  }

  private pushScope(name: string) {
    this.scopes.push({ name, symbols: new Map() });
    this.totalScopes += 1;
  }

  private popScope() {
    if (this.scopes.length > 1) this.scopes.pop();
  }

  private currentScope(): ScopeFrame {
    return this.scopes[this.scopes.length - 1];
  }

  private declareSymbol(name: string, type: string, line: number, allowShadowOrDuplicate = false): SymbolEntry | null {
    if (!name || name === 'anonymous') return null;
    const scope = this.currentScope();
    const existing = scope.symbols.get(name);
    if (existing) {
      if (!allowShadowOrDuplicate && scope.name !== 'global') {
        this.errors.push(
          `Line ${line}: Redeclaration of '${name}' in scope '${scope.name}' (previously declared at line ${existing.declared_at})`
        );
      }
      return existing;
    }
    const entry: SymbolEntry = {
      name,
      type,
      scope: scope.name,
      declared_at: line,
      used_at: [],
    };
    scope.symbols.set(name, entry);
    this.allSymbols.push(entry);
    return entry;
  }

  private lookup(name: string): SymbolEntry | null {
    for (let i = this.scopes.length - 1; i >= 0; i -= 1) {
      const hit = this.scopes[i].symbols.get(name);
      if (hit) return hit;
    }
    return null;
  }

  private lookupInClassHierarchy(className: string, memberName: string, visited = new Set<string>()): SymbolEntry | null {
    if (!className || visited.has(className)) return null;
    visited.add(className);
    const members = this.classMembers.get(className);
    const direct = members?.get(memberName);
    if (direct) return direct;
    const bases = this.classBases.get(className) || [];
    for (const base of bases) {
      const hit = this.lookupInClassHierarchy(base, memberName, visited);
      if (hit) return hit;
    }
    return null;
  }

  private lookupEnclosingClassMember(memberName: string): SymbolEntry | null {
    for (let i = this.classStack.length - 1; i >= 0; i -= 1) {
      const hit = this.lookupInClassHierarchy(this.classStack[i], memberName);
      if (hit) return hit;
    }
    return null;
  }

  private recordUse(rawName: string, line: number, allowExternal = false) {
    if (!rawName) return;
    const baseName = rawName.includes('::') ? rawName.split('::').pop() || rawName : rawName;
    const sym =
      this.lookup(rawName) ||
      this.lookup(baseName) ||
      this.lookupEnclosingClassMember(rawName) ||
      this.lookupEnclosingClassMember(baseName);
    if (sym) {
      if (!sym.used_at.includes(line)) {
        sym.used_at.push(line);
      }
      return;
    }
    if (
      allowExternal ||
      this.builtins.has(rawName) ||
      this.builtins.has(baseName) ||
      rawName.startsWith('std::') ||
      (this.language === 'java' &&
        (this.importedJavaNames.has(rawName) || this.hasJavaWildcardStaticImport))
    ) {
      return;
    }
    this.errors.push(`Line ${line}: Undeclared identifier '${rawName}'`);
  }

  analyze(ast: AstProgram): PhaseResult {
    this.pushScope('global');

    // Register Java imports (specific classes, static members, wildcard packages/static imports)
    if (this.language === 'java') {
      for (const imp of ast.headers) {
        const isStatic = imp.startsWith('static ');
        const cleaned = isStatic ? imp.slice(7) : imp;
        if (cleaned.endsWith('.*')) {
          if (isStatic) this.hasJavaWildcardStaticImport = true;
          else this.hasJavaWildcardPackageImport = true;
        } else {
          const lastSeg = cleaned.split('.').pop();
          if (lastSeg) this.importedJavaNames.add(lastSeg);
        }
      }
    }

    // Register #define macros and standard namespaces
    for (const m of ast.macros) {
      this.declareSymbol(m.name, 'macro', m.line, true);
    }

    // Pre-pass: register top-level types, enums, typedefs, and function signatures so forward/mutual recursion works
    for (const decl of ast.declarations) {
      this.preregisterTopLevel(decl);
    }

    // Main semantic traversal
    for (const decl of ast.declarations) {
      this.visitNode(decl);
    }

    // Validate goto labels in C/C++
    for (const g of this.gotosUsed) {
      if (!this.labelsDeclared.has(g.label)) {
        this.errors.push(`Line ${g.line}: Label '${g.label}' used in goto is not defined`);
      }
    }

    // Sort usage line numbers cleanly
    for (const sym of this.allSymbols) {
      sym.used_at.sort((a, b) => a - b);
    }

    this.checksPassed.push('Symbol table built');
    if (this.errors.length === 0) {
      this.checksPassed.push('Scope analysis completed');
    }
    this.checksPassed.push(
      `Checked ${this.allSymbols.length} symbol${this.allSymbols.length === 1 ? '' : 's'}`
    );

    const langLabel = this.language === 'cpp' ? 'C++' : this.language.toUpperCase();
    return {
      phase_number: 3,
      phase_name: 'Semantic Analysis',
      status: this.errors.length === 0 ? 'PASSED' : 'FAILED',
      executed: true,
      success: this.errors.length === 0,
      description:
        this.errors.length === 0
          ? `Verified ${langLabel} semantics across ${this.allSymbols.length} symbol(s) with 0 errors`
          : `Detected ${this.errors.length} semantic error(s) across ${this.allSymbols.length} symbol(s)`,
      result: {
        symbol_table: this.allSymbols,
        checks_passed: this.checksPassed,
        scope_count: this.totalScopes,
      },
      explanation: '',
      errors: this.errors,
      warnings: [],
      diagnostics: [],
    };
  }

  private preregisterTopLevel(node: AstNode) {
    const t = String(node.type || '');
    const line = Number(node.line || 1);
    if (t === 'FunctionDecl' || t === 'FunctionPrototype') {
      const name = String(node.name || '');
      const ret = String(node.return_type || 'void');
      const params = Array.isArray(node.params) ? node.params : [];
      const variadic = params.some((p) => String((p as AstNode).param_type) === 'varargs');
      this.functions.set(name, { returnType: ret, paramCount: params.length, variadic });
      this.declareSymbol(name, `function(${ret})`, line, true);
    } else if (t === 'ClassDecl') {
      const name = String(node.name || '');
      const kind = String(node.kind || 'class');
      this.declareSymbol(name, kind, line, true);
      if (Array.isArray(node.bases)) {
        this.classBases.set(name, (node.bases as string[]).map(String));
      }
      if (this.language === 'java') {
        if (!this.javaClassMethods.has(name)) this.javaClassMethods.set(name, new Map());
        const mMap = this.javaClassMethods.get(name)!;
        if (Array.isArray(node.members)) {
          for (const m of node.members as AstNode[]) {
            if ((m.type === 'FunctionDecl' || m.type === 'FunctionPrototype') && !m.is_constructor) {
              const mName = String(m.name || '');
              const ret = String(m.return_type || 'void');
              const params = Array.isArray(m.params)
                ? (m.params as Array<{ name: string; param_type: string; is_varargs?: boolean }>)
                : [];
              const variadic = params.some((p) => Boolean(p.is_varargs) || p.param_type === 'varargs' || p.param_type.endsWith('...'));
              if (!mMap.has(mName)) mMap.set(mName, []);
              mMap.get(mName)!.push({ returnType: ret, params, variadic });
            }
          }
        }
      }
      if (Array.isArray(node.members)) {
        for (const m of node.members as AstNode[]) {
          if (m.type === 'ClassDecl' || m.type === 'EnumDecl') this.preregisterTopLevel(m);
        }
      }
    } else if (t === 'EnumDecl') {
      const name = String(node.name || '');
      if (name !== 'anonymous') this.declareSymbol(name, 'enum', line, true);
      if (Array.isArray(node.enumerators)) {
        for (const e of node.enumerators as string[]) {
          this.declareSymbol(e, 'enum_constant', line, true);
        }
      }
    } else if (t === 'TypedefDecl') {
      this.declareSymbol(String(node.name || ''), 'typedef', line, true);
    } else if (t === 'NamespaceDecl' && Array.isArray(node.body)) {
      for (const inner of node.body as AstNode[]) {
        this.preregisterTopLevel(inner);
      }
    }
  }

  private visitNode(node: AstNode | AstNode[] | null | undefined) {
    if (!node) return;
    if (Array.isArray(node)) {
      for (const item of node) this.visitNode(item);
      return;
    }

    const t = String(node.type || '');
    const line = Number(node.line || 1);

    if (t === 'NamespaceDecl') {
      this.pushScope(`namespace:${String(node.name || '')}`);
      if (Array.isArray(node.body)) {
        for (const inner of node.body as AstNode[]) this.visitNode(inner);
      }
      this.popScope();
      return;
    }

    if (t === 'EnumDecl') {
      const enumName = String(node.name || 'enum');
      if (enumName !== 'anonymous') this.declareSymbol(enumName, 'enum', line, true);
      if (!this.classMembers.has(enumName)) this.classMembers.set(enumName, new Map());
      const memMap = this.classMembers.get(enumName)!;
      if (Array.isArray(node.enumerators)) {
        for (const e of node.enumerators as string[]) {
          const sym = this.declareSymbol(e, 'enum_constant', line, true);
          if (sym) memMap.set(e, sym);
        }
      }
      if (Array.isArray(node.members) && (node.members as AstNode[]).length > 0) {
        this.pushScope(`enum:${enumName}`);
        this.classStack.push(enumName);
        for (const m of node.members as AstNode[]) {
          if (m.type === 'VarDecl') {
            const sym = this.declareSymbol(String(m.name || ''), String(m.var_type || 'var'), Number(m.line || line), true);
            if (sym) memMap.set(sym.name, sym);
          } else if (m.type === 'FunctionDecl' || m.type === 'FunctionPrototype') {
            const sym = this.declareSymbol(String(m.name || ''), `method(${String(m.return_type || 'void')})`, Number(m.line || line), true);
            if (sym) memMap.set(sym.name, sym);
          }
        }
        for (const m of node.members as AstNode[]) {
          this.visitNode(m);
        }
        this.classStack.pop();
        this.popScope();
      }
      return;
    }

    if (t === 'ClassDecl') {
      const clsName = String(node.name || 'class');
      const kind = String(node.kind || 'class');
      this.declareSymbol(clsName, kind, line, true);
      if (Array.isArray(node.bases)) {
        this.classBases.set(clsName, (node.bases as string[]).map(String));
      }
      if (!this.classMembers.has(clsName)) this.classMembers.set(clsName, new Map());
      const memMap = this.classMembers.get(clsName)!;

      this.pushScope(`${kind}:${clsName}`);
      this.classStack.push(clsName);
      if (Array.isArray(node.template_params)) {
        for (const tp of node.template_params as string[]) {
          this.declareSymbol(tp, 'template_param', line, true);
        }
      }
      if (Array.isArray(node.members)) {
        // Pre-declare fields and methods inside class scope so methods can reference fields declared below them
        for (const m of node.members as AstNode[]) {
          if (m.type === 'VarDecl') {
            const sym = this.declareSymbol(String(m.name || ''), String(m.var_type || 'var'), Number(m.line || line), true);
            if (sym) memMap.set(sym.name, sym);
          } else if (m.type === 'FunctionDecl' || m.type === 'FunctionPrototype') {
            const sym = this.declareSymbol(String(m.name || ''), `method(${String(m.return_type || 'void')})`, Number(m.line || line), true);
            if (sym) memMap.set(sym.name, sym);
          } else if (m.type === 'ClassDecl') {
            const nestedName = String(m.name || '');
            const sym = this.declareSymbol(nestedName, String(m.kind || 'class'), Number(m.line || line), true);
            if (sym) memMap.set(sym.name, sym);
          }
        }
        for (const m of node.members as AstNode[]) {
          this.visitNode(m);
        }
      }
      this.classStack.pop();
      this.popScope();
      return;
    }

    if (t === 'FunctionDecl') {
      const fnName = String(node.name || '');
      const retType = String(node.return_type || 'void');
      const isCtor = Boolean(node.is_constructor);
      const prevRet = this.currentReturnType;
      const prevFn = this.currentFunctionName;
      const prevIsCtor = this.currentIsConstructor;
      this.currentReturnType = retType;
      this.currentFunctionName = fnName;
      this.currentIsConstructor = isCtor;

      // Register template params if generic/templated function
      this.pushScope(fnName);
      if (Array.isArray(node.template_params)) {
        for (const tp of node.template_params as string[]) {
          this.declareSymbol(tp, 'template_param', line, true);
        }
      }
      if (Array.isArray(node.params)) {
        for (const p of node.params as Array<{ name: string; param_type: string; line?: number }>) {
          if (p.name && p.name !== '...') {
            this.declareSymbol(p.name, p.param_type || 'param', Number(p.line || line), true);
          }
        }
      }
      if (node.body) {
        const body = node.body as AstNode;
        if (body.type === 'Block' && Array.isArray(body.statements)) {
          for (const st of body.statements as AstNode[]) this.visitNode(st);
        } else {
          this.visitNode(body);
        }
        if (
          this.language === 'java' &&
          !isCtor &&
          !/(?:^|\s)void$/.test(retType.trim()) &&
          !this.definitelyReturnsOrThrows(body)
        ) {
          this.errors.push(`Line ${line}: Missing return statement in non-void method '${fnName}'`);
        }
      }
      this.popScope();
      this.currentReturnType = prevRet;
      this.currentFunctionName = prevFn;
      this.currentIsConstructor = prevIsCtor;
      return;
    }

    if (t === 'Block') {
      this.pushScope(`${this.currentScope().name}:block@${line}`);
      if (Array.isArray(node.statements)) {
        for (const st of node.statements as AstNode[]) this.visitNode(st);
      }
      this.popScope();
      return;
    }

    if (t === 'VarDecl') {
      const varName = String(node.name || '');
      const varType = String(node.var_type || 'int');
      if (Array.isArray(node.dimensions)) {
        for (const dim of node.dimensions as AstNode[]) this.visitExpr(dim);
      }
      let inferredKind: 'string' | 'bool' | 'numeric' | null = null;
      if (node.value) {
        const valNode = node.value as AstNode;
        this.visitExpr(valNode);
        this.checkTypeCompatibility(varType, valNode, line);
        if (varType === 'var' || varType === 'auto') {
          inferredKind = this.inferSimpleExprKind(valNode);
        }
      }
      const sc = this.currentScope().name;
      const inAggregate =
        sc.startsWith('struct:') ||
        sc.startsWith('union:') ||
        sc.startsWith('class:') ||
        sc.startsWith('interface:') ||
        sc.startsWith('enum:') ||
        sc.startsWith('record:');
      const entry = this.declareSymbol(varName, varType, line, inAggregate);
      if (entry && inferredKind) {
        this.inferredVarKinds.set(entry, inferredKind);
      }
      if (entry && /\b(?:const|constexpr|final)\b/.test(varType)) {
        this.immutableSymbols.add(entry);
      }
      return;
    }

    if (t === 'IfStmt') {
      const condNode = node.condition as AstNode;
      this.visitExpr(condNode);
      this.checkBooleanCondition(condNode, line, 'if');
      const patternVars = this.collectPatternVars(condNode);
      if (patternVars.length > 0) {
        this.pushScope(`${this.currentScope().name}:if@${line}`);
        for (const pv of patternVars) {
          this.declareSymbol(pv.name, pv.type, line, true);
        }
        this.visitNode(node.then_branch as AstNode);
        this.popScope();
      } else {
        this.visitNode(node.then_branch as AstNode);
      }
      if (node.else_branch) this.visitNode(node.else_branch as AstNode);
      return;
    }

    if (t === 'WhileStmt' || t === 'DoWhileStmt') {
      const condNode = node.condition as AstNode;
      this.visitExpr(condNode);
      this.checkBooleanCondition(condNode, line, t === 'WhileStmt' ? 'while' : 'do-while');
      this.loopDepth += 1;
      this.visitNode(node.body as AstNode);
      this.loopDepth -= 1;
      return;
    }

    if (t === 'ForStmt') {
      this.pushScope(`${this.currentScope().name}:for@${line}`);
      if (node.init) this.visitNode(node.init as AstNode | AstNode[]);
      if (node.condition) {
        const condNode = node.condition as AstNode;
        this.visitExpr(condNode);
        this.checkBooleanCondition(condNode, line, 'for');
      }
      if (node.update) this.visitExpr(node.update as AstNode);
      this.loopDepth += 1;
      this.visitNode(node.body as AstNode);
      this.loopDepth -= 1;
      this.popScope();
      return;
    }

    if (t === 'RangeForStmt') {
      this.visitExpr(node.iterable as AstNode);
      this.pushScope(`${this.currentScope().name}:for@${line}`);
      const extra = Array.isArray(node.extra_names) ? (node.extra_names as string[]) : [];
      if (extra.length > 0) {
        for (const n of extra) this.declareSymbol(n, String(node.var_type || 'auto'), line, true);
      } else {
        this.declareSymbol(String(node.var_name || 'item'), String(node.var_type || 'auto'), line, true);
      }
      this.loopDepth += 1;
      this.visitNode(node.body as AstNode);
      this.loopDepth -= 1;
      this.popScope();
      return;
    }

    if (t === 'SwitchStmt') {
      this.visitExpr(node.discriminant as AstNode);
      this.switchDepth += 1;
      if (Array.isArray(node.cases)) {
        for (const c of node.cases as Array<{ test: AstNode | null; tests?: AstNode[]; statements: AstNode[] }>) {
          if (Array.isArray(c.tests) && c.tests.length > 0) {
            for (const ct of c.tests) this.visitExpr(ct);
          } else if (c.test) {
            this.visitExpr(c.test);
          }
          for (const st of c.statements) this.visitNode(st);
        }
      }
      this.switchDepth -= 1;
      return;
    }

    if (t === 'YieldStmt') {
      if (node.value) this.visitExpr(node.value as AstNode);
      return;
    }

    if (t === 'BreakStmt') {
      if (this.loopDepth === 0 && this.switchDepth === 0) {
        this.errors.push(`Line ${line}: 'break' statement not within a loop or switch`);
      }
      return;
    }

    if (t === 'ContinueStmt') {
      if (this.loopDepth === 0) {
        this.errors.push(`Line ${line}: 'continue' statement not within a loop`);
      }
      return;
    }

    if (t === 'LabelStmt') {
      this.labelsDeclared.add(String(node.label || ''));
      if (node.statement) this.visitNode(node.statement as AstNode);
      return;
    }

    if (t === 'GotoStmt') {
      this.gotosUsed.push({ label: String(node.label || ''), line });
      return;
    }

    if (t === 'ReturnStmt') {
      if (node.value) {
        this.visitExpr(node.value as AstNode);
        if (this.currentIsConstructor) {
          this.errors.push(`Line ${line}: Constructor '${this.currentFunctionName}' cannot return a value`);
        } else if (this.currentReturnType && /(?:^|\s)void$/.test(this.currentReturnType)) {
          this.errors.push(`Line ${line}: Void function '${this.currentFunctionName}' should not return a value`);
        } else if (this.currentReturnType) {
          this.checkTypeCompatibility(this.currentReturnType, node.value as AstNode, line);
        }
      } else if (
        this.language === 'java' &&
        !this.currentIsConstructor &&
        this.currentReturnType &&
        !/(?:^|\s)void$/.test(this.currentReturnType)
      ) {
        this.errors.push(
          `Line ${line}: Missing return value in method '${this.currentFunctionName}' returning '${this.currentReturnType}'`
        );
      }
      return;
    }

    if (t === 'TryStmt') {
      const resources = Array.isArray(node.resources) ? (node.resources as AstNode[]) : [];
      if (resources.length > 0) {
        this.pushScope(`${this.currentScope().name}:try@${line}`);
        for (const resNode of resources) this.visitNode(resNode);
        this.visitNode(node.try_block as AstNode);
        this.popScope();
      } else {
        this.visitNode(node.try_block as AstNode);
      }
      if (Array.isArray(node.catches)) {
        for (const c of node.catches as Array<{ param_type: string; param_name: string; body: AstNode; line: number }>) {
          this.pushScope(`${this.currentScope().name}:catch@${c.line}`);
          this.declareSymbol(c.param_name, c.param_type, c.line, true);
          this.visitNode(c.body);
          this.popScope();
        }
      }
      if (node.finally_block) this.visitNode(node.finally_block as AstNode);
      return;
    }

    if (t === 'ThrowStmt' && node.value) {
      this.visitExpr(node.value as AstNode);
      return;
    }

    if (t === 'DeleteStmt' && node.target) {
      this.visitExpr(node.target as AstNode);
      return;
    }

    if (t === 'AssertStmt') {
      if (node.condition) {
        const condNode = node.condition as AstNode;
        this.visitExpr(condNode);
        this.checkBooleanCondition(condNode, line, 'assert');
      }
      if (node.detail) this.visitExpr(node.detail as AstNode);
      return;
    }

    if (t === 'SynchronizedStmt') {
      if (node.lock) this.visitExpr(node.lock as AstNode);
      if (node.body) this.visitNode(node.body as AstNode);
      return;
    }

    if (t === 'ExprStmt' && node.expression) {
      this.visitExpr(node.expression as AstNode);
    }
  }

  private collectPatternVars(node: AstNode | null | undefined): Array<{ name: string; type: string }> {
    const out: Array<{ name: string; type: string }> = [];
    if (!node) return out;
    if (node.type === 'BinaryOp') {
      if (node.op === 'instanceof' && typeof node.pattern_var === 'string' && node.pattern_var) {
        out.push({ name: node.pattern_var, type: String(node.pattern_type || 'Object') });
      }
      out.push(...this.collectPatternVars(node.left as AstNode));
      out.push(...this.collectPatternVars(node.right as AstNode));
    }
    return out;
  }

  private checkBooleanCondition(condNode: AstNode | null | undefined, line: number, stmtKind: string) {
    if (this.language !== 'java' || !condNode) return;
    const kind = this.inferSimpleExprKind(condNode);
    if (kind === 'numeric' || kind === 'string') {
      this.errors.push(`Line ${line}: Incompatible condition type in '${stmtKind}': expected 'boolean'`);
    }
  }

  private normalizeScalarType(rawType: string): 'numeric' | 'bool' | 'string' | null {
    if (!rawType || /[*&[\]<>]/.test(rawType)) return null;
    const tokens = rawType.trim().split(/\s+/);
    const last = tokens[tokens.length - 1] || '';
    if (last === 'String' || last === 'string' || rawType.endsWith('::string')) return 'string';
    if (last === 'boolean' || last === 'bool' || last === '_Bool') return 'bool';
    if (
      [
        'int', 'long', 'short', 'byte', 'char', 'float', 'double',
        'signed', 'unsigned', 'size_t', 'ssize_t', 'int32_t', 'int64_t', 'uint32_t', 'uint64_t',
      ].includes(last)
    ) {
      return 'numeric';
    }
    return null;
  }

  private inferSimpleExprKind(node: AstNode | null | undefined): 'string' | 'bool' | 'numeric' | null {
    if (!node) return null;
    const t = String(node.type || '');
    if (t === 'Literal') {
      const lt = String(node.literal_type || '');
      if (lt === 'string') return 'string';
      if (lt === 'bool') return 'bool';
      if (lt === 'int' || lt === 'float' || lt === 'char') return 'numeric';
      return null;
    }
    if (t === 'Identifier') {
      const sym =
        this.lookup(String(node.name || '')) ||
        this.lookupEnclosingClassMember(String(node.name || ''));
      if (sym) {
        const inferred = this.inferredVarKinds.get(sym);
        if (inferred) return inferred;
        return this.normalizeScalarType(sym.type);
      }
      return null;
    }
    if (t === 'UnaryOp') {
      const op = String(node.op || '');
      if (op === '!') return 'bool';
      if (['+', '-', '~', '++', '--'].includes(op)) return 'numeric';
    }
    if (t === 'CastExpr') {
      return this.normalizeScalarType(String(node.target_type || ''));
    }
    if (t === 'TernaryExpr') {
      const tk = this.inferSimpleExprKind(node.true_expr as AstNode);
      const fk = this.inferSimpleExprKind(node.false_expr as AstNode);
      if (tk && fk && tk === fk) return tk;
      return null;
    }
    if (t === 'BinaryOp') {
      const op = String(node.op || '');
      if (['==', '!=', '<', '<=', '>', '>=', '&&', '||', 'instanceof'].includes(op)) return 'bool';
      const lk = this.inferSimpleExprKind(node.left as AstNode);
      const rk = this.inferSimpleExprKind(node.right as AstNode);
      if (op === '+' && (lk === 'string' || rk === 'string')) return 'string';
      if (['+', '-', '*', '/', '%', '&', '|', '^', '<<', '>>', '>>>'].includes(op) && lk === 'numeric' && rk === 'numeric') {
        return 'numeric';
      }
    }
    return null;
  }

  private hasAnyReturnOrThrow(node: AstNode | null | undefined): boolean {
    if (!node) return false;
    const t = String(node.type || '');
    if (t === 'ReturnStmt' || t === 'ThrowStmt') return true;
    if (t === 'Block' && Array.isArray(node.statements)) {
      return (node.statements as AstNode[]).some((s) => this.hasAnyReturnOrThrow(s));
    }
    if (t === 'IfStmt') {
      return (
        this.hasAnyReturnOrThrow(node.then_branch as AstNode) ||
        this.hasAnyReturnOrThrow(node.else_branch as AstNode)
      );
    }
    if (t === 'WhileStmt' || t === 'DoWhileStmt' || t === 'ForStmt' || t === 'RangeForStmt' || t === 'SynchronizedStmt') {
      return this.hasAnyReturnOrThrow(node.body as AstNode);
    }
    if (t === 'LabelStmt') {
      return this.hasAnyReturnOrThrow(node.statement as AstNode);
    }
    if (t === 'SwitchStmt' && Array.isArray(node.cases)) {
      return (node.cases as Array<{ statements: AstNode[] }>).some((c) =>
        c.statements.some((s) => this.hasAnyReturnOrThrow(s))
      );
    }
    if (t === 'TryStmt') {
      if (this.hasAnyReturnOrThrow(node.try_block as AstNode)) return true;
      if (
        Array.isArray(node.catches) &&
        (node.catches as Array<{ body: AstNode }>).some((c) => this.hasAnyReturnOrThrow(c.body))
      ) {
        return true;
      }
      if (this.hasAnyReturnOrThrow(node.finally_block as AstNode)) return true;
    }
    return false;
  }

  private definitelyReturnsOrThrows(node: AstNode | null | undefined): boolean {
    if (!node) return false;
    const t = String(node.type || '');
    if (t === 'ReturnStmt' || t === 'ThrowStmt') return true;
    if (t === 'Block' && Array.isArray(node.statements)) {
      return (node.statements as AstNode[]).some((s) => this.definitelyReturnsOrThrows(s));
    }
    if (t === 'IfStmt') {
      return Boolean(
        node.else_branch &&
          this.definitelyReturnsOrThrows(node.then_branch as AstNode) &&
          this.definitelyReturnsOrThrows(node.else_branch as AstNode)
      );
    }
    if (t === 'TryStmt') {
      const finallyReturns = Boolean(node.finally_block && this.definitelyReturnsOrThrows(node.finally_block as AstNode));
      if (finallyReturns) return true;
      const catches = Array.isArray(node.catches) ? (node.catches as Array<{ body: AstNode }>) : [];
      return (
        this.definitelyReturnsOrThrows(node.try_block as AstNode) &&
        catches.every((c) => this.definitelyReturnsOrThrows(c.body))
      );
    }
    if (t === 'SynchronizedStmt') return this.definitelyReturnsOrThrows(node.body as AstNode);
    if (t === 'LabelStmt') return this.definitelyReturnsOrThrows(node.statement as AstNode);
    if (t === 'WhileStmt' || t === 'DoWhileStmt' || t === 'ForStmt' || t === 'RangeForStmt' || t === 'SwitchStmt') {
      return this.hasAnyReturnOrThrow(node);
    }
    return false;
  }

  private checkTypeCompatibility(targetType: string, valueNode: AstNode, line: number) {
    const targetKind = this.normalizeScalarType(targetType);
    if (!targetKind) return;
    const exprKind = this.inferSimpleExprKind(valueNode);
    if (!exprKind) return;

    if ((targetKind === 'numeric' || targetKind === 'bool') && exprKind === 'string') {
      this.errors.push(`Line ${line}: Type mismatch: cannot assign string value to '${targetType}'`);
      return;
    }
    if (this.language === 'java') {
      if (targetKind === 'string' && (exprKind === 'numeric' || exprKind === 'bool')) {
        this.errors.push(`Line ${line}: Type mismatch: cannot convert ${exprKind} value to 'String'`);
      } else if (targetKind === 'numeric' && exprKind === 'bool') {
        this.errors.push(`Line ${line}: Type mismatch: boolean cannot be converted to '${targetType}'`);
      } else if (targetKind === 'bool' && exprKind === 'numeric') {
        this.errors.push(`Line ${line}: Type mismatch: numeric value cannot be converted to 'boolean'`);
      }
    }
  }

  private visitExpr(node: AstNode | null | undefined) {
    if (!node) return;
    const t = String(node.type || '');
    const line = Number(node.line || 1);

    if (t === 'Identifier') {
      this.recordUse(String(node.name || ''), line, false);
      return;
    }
    if (t === 'BinaryOp' || t === 'SequenceExpr') {
      this.visitExpr(node.left as AstNode);
      if (t === 'BinaryOp' && node.op === 'instanceof') {
        // Right operand of `instanceof` is a class/type name (allow stdlib/external types)
        const r = node.right as AstNode;
        if (r?.type === 'Identifier') {
          this.recordUse(String(r.name || ''), line, true);
        } else {
          this.visitExpr(r);
        }
        return;
      }
      this.visitExpr(node.right as AstNode);
      return;
    }
    if (t === 'Assignment') {
      const target = node.target as AstNode;
      const value = node.value as AstNode;
      this.visitExpr(target);
      this.visitExpr(value);

      const targetType = String(target?.type || '');
      const isValidLvalue =
        targetType === 'Identifier' ||
        targetType === 'ArrayAccess' ||
        targetType === 'MemberAccess' ||
        targetType === 'PtrMemberAccess' ||
        (targetType === 'UnaryOp' && target?.op === '*');

      if (!isValidLvalue) {
        this.errors.push(
          `Line ${line}: Invalid assignment target: lvalue required as left operand of assignment`
        );
        return;
      }

      if (targetType === 'Identifier') {
        const sym =
          this.lookup(String(target.name || '')) ||
          this.lookupEnclosingClassMember(String(target.name || ''));
        if (sym) {
          if (this.immutableSymbols.has(sym)) {
            this.errors.push(
              `Line ${line}: Cannot assign a value to ${this.language === 'java' ? 'final' : 'const'} variable '${sym.name}'`
            );
          }
          if (node.op === '=') {
            this.checkTypeCompatibility(sym.type, value, line);
          }
        }
      }
      return;
    }
    if (t === 'UnaryOp') {
      const operand = node.operand as AstNode | undefined;
      this.visitExpr(operand);
      const op = String(node.op || '');
      if ((op === '++' || op === '--') && operand) {
        const opType = String(operand.type || '');
        const isValidLvalue =
          opType === 'Identifier' ||
          opType === 'ArrayAccess' ||
          opType === 'MemberAccess' ||
          opType === 'PtrMemberAccess' ||
          (opType === 'UnaryOp' && operand.op === '*');
        if (!isValidLvalue) {
          this.errors.push(
            `Line ${line}: Invalid operand to '${op}': lvalue required as increment/decrement operand`
          );
        } else if (opType === 'Identifier') {
          const sym =
            this.lookup(String(operand.name || '')) ||
            this.lookupEnclosingClassMember(String(operand.name || ''));
          if (sym && this.immutableSymbols.has(sym)) {
            this.errors.push(
              `Line ${line}: Cannot modify ${this.language === 'java' ? 'final' : 'const'} variable '${sym.name}'`
            );
          }
        }
      }
      return;
    }
    if (t === 'TernaryExpr') {
      this.visitExpr(node.condition as AstNode);
      this.visitExpr(node.true_expr as AstNode);
      this.visitExpr(node.false_expr as AstNode);
      return;
    }
    if (t === 'ArrayAccess') {
      this.visitExpr(node.array as AstNode);
      this.visitExpr(node.index as AstNode);
      if (this.language === 'java') {
        const arrNode = node.array as AstNode | undefined;
        if (arrNode?.type === 'Identifier') {
          const arrSym =
            this.lookup(String(arrNode.name || '')) ||
            this.lookupEnclosingClassMember(String(arrNode.name || ''));
          if (arrSym && !arrSym.type.includes('[') && this.normalizeScalarType(arrSym.type) !== null) {
            this.errors.push(`Line ${line}: Array type expected; '${arrSym.name}' has type '${arrSym.type}'`);
          }
        }
        const idxNode = node.index as AstNode | undefined;
        const idxKind = this.inferSimpleExprKind(idxNode);
        if (idxKind === 'string' || idxKind === 'bool') {
          this.errors.push(`Line ${line}: Incompatible array index type: expected integer, found ${idxKind}`);
        } else if (idxNode?.type === 'Literal' && idxNode.literal_type === 'float') {
          this.errors.push(`Line ${line}: Incompatible array index type: floating-point literal cannot index an array`);
        }
      }
      return;
    }
    if (t === 'MemberAccess' || t === 'PtrMemberAccess') {
      const obj = node.object as AstNode | undefined;
      if (this.language === 'java' && obj?.type === 'Identifier') {
        const objName = String(obj.name || '');
        if (node.member === 'class' && JAVA_PRIMITIVE_TYPES.has(objName)) {
          return;
        }
        if (
          JAVA_PACKAGE_ROOTS.has(objName) ||
          (this.hasJavaWildcardPackageImport && /^[A-Z]/.test(objName))
        ) {
          this.recordUse(objName, line, true);
          return;
        }
      }
      this.visitExpr(obj);
      if (obj?.type === 'Identifier' && (obj.name === 'this' || obj.name === 'super')) {
        const mem = this.lookupEnclosingClassMember(String(node.member || ''));
        if (mem && !mem.used_at.includes(line)) mem.used_at.push(line);
      }
      return;
    }
    if (t === 'MethodRefExpr') {
      const target = node.target as AstNode | undefined;
      if (target?.type === 'Identifier') {
        this.recordUse(String(target.name || ''), line, true);
      } else if (target) {
        this.visitExpr(target);
      }
      return;
    }
    if (t === 'CallExpr') {
      const target = node.target as AstNode | undefined;
      const callee = String(node.callee || '');
      const args = Array.isArray(node.args) ? (node.args as AstNode[]) : [];
      if (target && target.type === 'Identifier') {
        this.recordUse(callee, line, true);
        if (this.language === 'c') {
          const fnInfo = this.functions.get(callee);
          if (fnInfo && !fnInfo.variadic && args.length !== fnInfo.paramCount) {
            this.errors.push(
              `Line ${line}: Function '${callee}' expects ${fnInfo.paramCount} argument(s), got ${args.length}`
            );
          }
        } else if (this.language === 'java' && this.classStack.length > 0) {
          this.validateJavaMethodCall(this.classStack[this.classStack.length - 1], callee, args, line);
        }
      } else if (target) {
        this.visitExpr(target);
        if (this.language === 'java' && target.type === 'MemberAccess') {
          const obj = target.object as AstNode | undefined;
          const mName = String(target.member || '');
          const ownerClass = this.resolveJavaTargetClass(obj);
          if (ownerClass && mName) {
            this.validateJavaMethodCall(ownerClass, mName, args, line);
          }
        }
      }
      for (const a of args) this.visitExpr(a);
      return;
    }
    if (t === 'NewExpr') {
      if (node.qualifier) {
        this.visitExpr(node.qualifier as AstNode);
      }
      const rawAlloc = String(node.alloc_type || '').replace(/<.*>/g, '').replace(/\[\]/g, '').trim();
      const baseAlloc = rawAlloc.split('.').pop()?.trim() || rawAlloc;
      if (baseAlloc) {
        const clsSym = this.lookup(baseAlloc);
        if (clsSym && !clsSym.used_at.includes(line)) clsSym.used_at.push(line);
      }
      if (Array.isArray(node.dimensions)) {
        for (const d of node.dimensions as AstNode[]) this.visitExpr(d);
      }
      if (Array.isArray(node.args)) {
        for (const a of node.args as AstNode[]) this.visitExpr(a);
      }
      if (node.initializer) {
        this.visitExpr(node.initializer as AstNode);
      }
      if (Array.isArray(node.anonymous_members) && (node.anonymous_members as AstNode[]).length > 0) {
        this.pushScope(`${this.currentScope().name}:anon@${line}`);
        for (const m of node.anonymous_members as AstNode[]) {
          this.visitNode(m);
        }
        this.popScope();
      }
      return;
    }
    if (t === 'CastExpr') {
      this.visitExpr(node.expr as AstNode);
      return;
    }
    if (t === 'SwitchStmt') {
      this.visitNode(node);
      return;
    }
    if (t === 'InitializerList' && Array.isArray(node.elements)) {
      for (const el of node.elements as AstNode[]) this.visitExpr(el);
      return;
    }
    if (t === 'LambdaExpr') {
      const prevRet = this.currentReturnType;
      this.currentReturnType = null;
      this.pushScope(`${this.currentScope().name}:lambda@${line}`);
      try {
        if (Array.isArray(node.params)) {
          for (const p of node.params as Array<{ name: string; param_type: string; line: number }>) {
            this.declareSymbol(p.name, p.param_type || 'var', Number(p.line || line), true);
          }
        }
        if (node.body) {
          const body = node.body as AstNode;
          if (body.type === 'Block') this.visitNode(body);
          else this.visitExpr(body);
        }
      } finally {
        this.popScope();
        this.currentReturnType = prevRet;
      }
    }
  }

  private resolveJavaTargetClass(obj: AstNode | undefined): string | null {
    if (!obj) return null;
    if (obj.type === 'NewExpr') {
      const raw = String(obj.alloc_type || '').replace(/<.*>/g, '').replace(/\[\]/g, '').trim();
      const base = raw.split('.').pop()?.trim() || raw;
      return this.javaClassMethods.has(base) ? base : null;
    }
    if (obj.type === 'Identifier') {
      const id = String(obj.name || '');
      if (id === 'this') {
        return this.classStack[this.classStack.length - 1] ?? null;
      }
      if (id === 'super' && this.classStack.length > 0) {
        const cur = this.classStack[this.classStack.length - 1];
        const bases = this.classBases.get(cur) || [];
        return bases.find((b) => this.javaClassMethods.has(b)) ?? null;
      }
      if (this.javaClassMethods.has(id)) {
        return id;
      }
      const sym = this.lookup(id) || this.lookupEnclosingClassMember(id);
      if (sym && !sym.type.includes('[')) {
        const cleanType = sym.type.replace(/<.*>/g, '').trim().split(/\s+/).pop() || '';
        const base = cleanType.split('.').pop()?.trim() || cleanType;
        if (this.javaClassMethods.has(base)) return base;
      }
    }
    return null;
  }

  private collectJavaMethodOverloads(
    className: string,
    methodName: string,
    visited = new Set<string>()
  ): {
    sigs: Array<{ returnType: string; params: Array<{ name: string; param_type: string; is_varargs?: boolean }>; variadic: boolean }>;
    hasExternalBase: boolean;
  } {
    const sigs: Array<{ returnType: string; params: Array<{ name: string; param_type: string; is_varargs?: boolean }>; variadic: boolean }> = [];
    let hasExternalBase = false;
    if (!className || visited.has(className)) return { sigs, hasExternalBase };
    visited.add(className);
    const own = this.javaClassMethods.get(className)?.get(methodName);
    if (own) sigs.push(...own);
    const bases = this.classBases.get(className) || [];
    for (const base of bases) {
      if (!this.javaClassMethods.has(base) && !this.classMembers.has(base)) {
        hasExternalBase = true;
      } else {
        const sub = this.collectJavaMethodOverloads(base, methodName, visited);
        sigs.push(...sub.sigs);
        if (sub.hasExternalBase) hasExternalBase = true;
      }
    }
    return { sigs, hasExternalBase };
  }

  private validateJavaMethodCall(className: string, methodName: string, args: AstNode[], line: number) {
    if (['toString', 'equals', 'hashCode', 'getClass', 'clone', 'notify', 'notifyAll', 'wait', 'finalize'].includes(methodName)) {
      return;
    }
    const { sigs, hasExternalBase } = this.collectJavaMethodOverloads(className, methodName);
    if (sigs.length === 0 || hasExternalBase) return;

    const arityMatches = sigs.filter((sig) =>
      sig.variadic ? args.length >= Math.max(0, sig.params.length - 1) : args.length === sig.params.length
    );
    if (arityMatches.length === 0) {
      const expectedList = [...new Set(sigs.map((s) => (s.variadic ? `${Math.max(0, s.params.length - 1)}+` : String(s.params.length))))].join(' or ');
      this.errors.push(
        `Line ${line}: Method '${methodName}' expects ${expectedList} argument(s), got ${args.length}`
      );
      return;
    }

    let firstMismatch: string | null = null;
    for (const sig of arityMatches) {
      let ok = true;
      const limit = sig.variadic ? Math.max(0, sig.params.length - 1) : sig.params.length;
      for (let i = 0; i < limit; i += 1) {
        const pType = sig.params[i].param_type;
        const targetKind = this.normalizeScalarType(pType);
        const argKind = this.inferSimpleExprKind(args[i]);
        if (targetKind && argKind) {
          if (
            (targetKind === 'string' && argKind !== 'string') ||
            (targetKind === 'numeric' && argKind !== 'numeric') ||
            (targetKind === 'bool' && argKind !== 'bool')
          ) {
            ok = false;
            if (!firstMismatch) {
              firstMismatch = `Line ${line}: Type mismatch in call to '${methodName}': argument ${i + 1} (${argKind}) is incompatible with parameter '${pType}'`;
            }
            break;
          }
        }
      }
      if (ok) return;
    }
    if (firstMismatch) {
      this.errors.push(firstMismatch);
    }
  }
}

function parseLineMessageTuple(raw: string): { line: number | null; column: number | null; message: string } {
  const m = raw.match(/^Line\s+(\d+)(?:,\s*Col(?:umn)?\s+(\d+))?:\s*(.+)$/i);
  if (m) {
    return {
      line: Number(m[1]),
      column: m[2] ? Number(m[2]) : null,
      message: m[3].trim(),
    };
  }
  return { line: null, column: null, message: raw.trim() };
}

function runSemanticPhase(
  language: LangId,
  ast: AstProgram,
  codeText = '',
  nativeJava?: JavaNativeAnalysis,
  gccFrontend?: GccFrontendResult
): PhaseResult {
  const analyzer = new UnifiedSemanticAnalyzer(language);
  const phase = analyzer.analyze(ast);
  const semResult = phase.result as {
    symbol_table: SymbolEntry[];
    checks_passed: string[];
    scope_count: number;
  };
  const filename =
    language === 'java'
      ? `${extractJavaEntryMeta(codeText).className}.java`
      : defaultFilenameForLanguage(language);

  const diagnostics: CompilerDiagnostic[] = [];
  const langLabel = language === 'cpp' ? 'C++' : language.toUpperCase();

  if (language === 'java' && nativeJava?.available) {
    const analyzeDiags = nativeJava.diagnostics.filter((d) => d.stage === 'analyze');
    for (const jd of analyzeDiags) {
      if (jd.kind === 'note') continue;
      diagnostics.push(
        buildDiagnostic({
          language: 'java',
          phase: 3,
          severity: jd.kind === 'warning' ? 'warning' : 'error',
          message: jd.message,
          filename,
          line: jd.line,
          column: jd.column,
          codeText,
          source: 'javac Semantic Analyzer',
          code: jd.code,
        })
      );
    }
    if (nativeJava.analyzeOk) {
      semResult.checks_passed.push('Verified Java types, scopes, and flow with javac');
    }
  } else if ((language === 'c' || language === 'cpp') && gccFrontend?.available) {
    diagnostics.push(...gccFrontend.semanticDiagnostics);
    if (gccFrontend.exitCode === 0) {
      semResult.checks_passed.push(
        `Verified ${langLabel} types, lvalues, and declarations with ${language === 'c' ? 'GCC' : 'G++'}`
      );
    } else if (diagnostics.every((d) => d.severity !== 'error')) {
      // Fallback to AST semantic errors if GCC failed without categorized semantic error
      for (const rawErr of phase.errors) {
        const parsed = parseLineMessageTuple(rawErr);
        diagnostics.push(
          buildDiagnostic({
            language,
            phase: 3,
            severity: 'error',
            message: parsed.message,
            filename,
            line: parsed.line,
            column: parsed.column,
            codeText,
            source: 'PolyCompile Semantic Analyzer',
          })
        );
      }
    }
  } else {
    // Fallback when native compiler frontend wasn't supplied/available
    for (const rawErr of phase.errors) {
      const parsed = parseLineMessageTuple(rawErr);
      diagnostics.push(
        buildDiagnostic({
          language,
          phase: 3,
          severity: 'error',
          message: parsed.message,
          filename,
          line: parsed.line,
          column: parsed.column,
          codeText,
          source: 'PolyCompile Semantic Analyzer',
        })
      );
    }
  }

  const numbered = numberDiagnostics(diagnostics);
  const errors = numbered.filter((d) => d.severity === 'error').map(formatDiagnosticLine);
  const warnings = numbered.filter((d) => d.severity === 'warning').map(formatDiagnosticLine);
  const status: PhaseStatus =
    errors.length > 0 ? 'FAILED' : warnings.length > 0 ? 'WARNING' : 'PASSED';

  return {
    phase_number: 3,
    phase_name: 'Semantic Analysis',
    status,
    executed: true,
    success: errors.length === 0,
    description:
      errors.length === 0
        ? warnings.length > 0
          ? `Verified ${langLabel} semantics across ${semResult.symbol_table.length} symbol(s) with ${warnings.length} warning(s)`
          : `Verified ${langLabel} semantics across ${semResult.symbol_table.length} symbol(s) with 0 errors`
        : `Detected ${errors.length} semantic error(s)${warnings.length > 0 ? ` and ${warnings.length} warning(s)` : ''} across ${semResult.symbol_table.length} symbol(s)`,
    result: semResult,
    explanation: '',
    errors,
    warnings,
    diagnostics: numbered,
  };
}

// ============================================================================
// SECTION 4: PHASE 4 INTERMEDIATE CODE GENERATION (THREE-ADDRESS CODE)
// ============================================================================

class UnifiedIRGenerator {
  private instructions: string[] = [];
  private tempCounter = 0;
  private labelCounter = 0;
  private breakTargets: string[] = [];
  private continueTargets: string[] = [];

  private language: LangId;

  constructor(language: LangId) {
    this.language = language;
  }

  private verifyTacInstructions(instructions: string[]): { errors: string[]; checks: string[] } {
    const errors: string[] = [];
    const checks: string[] = [];
    if (instructions.length === 0) {
      errors.push('No valid executable declarations or statements available for intermediate code generation');
      return { errors, checks };
    }

    const definedLabels = new Set<string>();
    const branchRefs: Array<{ target: string; instIndex: number }> = [];
    let funcDepth = 0;

    for (let i = 0; i < instructions.length; i += 1) {
      const s = instructions[i].trim();
      if (!s) continue;
      if (s.startsWith('func ')) funcDepth += 1;
      else if (s.startsWith('end func ')) funcDepth -= 1;
      else if (/^L\d+:$/.test(s)) {
        definedLabels.add(s.slice(0, -1));
      } else {
        const jumpMatch = s.match(/^(?:goto|if\s+\S+\s+goto|iffalse\s+\S+\s+goto)\s+(L\d+)$/);
        if (jumpMatch) {
          branchRefs.push({ target: jumpMatch[1], instIndex: i + 1 });
        }
      }
    }

    if (funcDepth !== 0) {
      errors.push(`Unbalanced TAC function boundaries (depth=${funcDepth})`);
    } else {
      checks.push('Verified balanced function/block boundaries');
    }

    for (const ref of branchRefs) {
      if (!definedLabels.has(ref.target)) {
        errors.push(`IR instruction #${ref.instIndex}: branch references undefined label '${ref.target}'`);
      }
    }
    if (branchRefs.length === 0 || errors.length === 0) {
      checks.push(`Verified ${definedLabels.size} label(s) and ${branchRefs.length} branch target(s)`);
    }

    checks.push(`Validated ${instructions.length} Three-Address Code instruction(s)`);
    return { errors, checks };
  }

  private newTemp(): string {
    const name = `t${this.tempCounter}`;
    this.tempCounter += 1;
    return name;
  }

  private newLabel(): string {
    const name = `L${this.labelCounter}`;
    this.labelCounter += 1;
    return name;
  }

  private emit(inst: string) {
    this.instructions.push(inst);
  }

  generate(ast: AstProgram): { phase: PhaseResult; instructions: string[] } {
    for (const decl of ast.declarations) {
      this.genDecl(decl);
    }

    const verification = this.verifyTacInstructions(this.instructions);
    const filename = defaultFilenameForLanguage(this.language);
    const diagnostics = verification.errors.map((msg, idx) =>
      buildDiagnostic({
        language: this.language,
        phase: 4,
        severity: 'error',
        message: msg,
        filename,
        line: null,
        column: null,
        codeText: '',
        source: 'PolyCompile IR Generator',
        index: idx + 1,
      })
    );
    const numbered = numberDiagnostics(diagnostics);
    const ok = numbered.length === 0 && this.instructions.length > 0;

    return {
      phase: {
        phase_number: 4,
        phase_name: 'Intermediate Code Generation',
        status: ok ? 'PASSED' : 'FAILED',
        executed: true,
        success: ok,
        description: ok
          ? `Generated ${this.instructions.length} Three-Address Code (TAC) instruction(s) using ${this.tempCounter} temporary(ies) and ${this.labelCounter} label(s)`
          : 'Failed to generate valid Three-Address Code (TAC)',
        result: {
          instructions: this.instructions,
          temp_count: this.tempCounter,
          label_count: this.labelCounter,
          verifications: verification.checks,
        },
        explanation: '',
        errors: numbered.map(formatDiagnosticLine),
        warnings: [],
        diagnostics: numbered,
      },
      instructions: this.instructions,
    };
  }

  private genDecl(node: AstNode | AstNode[] | null | undefined) {
    if (!node) return;
    if (Array.isArray(node)) {
      for (const item of node) this.genDecl(item);
      return;
    }
    const t = String(node.type || '');
    if (t === 'NamespaceDecl' && Array.isArray(node.body)) {
      for (const inner of node.body as AstNode[]) this.genDecl(inner);
      return;
    }
    if (t === 'EnumDecl') {
      const enumName = String(node.name || 'enum');
      if (Array.isArray(node.members) && (node.members as AstNode[]).length > 0) {
        this.emit(`enum ${enumName}:`);
        for (const m of node.members as AstNode[]) this.genDecl(m);
        this.emit(`end enum ${enumName}`);
      }
      return;
    }
    if (t === 'ClassDecl') {
      const clsName = String(node.name || 'Class');
      this.emit(`${String(node.kind || 'class')} ${clsName}:`);
      if (Array.isArray(node.members)) {
        for (const m of node.members as AstNode[]) this.genDecl(m);
      }
      this.emit(`end ${String(node.kind || 'class')} ${clsName}`);
      return;
    }
    if (t === 'Block') {
      this.genStmt(node);
      return;
    }
    if (t === 'FunctionDecl') {
      const name = String(node.name || 'fn');
      this.emit(`func ${name}:`);
      if (Array.isArray(node.params)) {
        for (const p of node.params as Array<{ name: string }>) {
          if (p.name && p.name !== '...') this.emit(`  param_decl ${p.name}`);
        }
      }
      if (node.body) this.genStmt(node.body as AstNode);
      this.emit(`end func ${name}`);
      return;
    }
    if (t === 'VarDecl') {
      this.genStmt(node);
    }
  }

  private genStmt(node: AstNode | AstNode[] | null | undefined) {
    if (!node) return;
    if (Array.isArray(node)) {
      for (const item of node) this.genStmt(item);
      return;
    }

    const t = String(node.type || '');
    if (t === 'Block') {
      if (Array.isArray(node.statements)) {
        for (const st of node.statements as AstNode[]) this.genStmt(st);
      }
      return;
    }

    if (t === 'VarDecl') {
      const name = String(node.name || 'var');
      const dims = Array.isArray(node.dimensions) ? (node.dimensions as AstNode[]) : [];
      if (dims.length > 0) {
        const dimStr = dims.map((d) => this.genExpr(d)).join('][');
        this.emit(`  decl ${name}[${dimStr}]`);
      }
      if (node.value) {
        const valNode = node.value as AstNode;
        if (valNode.type === 'InitializerList' && Array.isArray(valNode.elements)) {
          const elems = valNode.elements as AstNode[];
          for (let i = 0; i < elems.length; i += 1) {
            if (elems[i].type === 'InitializerList' && Array.isArray(elems[i].elements)) {
              const sub = elems[i].elements as AstNode[];
              for (let j = 0; j < sub.length; j += 1) {
                const v = this.genExpr(sub[j]);
                this.emit(`  ${name}[${i}][${j}] = ${v}`);
              }
            } else {
              const v = this.genExpr(elems[i]);
              this.emit(`  ${name}[${i}] = ${v}`);
            }
          }
        } else {
          const v = this.genExpr(valNode);
          this.emit(`  ${name} = ${v}`);
        }
      }
      return;
    }

    if (t === 'IfStmt') {
      const cond = this.genExpr(node.condition as AstNode);
      const lElse = this.newLabel();
      const lEnd = this.newLabel();
      this.emit(`  iffalse ${cond} goto ${lElse}`);
      this.genStmt(node.then_branch as AstNode);
      if (node.else_branch) {
        this.emit(`  goto ${lEnd}`);
        this.emit(`${lElse}:`);
        this.genStmt(node.else_branch as AstNode);
        this.emit(`${lEnd}:`);
      } else {
        this.emit(`${lElse}:`);
      }
      return;
    }

    if (t === 'WhileStmt') {
      const lStart = this.newLabel();
      const lEnd = this.newLabel();
      this.breakTargets.push(lEnd);
      this.continueTargets.push(lStart);
      this.emit(`${lStart}:`);
      const cond = this.genExpr(node.condition as AstNode);
      this.emit(`  iffalse ${cond} goto ${lEnd}`);
      this.genStmt(node.body as AstNode);
      this.emit(`  goto ${lStart}`);
      this.emit(`${lEnd}:`);
      this.breakTargets.pop();
      this.continueTargets.pop();
      return;
    }

    if (t === 'DoWhileStmt') {
      const lStart = this.newLabel();
      const lCond = this.newLabel();
      const lEnd = this.newLabel();
      this.breakTargets.push(lEnd);
      this.continueTargets.push(lCond);
      this.emit(`${lStart}:`);
      this.genStmt(node.body as AstNode);
      this.emit(`${lCond}:`);
      const cond = this.genExpr(node.condition as AstNode);
      this.emit(`  if ${cond} goto ${lStart}`);
      this.emit(`${lEnd}:`);
      this.breakTargets.pop();
      this.continueTargets.pop();
      return;
    }

    if (t === 'ForStmt') {
      if (node.init) this.genStmt(node.init as AstNode | AstNode[]);
      const lStart = this.newLabel();
      const lUpdate = this.newLabel();
      const lEnd = this.newLabel();
      this.breakTargets.push(lEnd);
      this.continueTargets.push(lUpdate);
      this.emit(`${lStart}:`);
      if (node.condition) {
        const cond = this.genExpr(node.condition as AstNode);
        this.emit(`  iffalse ${cond} goto ${lEnd}`);
      }
      this.genStmt(node.body as AstNode);
      this.emit(`${lUpdate}:`);
      if (node.update) this.genExpr(node.update as AstNode);
      this.emit(`  goto ${lStart}`);
      this.emit(`${lEnd}:`);
      this.breakTargets.pop();
      this.continueTargets.pop();
      return;
    }

    if (t === 'RangeForStmt') {
      const iter = this.genExpr(node.iterable as AstNode);
      const lStart = this.newLabel();
      const lEnd = this.newLabel();
      this.breakTargets.push(lEnd);
      this.continueTargets.push(lStart);
      this.emit(`${lStart}:`);
      this.emit(`  iffalse has_next(${iter}) goto ${lEnd}`);
      this.emit(`  ${String(node.var_name || 'item')} = next(${iter})`);
      this.genStmt(node.body as AstNode);
      this.emit(`  goto ${lStart}`);
      this.emit(`${lEnd}:`);
      this.breakTargets.pop();
      this.continueTargets.pop();
      return;
    }

    if (t === 'SwitchStmt') {
      const disc = this.genExpr(node.discriminant as AstNode);
      const lEnd = this.newLabel();
      this.breakTargets.push(lEnd);
      const cases = Array.isArray(node.cases)
        ? (node.cases as Array<{ test: AstNode | null; tests?: AstNode[]; statements: AstNode[]; arrow?: boolean }>)
        : [];
      const caseLabels = cases.map(() => this.newLabel());
      let defaultLabel = lEnd;

      for (let i = 0; i < cases.length; i += 1) {
        const tests = Array.isArray(cases[i].tests) && cases[i].tests!.length > 0
          ? cases[i].tests!
          : (cases[i].test ? [cases[i].test!] : []);
        if (tests.length === 0) {
          defaultLabel = caseLabels[i];
        } else {
          for (const ct of tests) {
            const cv = this.genExpr(ct);
            const cmp = this.newTemp();
            this.emit(`  ${cmp} = ${disc} == ${cv}`);
            this.emit(`  if ${cmp} goto ${caseLabels[i]}`);
          }
        }
      }
      this.emit(`  goto ${defaultLabel}`);
      for (let i = 0; i < cases.length; i += 1) {
        this.emit(`${caseLabels[i]}:`);
        for (const st of cases[i].statements) this.genStmt(st);
        if (cases[i].arrow) this.emit(`  goto ${lEnd}`);
      }
      this.emit(`${lEnd}:`);
      this.breakTargets.pop();
      return;
    }

    if (t === 'BreakStmt') {
      if (this.breakTargets.length > 0) {
        this.emit(`  goto ${this.breakTargets[this.breakTargets.length - 1]}`);
      } else {
        this.emit('  break');
      }
      return;
    }

    if (t === 'ContinueStmt') {
      if (this.continueTargets.length > 0) {
        this.emit(`  goto ${this.continueTargets[this.continueTargets.length - 1]}`);
      } else {
        this.emit('  continue');
      }
      return;
    }

    if (t === 'LabelStmt') {
      this.emit(`${String(node.label || 'label')}:`);
      if (node.statement) this.genStmt(node.statement as AstNode);
      return;
    }

    if (t === 'GotoStmt') {
      this.emit(`  goto ${String(node.label || '')}`);
      return;
    }

    if (t === 'ReturnStmt') {
      if (node.value) {
        const val = this.genExpr(node.value as AstNode);
        this.emit(`  return ${val}`);
      } else {
        this.emit('  return');
      }
      return;
    }

    if (t === 'TryStmt') {
      const lCatch = this.newLabel();
      const lEnd = this.newLabel();
      if (Array.isArray(node.resources)) {
        for (const res of node.resources as AstNode[]) this.genStmt(res);
      }
      this.emit(`  try_begin ${lCatch}`);
      this.genStmt(node.try_block as AstNode);
      this.emit(`  try_end`);
      this.emit(`  goto ${lEnd}`);
      this.emit(`${lCatch}:`);
      if (Array.isArray(node.catches)) {
        for (const c of node.catches as Array<{ param_name: string; body: AstNode }>) {
          this.emit(`  catch ${c.param_name}`);
          this.genStmt(c.body);
        }
      }
      this.emit(`${lEnd}:`);
      if (node.finally_block) this.genStmt(node.finally_block as AstNode);
      return;
    }
    if (t === 'YieldStmt') {
      const v = node.value ? this.genExpr(node.value as AstNode) : '0';
      this.emit(`  yield ${v}`);
      return;
    }

    if (t === 'ThrowStmt') {
      const v = node.value ? this.genExpr(node.value as AstNode) : 'exception';
      this.emit(`  throw ${v}`);
      return;
    }

    if (t === 'DeleteStmt') {
      const target = this.genExpr(node.target as AstNode);
      this.emit(`  param ${target}`);
      this.emit(`  call delete, 1`);
      return;
    }

    if (t === 'AssertStmt') {
      const cond = node.condition ? this.genExpr(node.condition as AstNode) : '1';
      this.emit(`  assert ${cond}`);
      return;
    }

    if (t === 'SynchronizedStmt') {
      const lock = node.lock ? this.genExpr(node.lock as AstNode) : 'this';
      this.emit(`  monitorenter ${lock}`);
      if (node.body) this.genStmt(node.body as AstNode);
      this.emit(`  monitorexit ${lock}`);
      return;
    }

    if (t === 'ExprStmt' && node.expression) {
      this.genExpr(node.expression as AstNode);
    }
  }

  private genLValue(node: AstNode): string {
    const t = String(node.type || '');
    if (t === 'Identifier') return String(node.name || 'var');
    if (t === 'ArrayAccess') {
      const arr = this.genLValue(node.array as AstNode);
      const idx = this.genExpr(node.index as AstNode);
      return `${arr}[${idx}]`;
    }
    if (t === 'MemberAccess') {
      const obj = this.genLValue(node.object as AstNode);
      return `${obj}.${String(node.member || '')}`;
    }
    if (t === 'PtrMemberAccess') {
      const obj = this.genLValue(node.object as AstNode);
      return `${obj}->${String(node.member || '')}`;
    }
    if (t === 'UnaryOp' && node.op === '*') {
      const inner = this.genExpr(node.operand as AstNode);
      return `*${inner}`;
    }
    return this.genExpr(node);
  }

  private genExpr(node: AstNode | null | undefined): string {
    if (!node) return '0';
    const t = String(node.type || '');

    if (t === 'Literal') {
      if (node.literal_type === 'bool') return node.value ? '1' : '0';
      return String(node.value ?? '0');
    }
    if (t === 'Identifier') {
      return String(node.name || '');
    }
    if (t === 'SequenceExpr') {
      this.genExpr(node.left as AstNode);
      return this.genExpr(node.right as AstNode);
    }
    if (t === 'BinaryOp') {
      const left = this.genExpr(node.left as AstNode);
      const right = this.genExpr(node.right as AstNode);
      const op = String(node.op || '+');
      const tmp = this.newTemp();
      this.emit(`  ${tmp} = ${left} ${op} ${right}`);
      return tmp;
    }
    if (t === 'Assignment') {
      const lhs = this.genLValue(node.target as AstNode);
      const rhs = this.genExpr(node.value as AstNode);
      const op = String(node.op || '=');
      if (op === '=') {
        this.emit(`  ${lhs} = ${rhs}`);
      } else {
        const baseOp = op.slice(0, -1);
        const tmp = this.newTemp();
        this.emit(`  ${tmp} = ${lhs} ${baseOp} ${rhs}`);
        this.emit(`  ${lhs} = ${tmp}`);
      }
      return lhs;
    }
    if (t === 'UnaryOp') {
      const op = String(node.op || '');
      const operandNode = node.operand as AstNode;
      if (op === '++' || op === '--') {
        const lval = this.genLValue(operandNode);
        const arith = op === '++' ? '+' : '-';
        if (node.prefix) {
          const tmp = this.newTemp();
          this.emit(`  ${tmp} = ${lval} ${arith} 1`);
          this.emit(`  ${lval} = ${tmp}`);
          return lval;
        }
        const prev = this.newTemp();
        const next = this.newTemp();
        this.emit(`  ${prev} = ${lval}`);
        this.emit(`  ${next} = ${lval} ${arith} 1`);
        this.emit(`  ${lval} = ${next}`);
        return prev;
      }
      const operand = this.genExpr(operandNode);
      const tmp = this.newTemp();
      this.emit(`  ${tmp} = ${op}${operand}`);
      return tmp;
    }
    if (t === 'TernaryExpr') {
      const cond = this.genExpr(node.condition as AstNode);
      const res = this.newTemp();
      const lFalse = this.newLabel();
      const lEnd = this.newLabel();
      this.emit(`  iffalse ${cond} goto ${lFalse}`);
      const tv = this.genExpr(node.true_expr as AstNode);
      this.emit(`  ${res} = ${tv}`);
      this.emit(`  goto ${lEnd}`);
      this.emit(`${lFalse}:`);
      const fv = this.genExpr(node.false_expr as AstNode);
      this.emit(`  ${res} = ${fv}`);
      this.emit(`${lEnd}:`);
      return res;
    }
    if (t === 'ArrayAccess') {
      const arr = this.genLValue(node.array as AstNode);
      const idx = this.genExpr(node.index as AstNode);
      const tmp = this.newTemp();
      this.emit(`  ${tmp} = ${arr}[${idx}]`);
      return tmp;
    }
    if (t === 'MemberAccess' || t === 'PtrMemberAccess') {
      const sep = t === 'PtrMemberAccess' ? '->' : '.';
      const obj = this.genLValue(node.object as AstNode);
      const tmp = this.newTemp();
      this.emit(`  ${tmp} = ${obj}${sep}${String(node.member || '')}`);
      return tmp;
    }
    if (t === 'CallExpr') {
      const args = Array.isArray(node.args) ? (node.args as AstNode[]) : [];
      const argVals = args.map((a) => this.genExpr(a));
      for (const av of argVals) {
        this.emit(`  param ${av}`);
      }
      const tmp = this.newTemp();
      this.emit(`  ${tmp} = call ${String(node.callee || 'fn')}, ${argVals.length}`);
      return tmp;
    }
    if (t === 'MethodRefExpr') {
      const target = this.genLValue(node.target as AstNode);
      const tmp = this.newTemp();
      this.emit(`  ${tmp} = ${target}::${String(node.member || 'ref')}`);
      return tmp;
    }
    if (t === 'SwitchStmt') {
      const res = this.newTemp();
      const disc = this.genExpr(node.discriminant as AstNode);
      const lEnd = this.newLabel();
      const cases = Array.isArray(node.cases)
        ? (node.cases as Array<{ test: AstNode | null; tests?: AstNode[]; statements: AstNode[] }>)
        : [];
      const caseLabels = cases.map(() => this.newLabel());
      let defaultLabel = lEnd;
      for (let i = 0; i < cases.length; i += 1) {
        const tests = Array.isArray(cases[i].tests) && cases[i].tests!.length > 0
          ? cases[i].tests!
          : (cases[i].test ? [cases[i].test!] : []);
        if (tests.length === 0) defaultLabel = caseLabels[i];
        else {
          for (const ct of tests) {
            const cv = this.genExpr(ct);
            const cmp = this.newTemp();
            this.emit(`  ${cmp} = ${disc} == ${cv}`);
            this.emit(`  if ${cmp} goto ${caseLabels[i]}`);
          }
        }
      }
      this.emit(`  goto ${defaultLabel}`);
      for (let i = 0; i < cases.length; i += 1) {
        this.emit(`${caseLabels[i]}:`);
        for (const st of cases[i].statements) {
          if (st.type === 'YieldStmt') {
            const yv = st.value ? this.genExpr(st.value as AstNode) : '0';
            this.emit(`  ${res} = ${yv}`);
          } else {
            this.genStmt(st);
          }
        }
        this.emit(`  goto ${lEnd}`);
      }
      this.emit(`${lEnd}:`);
      return res;
    }
    if (t === 'NewExpr') {
      const dims = Array.isArray(node.dimensions) ? (node.dimensions as AstNode[]) : [];
      const args = Array.isArray(node.args) ? (node.args as AstNode[]) : [];
      const dimVals = dims.map((d) => this.genExpr(d));
      for (const dv of dimVals) this.emit(`  param ${dv}`);
      for (const a of args) this.emit(`  param ${this.genExpr(a)}`);
      const tmp = this.newTemp();
      const allocType = String(node.alloc_type || 'Object');
      const dimSuffix = dimVals.length > 0 ? dimVals.map((d) => `[${d}]`).join('') : '';
      this.emit(`  ${tmp} = new ${allocType}${dimSuffix}`);
      const initNode = node.initializer as AstNode | null | undefined;
      if (initNode && initNode.type === 'InitializerList' && Array.isArray(initNode.elements)) {
        const elems = initNode.elements as AstNode[];
        for (let i = 0; i < elems.length; i += 1) {
          this.emit(`  ${tmp}[${i}] = ${this.genExpr(elems[i])}`);
        }
      }
      return tmp;
    }
    if (t === 'CastExpr') {
      return this.genExpr(node.expr as AstNode);
    }
    if (t === 'SizeofExpr') {
      const tmp = this.newTemp();
      this.emit(`  ${tmp} = sizeof`);
      return tmp;
    }
    if (t === 'LambdaExpr') {
      const tmp = this.newTemp();
      this.emit(`  ${tmp} = closure`);
      return tmp;
    }
    return '0';
  }
}

// ============================================================================
// SECTION 5: PHASE 5 MULTI-PASS CODE OPTIMIZER (SHARED TAC ENGINE)
// ============================================================================

const NUMERIC_RE = /^-?\d+(?:\.\d+)?$/;
const INT_RE = /^-?\d+$/;

function isNum(s: string): boolean {
  return NUMERIC_RE.test(s);
}

function isInt(s: string): boolean {
  return INT_RE.test(s);
}

function formatFoldedNum(val: number, wasFloat: boolean): string {
  if (!Number.isFinite(val)) return '0';
  if (!wasFloat && Number.isInteger(val)) return String(val);
  return String(Number(val.toFixed(6)));
}

function foldBinary(op: string, lStr: string, rStr: string): string | null {
  if (!isNum(lStr) || !isNum(rStr)) return null;
  const wasFloat = lStr.includes('.') || rStr.includes('.');
  const l = Number(lStr);
  const r = Number(rStr);

  switch (op) {
    case '+': return formatFoldedNum(l + r, wasFloat);
    case '-': return formatFoldedNum(l - r, wasFloat);
    case '*': return formatFoldedNum(l * r, wasFloat);
    case '/': return r !== 0 ? formatFoldedNum(wasFloat ? l / r : Math.trunc(l / r), wasFloat) : null;
    case '%': return r !== 0 && isInt(lStr) && isInt(rStr) ? String(Math.trunc(l) % Math.trunc(r)) : null;
    case '&': return isInt(lStr) && isInt(rStr) ? String(Math.trunc(l) & Math.trunc(r)) : null;
    case '|': return isInt(lStr) && isInt(rStr) ? String(Math.trunc(l) | Math.trunc(r)) : null;
    case '^': return isInt(lStr) && isInt(rStr) ? String(Math.trunc(l) ^ Math.trunc(r)) : null;
    case '<<': return isInt(lStr) && isInt(rStr) ? String(Math.trunc(l) << Math.trunc(r)) : null;
    case '>>': return isInt(lStr) && isInt(rStr) ? String(Math.trunc(l) >> Math.trunc(r)) : null;
    case '>>>': return isInt(lStr) && isInt(rStr) ? String(Math.trunc(l) >>> Math.trunc(r)) : null;
    case '==': return l === r ? '1' : '0';
    case '!=': return l !== r ? '1' : '0';
    case '<': return l < r ? '1' : '0';
    case '<=': return l <= r ? '1' : '0';
    case '>': return l > r ? '1' : '0';
    case '>=': return l >= r ? '1' : '0';
    case '&&': return l !== 0 && r !== 0 ? '1' : '0';
    case '||': return l !== 0 || r !== 0 ? '1' : '0';
    default: return null;
  }
}

function simplifyAlgebra(op: string, l: string, r: string): string | null {
  if (op === '+' && r === '0') return l;
  if (op === '+' && l === '0') return r;
  if (op === '-' && r === '0') return l;
  if (op === '-' && l === r) return '0';
  if (op === '*' && r === '1') return l;
  if (op === '*' && l === '1') return r;
  if (op === '*' && (r === '0' || l === '0')) return '0';
  if (op === '/' && r === '1') return l;
  if (op === '|' && r === '0') return l;
  if (op === '|' && l === '0') return r;
  if (op === '&' && (r === '0' || l === '0')) return '0';
  if (op === '^' && r === '0') return l;
  if (op === '^' && l === '0') return r;
  if (op === '^' && l === r) return '0';
  if ((op === '<<' || op === '>>' || op === '>>>') && r === '0') return l;
  return null;
}

function runOptimizerPhase(language: LangId, rawInstructions: string[]): PhaseResult {
  const filename = defaultFilenameForLanguage(language);
  if (rawInstructions.length === 0) {
    const diag = buildDiagnostic({
      language,
      phase: 5,
      severity: 'error',
      message: 'No intermediate code instructions available for optimization',
      filename,
      line: null,
      column: null,
      codeText: '',
      source: 'PolyCompile Optimizer',
    });
    return {
      phase_number: 5,
      phase_name: 'Code Optimization',
      status: 'FAILED',
      executed: true,
      success: false,
      description: 'No intermediate instructions available to optimize',
      result: {
        original: [],
        optimized: [],
        transformations: [],
        techniques_applied: [],
        instructions_reduced: 0,
      },
      explanation: '',
      errors: [formatDiagnosticLine(diag)],
      warnings: [],
      diagnostics: [diag],
    };
  }

  let current = [...rawInstructions];
  const transformations: string[] = [];
  const seenTransforms = new Set<string>();
  const techniqueCounts = new Map<string, number>();

  const recordTechnique = (tech: string) => {
    techniqueCounts.set(tech, (techniqueCounts.get(tech) ?? 0) + 1);
  };
  const addTransform = (tech: string, msg: string) => {
    recordTechnique(tech);
    if (!seenTransforms.has(msg)) {
      seenTransforms.add(msg);
      transformations.push(msg);
    }
  };

  // Iterative fixed-point passes (max 6)
  for (let pass = 0; pass < 6; pass += 1) {
    let changed = false;
    const nextPass: string[] = [];
    const env = new Map<string, string>();
    // Common Subexpression Elimination (CSE) cache inside current basic block: "op|left|right" -> holder var/temp
    const exprCache = new Map<string, { holder: string; left: string; right: string }>();

    const sub = (tok: string): string => env.get(tok) ?? tok;
    const invalidateVar = (varName: string) => {
      env.delete(varName);
      for (const [k, v] of env.entries()) {
        if (v === varName) env.delete(k);
      }
      for (const [exprKey, entry] of exprCache.entries()) {
        if (entry.holder === varName || entry.left === varName || entry.right === varName) {
          exprCache.delete(exprKey);
        }
      }
    };
    const clearBlockState = () => {
      env.clear();
      exprCache.clear();
    };

    let unreachable = false;

    for (const line of current) {
      const stripped = line.trim();

      // Label or structural boundary ends unreachable region and resets block state
      if (
        stripped.endsWith(':') ||
        stripped.startsWith('func ') ||
        stripped.startsWith('end ') ||
        stripped.startsWith('class ') ||
        stripped.startsWith('struct ') ||
        stripped.startsWith('enum ')
      ) {
        unreachable = false;
        clearBlockState();
        nextPass.push(line);
        continue;
      }

      // Unreachable code elimination after unconditional goto / return / throw
      if (unreachable) {
        changed = true;
        addTransform('Unreachable Code Elimination', `Unreachable Code Elimination: removed unreachable '${stripped}'`);
        continue;
      }

      if (stripped.startsWith('goto ')) {
        clearBlockState();
        nextPass.push(line);
        unreachable = true;
        continue;
      }

      if (stripped.startsWith('throw ')) {
        clearBlockState();
        nextPass.push(line);
        unreachable = true;
        continue;
      }

      if (stripped.startsWith('iffalse ') || stripped.startsWith('if ')) {
        const isIfFalse = stripped.startsWith('iffalse ');
        const m = stripped.match(/^(?:iffalse|if)\s+(\S+)\s+goto\s+(\S+)$/);
        if (m) {
          const cond = sub(m[1]);
          const target = m[2];
          if (cond !== m[1]) {
            changed = true;
            addTransform('Constant / Copy Propagation', `Propagated constant '${m[1]}' -> '${cond}' into branch`);
          }
          if (isIfFalse && isNum(cond)) {
            if (Number(cond) === 0) {
              nextPass.push(`  goto ${target}`);
              addTransform('Dead Branch Elimination', `Branch simplification: constant false -> goto ${target}`);
              unreachable = true;
            } else {
              addTransform('Dead Branch Elimination', `Dead branch elimination: removed always-true check (${cond})`);
            }
            changed = true;
            clearBlockState();
            continue;
          }
          if (!isIfFalse && isNum(cond)) {
            if (Number(cond) !== 0) {
              nextPass.push(`  goto ${target}`);
              addTransform('Dead Branch Elimination', `Branch simplification: constant true -> goto ${target}`);
              unreachable = true;
            } else {
              addTransform('Dead Branch Elimination', `Dead branch elimination: removed always-false check`);
            }
            changed = true;
            clearBlockState();
            continue;
          }
          nextPass.push(`  ${isIfFalse ? 'iffalse' : 'if'} ${cond} goto ${target}`);
          clearBlockState();
          continue;
        }
        clearBlockState();
        nextPass.push(line);
        continue;
      }

      if (stripped.startsWith('param ') || stripped.startsWith('return ') || stripped === 'return') {
        const isReturn = stripped.startsWith('return');
        const kw = isReturn ? 'return' : 'param';
        const arg = stripped.slice(kw.length).trim();
        if (arg) {
          const replaced = sub(arg);
          if (replaced !== arg) {
            changed = true;
            addTransform('Constant / Copy Propagation', `Propagated '${arg}' -> '${replaced}' in ${kw}`);
          }
          nextPass.push(`  ${kw} ${replaced}`);
        } else {
          nextPass.push(`  ${kw}`);
        }
        if (isReturn) {
          unreachable = true;
          clearBlockState();
        }
        continue;
      }

      if (stripped.includes(' = ')) {
        const eqIdx = stripped.indexOf(' = ');
        const lhs = stripped.slice(0, eqIdx).trim();
        const rhs = stripped.slice(eqIdx + 3).trim();

        // Only safe simple scalar lhs enters propagation map
        const isSimpleLhs = /^[A-Za-z_][A-Za-z0-9_]*$/.test(lhs);

        if (rhs.startsWith('call ') || rhs.startsWith('new ')) {
          clearBlockState();
          nextPass.push(`  ${lhs} = ${rhs}`);
          continue;
        }

        // Binary expression: `a op b` (supports quoted string operands such as `"Sum = " + sum`)
        const tokenPat = '(?:"(?:\\\\.|[^"\\\\])*"|\'(?:\\\\.|[^\'\\\\])*\'|\\S+)';
        const binMatch = rhs.match(new RegExp(`^(${tokenPat})\\s+(\\S+)\\s+(${tokenPat})$`));
        if (binMatch) {
          const l = sub(binMatch[1]);
          const op = binMatch[2];
          const r = sub(binMatch[3]);

          const folded = foldBinary(op, l, r);
          if (folded !== null) {
            addTransform('Constant Folding', `Constant Folding: ${l} ${op} ${r} -> ${folded}`);
            if (isSimpleLhs) {
              invalidateVar(lhs);
              env.set(lhs, folded);
            }
            nextPass.push(`  ${lhs} = ${folded}`);
            changed = true;
            continue;
          }

          const simplified = simplifyAlgebra(op, l, r);
          if (simplified !== null) {
            addTransform('Algebraic Simplification', `Algebraic Simplification: ${l} ${op} ${r} -> ${simplified}`);
            if (isSimpleLhs) {
              invalidateVar(lhs);
              env.set(lhs, simplified);
            }
            nextPass.push(`  ${lhs} = ${simplified}`);
            changed = true;
            continue;
          }

          if (l !== binMatch[1] || r !== binMatch[3]) {
            changed = true;
            addTransform('Constant / Copy Propagation', `Copy/Constant Propagation in ${lhs}`);
          }

          // Common Subexpression Elimination check
          const cseKey = `${op}|${l}|${r}`;
          const cached = exprCache.get(cseKey);
          if (isSimpleLhs && cached && cached.holder !== lhs) {
            addTransform(
              'Common Subexpression Elimination',
              `Common Subexpression Elimination: reused '${cached.holder}' for '${l} ${op} ${r}' in ${lhs}`
            );
            invalidateVar(lhs);
            env.set(lhs, cached.holder);
            nextPass.push(`  ${lhs} = ${cached.holder}`);
            changed = true;
            continue;
          }

          if (isSimpleLhs) {
            invalidateVar(lhs);
            if (l !== lhs && r !== lhs && !lhs.includes('[')) {
              exprCache.set(cseKey, { holder: lhs, left: l, right: r });
            }
          }
          nextPass.push(`  ${lhs} = ${l} ${op} ${r}`);
          continue;
        }

        // Simple copy/literal assignment `lhs = val`
        if (/^\S+$/.test(rhs)) {
          const val = sub(rhs);
          if (val !== rhs) {
            changed = true;
            addTransform('Constant / Copy Propagation', `Propagated '${rhs}' -> '${val}' into ${lhs}`);
          }
          if (isSimpleLhs) {
            invalidateVar(lhs);
            if (isNum(val) || /^[A-Za-z_][A-Za-z0-9_]*$/.test(val)) {
              env.set(lhs, val);
            }
          }
          nextPass.push(`  ${lhs} = ${val}`);
          continue;
        }

        if (isSimpleLhs) {
          invalidateVar(lhs);
        }
        nextPass.push(line);
        continue;
      }

      nextPass.push(line);
    }

    // Track side-effecting stream chains (cout/cin/cerr/clog) so DCE never eliminates C++ I/O
    const streamRoots = new Set(['cout', 'cerr', 'clog', 'cin', 'wcout', 'wcerr', 'wcin', 'std::cout', 'std::cerr', 'std::clog', 'std::cin']);
    const sideEffectTemps = new Set<string>();
    for (const line of nextPass) {
      const s = line.trim();
      const m = s.match(/^(t\d+)\s*=\s*(.+)$/);
      if (!m) continue;
      const rhs = m[2];
      if (rhs.startsWith('call ') || rhs.startsWith('new ')) {
        sideEffectTemps.add(m[1]);
        continue;
      }
      const streamMatch = rhs.match(/^(\S+)\s+(?:<<|>>)\s+/);
      if (streamMatch && (streamRoots.has(streamMatch[1]) || sideEffectTemps.has(streamMatch[1]))) {
        sideEffectTemps.add(m[1]);
      }
    }

    // Dead Temporary Elimination pass
    const usedTokens = new Set<string>();
    for (const line of nextPass) {
      const s = line.trim();
      if (s.includes(' = ')) {
        const rhs = s.slice(s.indexOf(' = ') + 3);
        for (const m of rhs.matchAll(/\bt\d+\b/g)) usedTokens.add(m[0]);
        // Also keep LHS index temporaries like arr[t0] = 5
        const lhs = s.slice(0, s.indexOf(' = '));
        if (lhs.includes('[') || lhs.includes('.') || lhs.includes('->') || lhs.startsWith('*')) {
          for (const m of lhs.matchAll(/\bt\d+\b/g)) usedTokens.add(m[0]);
        }
      } else {
        for (const m of s.matchAll(/\bt\d+\b/g)) usedTokens.add(m[0]);
      }
    }

    const pruned: string[] = [];
    for (const line of nextPass) {
      const s = line.trim();
      const m = s.match(/^(t\d+)\s*=\s*(.+)$/);
      if (m && !sideEffectTemps.has(m[1]) && !usedTokens.has(m[1])) {
        addTransform('Dead Code Elimination', `Dead Code Elimination: removed unused temporary ${m[1]}`);
        changed = true;
        continue;
      }
      pruned.push(line);
    }

    current = pruned;
    if (!changed) break;
  }

  const origCount = rawInstructions.length;
  const optCount = current.length;
  const reduced = Math.max(0, origCount - optCount);
  const langLabel = language === 'cpp' ? 'C++' : language.toUpperCase();
  const techniquesApplied = Array.from(techniqueCounts.entries()).map(([technique, count]) => ({
    technique,
    count,
  }));

  return {
    phase_number: 5,
    phase_name: 'Code Optimization',
    status: 'PASSED',
    executed: true,
    success: true,
    description:
      reduced > 0
        ? `Reduced ${langLabel} TAC from ${origCount} to ${optCount} instruction(s) (${reduced} eliminated)`
        : `Completed multi-pass optimization over ${optCount} instruction(s) (${transformations.length} transformation(s))`,
    result: {
      original: rawInstructions,
      optimized: current,
      transformations,
      techniques_applied: techniquesApplied,
      instructions_reduced: reduced,
    },
    explanation: '',
    errors: [],
    warnings: [],
    diagnostics: [],
  };
}

// ============================================================================
// SECTION 6: PHASE 6 TARGET CODE GENERATION (GCC / G++ / JAVAC+JAVAP)
// ============================================================================

const REFPTR_RE = /QWORD PTR \.refptr\.(_Z[A-Za-z0-9_]+)(?:\[rip\])?/g;

function demangleText(text: string): string {
  const cxxfilt = whichTool('c++filt');
  if (!cxxfilt) return text;
  try {
    const res = spawnSync(cxxfilt, [], { input: text, encoding: 'utf-8', timeout: 5000 });
    if (res.status === 0 && res.stdout) return res.stdout;
  } catch {
    // Ignore demangler fallback failure
  }
  return text;
}

function shortenCxxNames(line: string): string {
  return line
    .replaceAll(
      'std::basic_ostream<char, std::char_traits<char> >& std::operator<< <std::char_traits<char> >(std::basic_ostream<char, std::char_traits<char> >&, char const*)',
      'std::operator<<(ostream&, const char*)'
    )
    .replaceAll(
      'std::basic_ostream<char, std::char_traits<char> >::operator<<(std::basic_ostream<char, std::char_traits<char> >& (*)(std::basic_ostream<char, std::char_traits<char> >&))',
      'std::ostream::operator<<(endl)'
    )
    .replaceAll(
      'std::basic_ostream<char, std::char_traits<char> >::operator<<(int)',
      'std::ostream::operator<<(int)'
    )
    .replaceAll(
      'std::basic_ostream<char, std::char_traits<char> >& std::endl<char, std::char_traits<char> >(std::basic_ostream<char, std::char_traits<char> >&)',
      'std::endl'
    );
}

function formatReadableAssembly(rawAsm: string): string {
  let text = rawAsm.replace(REFPTR_RE, '$1');
  text = demangleText(text);

  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  let skipFn = false;
  let skipSection = false;
  const skipLabels = new Set(['__tcf_0', '_GLOBAL__sub_I_main']);
  const skipPrefixes = [
    '.file', '.ident', '.def', '.scl', '.type', '.endef',
    '.intel_syntax', '.align', '.space', '.lcomm', '.linkonce',
    '.seh_', '.globl', '.text',
  ];

  for (const line of lines) {
    const stripped = line.trim();
    if (skipPrefixes.some((p) => stripped.startsWith(p))) continue;
    if (stripped === 'call\t__main' || stripped === 'call __main') continue;

    if (stripped.startsWith('.section')) {
      if (stripped.includes('.refptr.') || stripped.includes('.ctors') || stripped.includes('.dtors')) {
        skipSection = true;
      }
      continue;
    }
    if (skipSection) {
      if (stripped.endsWith(':') && !stripped.startsWith('.refptr.')) skipSection = false;
      else continue;
    }
    if (stripped.endsWith(':')) {
      const lbl = stripped.slice(0, -1);
      if (lbl === 'std::piecewise_construct') continue;
      if (
        skipLabels.has(lbl) ||
        lbl.startsWith('__static_initialization_and_destruction_0') ||
        lbl.startsWith('_GLOBAL__sub_I_') ||
        lbl.startsWith('.refptr.')
      ) {
        skipFn = true;
        continue;
      }
      if (!lbl.startsWith('.L') || lbl.startsWith('.LC')) skipFn = false;
    }
    if (skipFn) continue;
    out.push(shortenCxxNames(line));
  }

  return out.join('\n').trim() || rawAsm.trim();
}

function sanitizeTempDirPath(text: string, tmpdir: string): string {
  if (!text) return text;
  const escaped = tmpdir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(`${escaped}[\\\\/]?`, 'g'), '');
}

function collectClassNames(dir: string, prefix = ''): string[] {
  const names: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      const subPrefix = prefix ? `${prefix}.${entry.name}` : entry.name;
      names.push(...collectClassNames(path.join(dir, entry.name), subPrefix));
    } else if (entry.isFile() && entry.name.endsWith('.class')) {
      const cls = entry.name.slice(0, -6);
      names.push(prefix ? `${prefix}.${cls}` : cls);
    }
  }
  return names;
}

function parseJavacErrorLines(rawErr: string, codeText: string, filename: string): CompilerDiagnostic[] {
  const diags: CompilerDiagnostic[] = [];
  for (const line of rawErr.split(/\r?\n/)) {
    const m = line.match(/^.+?:(\d+):\s*(error|warning|note):\s*(.+)$/);
    if (m) {
      const kind = m[2].toLowerCase();
      if (kind === 'note') continue;
      diags.push(
        buildDiagnostic({
          language: 'java',
          phase: 6,
          category: 'codegen',
          severity: kind === 'warning' ? 'warning' : 'error',
          message: m[3].trim(),
          filename,
          line: Number(m[1]),
          column: null,
          codeText,
          source: 'javac Backend',
        })
      );
    }
  }
  if (diags.length === 0 && rawErr.trim()) {
    diags.push(
      buildDiagnostic({
        language: 'java',
        phase: 6,
        category: 'codegen',
        severity: 'error',
        message: rawErr.trim(),
        filename,
        line: null,
        column: null,
        codeText,
        source: 'javac Backend',
      })
    );
  }
  return numberDiagnostics(diags);
}

function parseGccLineDiagnostics(language: 'c' | 'cpp', rawErr: string, codeText: string, filename: string): CompilerDiagnostic[] {
  const diags: CompilerDiagnostic[] = [];
  for (const line of rawErr.split(/\r?\n/)) {
    const m = line.match(/^.+?:(\d+):(?:(\d+):)?\s*(?:fatal )?(error|warning):\s*(.+)$/);
    if (m) {
      diags.push(
        buildDiagnostic({
          language,
          phase: 6,
          category: 'codegen',
          severity: m[3].toLowerCase() === 'warning' ? 'warning' : 'error',
          message: m[4].trim(),
          filename,
          line: Number(m[1]),
          column: m[2] ? Number(m[2]) : null,
          codeText,
          source: `${language === 'c' ? 'GCC' : 'G++'} Codegen`,
        })
      );
    }
  }
  if (diags.length === 0 && rawErr.trim()) {
    diags.push(
      buildDiagnostic({
        language,
        phase: 6,
        category: 'codegen',
        severity: 'error',
        message: rawErr.trim(),
        filename,
        line: null,
        column: null,
        codeText,
        source: `${language === 'c' ? 'GCC' : 'G++'} Codegen`,
      })
    );
  }
  return numberDiagnostics(diags);
}

function runNativeAssemblyTarget(language: 'c' | 'cpp', code: string): PhaseResult {
  const compiler = language === 'c' ? 'gcc' : 'g++';
  const ext = language === 'c' ? 'c' : 'cpp';
  const filename = defaultFilenameForLanguage(language);
  const flags =
    language === 'cpp'
      ? ['-std=c++17', '-S', '-O0', '-masm=intel', '-fno-asynchronous-unwind-tables', '-fno-ident']
      : ['-S', '-O0', '-masm=intel', '-fno-asynchronous-unwind-tables', '-fno-ident'];
  const toolLabel = language === 'cpp' ? 'g++ -std=c++17 -S -O0 -masm=intel' : 'gcc -S -O0 -masm=intel';
  const compilerPath = whichTool(compiler);

  if (!compilerPath) {
    const msg = `${compiler} not found in PATH`;
    const diag = buildDiagnostic({
      language,
      phase: 6,
      category: 'environment',
      severity: 'error',
      message: msg,
      filename,
      line: null,
      column: null,
      codeText: code,
      source: 'Toolchain Check',
    });
    return {
      phase_number: 6,
      phase_name: 'Target Code Generation',
      status: 'FAILED',
      executed: true,
      success: false,
      description: `${compiler.toUpperCase()} is not available in PATH`,
      result: { status: 'failed', assembly: null, compiler_error: msg, compiler_errors: msg, failure_reason: msg },
      explanation: '',
      errors: [msg],
      warnings: [],
      diagnostics: [diag],
    };
  }

  const tmpdir = fs.mkdtempSync(path.join(os.tmpdir(), 'polycompile-asm-'));
  try {
    const srcName = `source.${ext}`;
    const asmName = 'source.s';
    fs.writeFileSync(path.join(tmpdir, srcName), code, 'utf-8');
    const env = getSanitizedExecEnv(tmpdir);

    const proc = spawnSync(compilerPath, [...flags, '-o', asmName, srcName], {
      cwd: tmpdir,
      env,
      encoding: 'utf-8',
      timeout: 15000,
    });
    if (proc.error && (proc.error as NodeJS.ErrnoException).code === 'ETIMEDOUT') {
      const msg = `${compiler.toUpperCase()} timed out after 15s`;
      const diag = buildDiagnostic({
        language,
        phase: 6,
        category: 'codegen',
        severity: 'error',
        message: msg,
        filename,
        line: null,
        column: null,
        codeText: code,
        source: `${compiler.toUpperCase()} Codegen`,
      });
      return {
        phase_number: 6,
        phase_name: 'Target Code Generation',
        status: 'FAILED',
        executed: true,
        success: false,
        description: `${compiler.toUpperCase()} assembly generation timed out`,
        result: { status: 'failed', assembly: null, compiler_error: 'Timeout', compiler_errors: 'Timeout', failure_reason: 'Timed out after 15s' },
        explanation: '',
        errors: [msg],
        warnings: [],
        diagnostics: [diag],
      };
    }
    if (proc.status !== 0) {
      const errOut = sanitizeTempDirPath((proc.stderr || '').trim() || `${compiler} exited with code ${proc.status}`, tmpdir);
      const diags = parseGccLineDiagnostics(language, errOut, code, filename);
      return {
        phase_number: 6,
        phase_name: 'Target Code Generation',
        status: 'FAILED',
        executed: true,
        success: false,
        description: `${compiler.toUpperCase()} compilation to assembly failed`,
        result: { status: 'failed', assembly: null, compiler_error: errOut, compiler_errors: errOut, failure_reason: errOut.split('\n')[0] || 'Compilation failed' },
        explanation: '',
        errors: [errOut],
        warnings: [],
        diagnostics: diags,
      };
    }

    const cleanAssembly = formatReadableAssembly(fs.readFileSync(path.join(tmpdir, asmName), 'utf-8'));
    return {
      phase_number: 6,
      phase_name: 'Target Code Generation',
      status: 'PASSED',
      executed: true,
      success: true,
      description: `${compiler.toUpperCase()} generated ${cleanAssembly.split('\n').length} lines of x86-64 assembly`,
      result: { status: 'success', assembly: cleanAssembly, tool: toolLabel, compiler_error: null, failure_reason: null },
      explanation: '',
      errors: [],
      warnings: [],
      diagnostics: [],
    };
  } finally {
    fs.rmSync(tmpdir, { recursive: true, force: true });
  }
}

function runJavaBytecodeTarget(code: string): PhaseResult {
  const javacPath = whichTool('javac');
  const javapPath = findJavap();
  const { className, fqcn } = extractJavaEntryMeta(code);
  const filename = `${className}.java`;

  if (!javacPath) {
    const msg = `Java JDK compiler (javac) not found; real JVM bytecode generation (Phase 6) requires javac and javap. ${getJdkSearchSummary()}`;
    const diag = buildDiagnostic({
      language: 'java',
      phase: 6,
      category: 'environment',
      severity: 'error',
      message: msg,
      filename,
      line: null,
      column: null,
      codeText: code,
      source: 'Toolchain Check',
    });
    return {
      phase_number: 6,
      phase_name: 'Target Code Generation',
      status: 'FAILED',
      executed: true,
      success: false,
      description: 'javac compiler unavailable in runtime environment',
      result: {
        status: 'failed',
        bytecode: null,
        compiler_error: msg,
        compiler_errors: msg,
        failure_reason: 'JDK toolchain (javac / javap) not found',
      },
      explanation: '',
      errors: [msg],
      warnings: [],
      diagnostics: [diag],
    };
  }

  const tmpdir = fs.mkdtempSync(path.join(os.tmpdir(), 'polycompile-java-'));
  try {
    const srcName = `${className}.java`;
    fs.writeFileSync(path.join(tmpdir, srcName), code, 'utf-8');
    const env = getSanitizedExecEnv(tmpdir);

    const comp = spawnSync(javacPath, ['-encoding', 'UTF-8', '-d', '.', srcName], {
      encoding: 'utf-8',
      timeout: 15000,
      cwd: tmpdir,
      env,
    });
    if (comp.status !== 0) {
      const rawErr =
        (comp.stderr || '').trim() ||
        (comp.stdout || '').trim() ||
        comp.error?.message ||
        `javac exited with code ${comp.status}`;
      const errOut = sanitizeTempDirPath(rawErr, tmpdir);
      const diags = parseJavacErrorLines(errOut, code, filename);
      return {
        phase_number: 6,
        phase_name: 'Target Code Generation',
        status: 'FAILED',
        executed: true,
        success: false,
        description: 'javac compilation failed',
        result: { status: 'failed', bytecode: null, compiler_error: errOut, compiler_errors: errOut, failure_reason: errOut.split('\n')[0] || 'javac failed' },
        explanation: '',
        errors: [errOut],
        warnings: [],
        diagnostics: diags,
      };
    }

    const classNames = collectClassNames(tmpdir);
    if (classNames.length === 0) {
      const msg = 'javac produced no .class files from source.';
      const diag = buildDiagnostic({
        language: 'java',
        phase: 6,
        category: 'codegen',
        severity: 'error',
        message: msg,
        filename,
        line: null,
        column: null,
        codeText: code,
        source: 'javac Backend',
      });
      return {
        phase_number: 6,
        phase_name: 'Target Code Generation',
        status: 'FAILED',
        executed: true,
        success: false,
        description: 'No compiled classes produced',
        result: { status: 'failed', bytecode: null, compiler_error: msg, compiler_errors: msg, failure_reason: msg },
        explanation: '',
        errors: [msg],
        warnings: [],
        diagnostics: [diag],
      };
    }

    if (!javapPath) {
      const msg = `javac compiled ${classNames.length} .class file(s), but javap disassembler was not found in JDK bin.`;
      const diag = buildDiagnostic({
        language: 'java',
        phase: 6,
        category: 'environment',
        severity: 'error',
        message: msg,
        filename,
        line: null,
        column: null,
        codeText: code,
        source: 'Toolchain Check',
      });
      return {
        phase_number: 6,
        phase_name: 'Target Code Generation',
        status: 'FAILED',
        executed: true,
        success: false,
        description: 'javap disassembler unavailable',
        result: { status: 'failed', bytecode: null, compiler_error: msg, compiler_errors: msg, failure_reason: 'javap not found' },
        explanation: '',
        errors: [msg],
        warnings: [],
        diagnostics: [diag],
      };
    }

    const dis = spawnSync(javapPath, ['-c', '-p', '-cp', '.', ...(classNames.length > 0 ? classNames : [fqcn])], {
      cwd: tmpdir,
      env,
      encoding: 'utf-8',
      timeout: 15000,
    });
    if (dis.status !== 0) {
      const errOut = sanitizeTempDirPath((dis.stderr || '').trim() || `javap exited with code ${dis.status}`, tmpdir);
      const diag = buildDiagnostic({
        language: 'java',
        phase: 6,
        category: 'codegen',
        severity: 'error',
        message: errOut,
        filename,
        line: null,
        column: null,
        codeText: code,
        source: 'javap Disassembler',
      });
      return {
        phase_number: 6,
        phase_name: 'Target Code Generation',
        status: 'FAILED',
        executed: true,
        success: false,
        description: 'javap bytecode disassembly failed',
        result: { status: 'failed', bytecode: null, compiler_error: errOut, compiler_errors: errOut, failure_reason: errOut.split('\n')[0] || 'javap failed' },
        explanation: '',
        errors: [errOut],
        warnings: [],
        diagnostics: [diag],
      };
    }

    const bytecode = (dis.stdout || '').trim();
    return {
      phase_number: 6,
      phase_name: 'Target Code Generation',
      status: 'PASSED',
      executed: true,
      success: true,
      description: `javap disassembled ${bytecode.split('\n').length} lines of JVM bytecode across ${classNames.length} class(es)`,
      result: { status: 'success', bytecode, tool: 'javac + javap -c -p', compiler_error: null, failure_reason: null },
      explanation: '',
      errors: [],
      warnings: [],
      diagnostics: [],
    };
  } finally {
    fs.rmSync(tmpdir, { recursive: true, force: true });
  }
}

// ============================================================================
// SECTION 7: ALL 18 LANGUAGE-SPECIFIC PHASE MODULES & PIPELINE ENTRY POINTS
// ============================================================================

const C_KEYWORDS = new Set([
  'auto', 'break', 'case', 'char', 'const', 'continue', 'default', 'do', 'double',
  'else', 'enum', 'extern', 'float', 'for', 'goto', 'if', 'inline', 'int', 'long',
  'register', 'restrict', 'return', 'short', 'signed', 'sizeof', 'static', 'struct',
  'switch', 'typedef', 'union', 'unsigned', 'void', 'volatile', 'while', '_Bool',
  '_Complex', '_Imaginary', '_Alignas', '_Alignof', '_Atomic', '_Generic', '_Noreturn',
  '_Static_assert', '_Thread_local', 'bool', 'true', 'false', 'size_t',
]);

const CPP_KEYWORDS = new Set([
  ...C_KEYWORDS,
  'alignas', 'alignof', 'and', 'and_eq', 'asm', 'bitand', 'bitor', 'bool', 'catch',
  'class', 'compl', 'concept', 'consteval', 'constexpr', 'constinit', 'const_cast',
  'co_await', 'co_return', 'co_yield', 'decltype', 'delete', 'dynamic_cast', 'explicit',
  'export', 'false', 'friend', 'mutable', 'namespace', 'new', 'noexcept', 'not',
  'not_eq', 'nullptr', 'operator', 'or', 'or_eq', 'private', 'protected', 'public',
  'reinterpret_cast', 'requires', 'static_assert', 'static_cast', 'template', 'this',
  'thread_local', 'throw', 'true', 'try', 'typeid', 'typename', 'using', 'virtual',
  'wchar_t', 'xor', 'xor_eq', 'override', 'final',
]);

const JAVA_KEYWORDS = new Set([
  'abstract', 'assert', 'boolean', 'break', 'byte', 'case', 'catch', 'char', 'class',
  'const', 'continue', 'default', 'do', 'double', 'else', 'enum', 'extends', 'final',
  'finally', 'float', 'for', 'goto', 'if', 'implements', 'import', 'instanceof', 'int',
  'interface', 'long', 'native', 'new', 'package', 'private', 'protected', 'public',
  'return', 'short', 'static', 'strictfp', 'super', 'switch', 'synchronized', 'this',
  'throw', 'throws', 'transient', 'try', 'void', 'volatile', 'while', 'true', 'false',
  'null', 'var', 'record', 'sealed', 'permits', 'yield',
]);

// --- C (Phases 1..6) ---
export const C_PHASES = {
  lexical: (code: string) =>
    runLexer(code, {
      language: 'c',
      keywords: C_KEYWORDS,
      allowPreprocessor: true,
      allowRawStrings: false,
      allowTextBlocks: false,
      allowAnnotations: false,
      allowDigitQuoteSep: false,
      allowDollarId: false,
    }),
  syntax: (code: string, tokens: Token[], _nativeJava?: JavaNativeAnalysis, gccFrontend?: GccFrontendResult) =>
    runSyntaxPhase('c', code, tokens, undefined, gccFrontend),
  semantic: (ast: AstProgram, codeText = '', _nativeJava?: JavaNativeAnalysis, gccFrontend?: GccFrontendResult) =>
    runSemanticPhase('c', ast, codeText, undefined, gccFrontend),
  ir: (ast: AstProgram) => new UnifiedIRGenerator('c').generate(ast),
  optimization: (instructions: string[]) => runOptimizerPhase('c', instructions),
  target: (code: string) => runNativeAssemblyTarget('c', code),
};

// --- C++ (Phases 7..12) ---
export const CPP_PHASES = {
  lexical: (code: string) =>
    runLexer(code, {
      language: 'cpp',
      keywords: CPP_KEYWORDS,
      allowPreprocessor: true,
      allowRawStrings: true,
      allowTextBlocks: false,
      allowAnnotations: false,
      allowDigitQuoteSep: true,
      allowDollarId: false,
    }),
  syntax: (code: string, tokens: Token[], _nativeJava?: JavaNativeAnalysis, gccFrontend?: GccFrontendResult) =>
    runSyntaxPhase('cpp', code, tokens, undefined, gccFrontend),
  semantic: (ast: AstProgram, codeText = '', _nativeJava?: JavaNativeAnalysis, gccFrontend?: GccFrontendResult) =>
    runSemanticPhase('cpp', ast, codeText, undefined, gccFrontend),
  ir: (ast: AstProgram) => new UnifiedIRGenerator('cpp').generate(ast),
  optimization: (instructions: string[]) => runOptimizerPhase('cpp', instructions),
  target: (code: string) => runNativeAssemblyTarget('cpp', code),
};

// --- Java (Phases 13..18) ---
export const JAVA_PHASES = {
  lexical: (code: string) =>
    runLexer(code, {
      language: 'java',
      keywords: JAVA_KEYWORDS,
      allowPreprocessor: false,
      allowRawStrings: false,
      allowTextBlocks: true,
      allowAnnotations: true,
      allowDigitQuoteSep: false,
      allowDollarId: true,
    }),
  syntax: (code: string, tokens: Token[], nativeJava?: JavaNativeAnalysis) =>
    runSyntaxPhase('java', code, tokens, nativeJava),
  semantic: (ast: AstProgram, codeText = '', nativeJava?: JavaNativeAnalysis) =>
    runSemanticPhase('java', ast, codeText, nativeJava),
  ir: (ast: AstProgram) => new UnifiedIRGenerator('java').generate(ast),
  optimization: (instructions: string[]) => runOptimizerPhase('java', instructions),
  target: (code: string) => runJavaBytecodeTarget(code),
};

function createBlockedPhase(phaseNumber: number, haltedAtPhase: number): PhaseResult {
  const haltedName = PHASE_NAMES[haltedAtPhase] || `Phase ${haltedAtPhase}`;
  return {
    phase_number: phaseNumber,
    phase_name: PHASE_NAMES[phaseNumber] || `Phase ${phaseNumber}`,
    status: 'BLOCKED',
    executed: false,
    success: false,
    description: `Blocked: halted at Phase ${haltedAtPhase} (${haltedName})`,
    result: null,
    explanation: '',
    errors: [],
    warnings: [],
    diagnostics: [],
  };
}

function finalizeAnalyzeResponse(language: LangId, phases: PhaseResult[]): AnalyzeResponse {
  const allDiagnostics: CompilerDiagnostic[] = [];
  const allErrors: string[] = [];
  const allWarnings: string[] = [];

  for (const ph of phases) {
    if (Array.isArray(ph.diagnostics)) {
      allDiagnostics.push(...ph.diagnostics);
    }
    if (Array.isArray(ph.errors)) {
      allErrors.push(...ph.errors);
    }
    if (Array.isArray(ph.warnings)) {
      allWarnings.push(...ph.warnings);
    }
  }

  const hasFailure = phases.some((p) => p.status === 'FAILED');
  const hasWarning = !hasFailure && (phases.some((p) => p.status === 'WARNING') || allWarnings.length > 0);
  const status: 'PASSED' | 'WARNING' | 'FAILED' = hasFailure ? 'FAILED' : hasWarning ? 'WARNING' : 'PASSED';

  return {
    language,
    status,
    success: !hasFailure,
    phases,
    errors: allErrors,
    warnings: allWarnings,
    diagnostics: allDiagnostics,
    summary: buildAnalysisSummary(phases, allDiagnostics),
  };
}

function haltPipelineAt(language: LangId, phases: PhaseResult[], failedPhaseNum: number): AnalyzeResponse {
  for (let p = failedPhaseNum + 1; p <= 6; p += 1) {
    phases.push(createBlockedPhase(p, failedPhaseNum));
  }
  return finalizeAnalyzeResponse(language, phases);
}

function runPipelineForLanguage(
  language: LangId,
  modules: typeof C_PHASES,
  code: string
): AnalyzeResponse {
  const filename =
    language === 'java'
      ? `${extractJavaEntryMeta(code).className}.java`
      : defaultFilenameForLanguage(language);

  if (code.trim().length === 0) {
    const emptyDiag = buildDiagnostic({
      language,
      phase: 1,
      severity: 'error',
      message: 'Empty source input: no tokens found',
      filename,
      line: null,
      column: null,
      codeText: code,
      explanation: 'Source code is empty or contains only whitespace.',
      suggested_fix: `Enter a valid ${language === 'cpp' ? 'C++' : language.toUpperCase()} program before analyzing.`,
      source: 'PolyCompile Lexer',
    });
    const emptyPhase: PhaseResult = {
      phase_number: 1,
      phase_name: 'Lexical Analysis',
      status: 'FAILED',
      executed: true,
      success: false,
      description: 'Empty source input (0 tokens scanned)',
      result: [],
      explanation: '',
      errors: [formatDiagnosticLine(emptyDiag)],
      warnings: [],
      diagnostics: [emptyDiag],
    };

    return haltPipelineAt(language, [emptyPhase], 1);
  }

  const phases: PhaseResult[] = [];

  // Phase 1: Lexical Analysis
  const lexOut = modules.lexical(code);
  phases.push(lexOut.phase);
  if (!lexOut.phase.success) {
    return haltPipelineAt(language, phases, 1);
  }

  // Run authoritative frontend compiler once after lexical checks succeed
  const nativeJava = language === 'java' ? runNativeJavaAnalyzer(code) : undefined;
  const gccFrontend = language === 'c' || language === 'cpp' ? runGccFrontendCheck(language, code) : undefined;

  // Phase 2: Syntax Analysis
  const synOut = modules.syntax(code, lexOut.tokens, nativeJava, gccFrontend);
  if (synOut.promotedLexicalDiags && synOut.promotedLexicalDiags.length > 0) {
    const existingDiags = [...(lexOut.phase.diagnostics ?? []), ...synOut.promotedLexicalDiags];
    const numbered = numberDiagnostics(existingDiags);
    lexOut.phase.status = 'FAILED';
    lexOut.phase.success = false;
    lexOut.phase.diagnostics = numbered;
    lexOut.phase.errors = numbered.filter((d) => d.severity === 'error').map(formatDiagnosticLine);
    return haltPipelineAt(language, [lexOut.phase], 1);
  }

  phases.push(synOut.phase);
  if (!synOut.phase.success) {
    return haltPipelineAt(language, phases, 2);
  }

  // Phase 3: Semantic Analysis
  const semOut = modules.semantic(synOut.ast, code, nativeJava, gccFrontend);
  phases.push(semOut);
  if (!semOut.success) {
    return haltPipelineAt(language, phases, 3);
  }

  // Phase 4: Intermediate Code Generation
  const irOut = modules.ir(synOut.ast);
  phases.push(irOut.phase);
  if (!irOut.phase.success) {
    return haltPipelineAt(language, phases, 4);
  }

  // Phase 5: Code Optimization
  const optOut = modules.optimization(irOut.instructions);
  phases.push(optOut);
  if (!optOut.success) {
    return haltPipelineAt(language, phases, 5);
  }

  // Phase 6: Target Code Generation
  const tgtOut = modules.target(code);
  phases.push(tgtOut);

  return finalizeAnalyzeResponse(language, phases);
}

export function analyzeC(code: string): AnalyzeResponse {
  return runPipelineForLanguage('c', C_PHASES, code);
}

export function analyzeCpp(code: string): AnalyzeResponse {
  return runPipelineForLanguage('cpp', CPP_PHASES, code);
}

export function analyzeJava(code: string): AnalyzeResponse {
  return runPipelineForLanguage('java', JAVA_PHASES, code);
}
