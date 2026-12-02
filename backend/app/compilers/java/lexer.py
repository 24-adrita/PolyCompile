from app.models.schemas import PhaseResult
from typing import List, Dict

JAVA_KEYWORDS = {
    'abstract', 'assert', 'boolean', 'break', 'byte', 'case', 'catch', 'char',
    'class', 'const', 'continue', 'default', 'do', 'double', 'else', 'enum',
    'extends', 'final', 'finally', 'float', 'for', 'goto', 'if', 'implements',
    'import', 'instanceof', 'int', 'interface', 'long', 'native', 'new',
    'package', 'private', 'protected', 'public', 'return', 'short', 'static',
    'strictfp', 'super', 'switch', 'synchronized', 'this', 'throw', 'throws',
    'transient', 'try', 'void', 'volatile', 'while', 'true', 'false', 'null'
}

class JavaLexer:
    def __init__(self):
        self.tokens: List[Dict] = []
        self.errors: List[str] = []

    def analyze(self, code: str) -> PhaseResult:
        self.tokens = []
        self.errors = []
        self._tokenize(code)

        return PhaseResult(
            phase_number=1,
            phase_name="Lexical Analysis",
            success=len(self.errors) == 0,
            description=f"Scanned {len(code)} characters, produced {len(self.tokens)} tokens",
            result=[
                {"token_type": t["token_type"], "lexeme": t["lexeme"],
                 "line": t["line"], "column": t["column"]}
                for t in self.tokens
            ],
            explanation=(
                "The Java lexer scans source text character by character into a sequence of tokens, "
                "identifying keywords, identifiers, literals, operators, and punctuation."
            ),
            errors=self.errors,
        )

    def _tokenize(self, code: str):
        pos = 0
        line = 1
        col = 1
        n = len(code)

        def peek(offset=0):
            idx = pos + offset
            return code[idx] if idx < n else ''

        def advance():
            nonlocal pos, line, col
            ch = code[pos]
            pos += 1
            if ch == '\n':
                line += 1
                col = 1
            else:
                col += 1
            return ch

        def add_token(ttype, lexeme, tok_line, tok_col):
            self.tokens.append({
                "token_type": ttype,
                "lexeme": lexeme,
                "line": tok_line,
                "column": tok_col,
            })

        while pos < n:
            tok_line = line
            tok_col = col
            ch = peek()

            if ch in ' \t\r\n':
                advance()
                continue

            # Single-line comment
            if ch == '/' and peek(1) == '/':
                start = pos
                while pos < n and peek() != '\n':
                    advance()
                add_token('COMMENT', code[start:pos], tok_line, tok_col)
                continue

            # Multi-line comment
            if ch == '/' and peek(1) == '*':
                start = pos
                advance(); advance()
                while pos < n - 1:
                    if peek() == '*' and peek(1) == '/':
                        advance(); advance()
                        break
                    advance()
                else:
                    self.errors.append(f"Line {tok_line}: Unterminated block comment")
                add_token('COMMENT', code[start:pos], tok_line, tok_col)
                continue

            # String literal
            if ch == '"':
                start = pos
                advance()
                while pos < n and peek() != '"':
                    if peek() == '\\':
                        advance()
                        if pos < n:
                            advance()
                    elif peek() == '\n':
                        self.errors.append(f"Line {tok_line}: Unterminated string literal")
                        break
                    else:
                        advance()
                if pos < n:
                    advance()
                add_token('STRING', code[start:pos], tok_line, tok_col)
                continue

            # Char literal
            if ch == "'":
                start = pos
                advance()
                if pos < n and peek() == '\\':
                    advance()
                    if pos < n:
                        advance()
                elif pos < n:
                    advance()
                if pos < n and peek() == "'":
                    advance()
                else:
                    self.errors.append(f"Line {tok_line}: Unterminated char literal")
                add_token('CHAR', code[start:pos], tok_line, tok_col)
                continue

            # Numbers
            if ch.isdigit() or (ch == '.' and peek(1).isdigit()):
                start = pos
                is_float = False
                if ch == '0' and peek(1) in ('x', 'X'):
                    advance(); advance()
                    while pos < n and (peek() in '0123456789abcdefABCDEF' or peek() == '_'):
                        advance()
                elif ch == '0' and peek(1) in ('b', 'B'):
                    advance(); advance()
                    while pos < n and (peek() in '01' or peek() == '_'):
                        advance()
                else:
                    while pos < n and (peek().isdigit() or peek() == '_'):
                        advance()
                    if pos < n and peek() == '.':
                        is_float = True
                        advance()
                        while pos < n and (peek().isdigit() or peek() == '_'):
                            advance()
                    if pos < n and peek() in ('e', 'E'):
                        is_float = True
                        advance()
                        if pos < n and peek() in ('+', '-'):
                            advance()
                        while pos < n and (peek().isdigit() or peek() == '_'):
                            advance()
                while pos < n and peek() in 'lLfFdD':
                    if peek() in 'fFdD':
                        is_float = True
                    advance()
                add_token('FLOAT' if is_float else 'INTEGER', code[start:pos], tok_line, tok_col)
                continue

            # Identifiers & keywords
            if ch.isalpha() or ch in ('_', '$'):
                start = pos
                while pos < n and (peek().isalnum() or peek() in ('_', '$')):
                    advance()
                lexeme = code[start:pos]
                ttype = 'KEYWORD' if lexeme in JAVA_KEYWORDS else 'IDENTIFIER'
                add_token(ttype, lexeme, tok_line, tok_col)
                continue

            # Multi-character operators
            three = ch + peek(1) + peek(2)
            if three in ('>>>', '>>=', '<<='):
                advance(); advance(); advance()
                add_token('OPERATOR', three, tok_line, tok_col)
                continue

            two = ch + peek(1)
            if two in ('==', '!=', '<=', '>=', '&&', '||', '++', '--',
                        '+=', '-=', '*=', '/=', '%=', '<<', '>>', '&=', '|=', '^='):
                advance(); advance()
                add_token('OPERATOR', two, tok_line, tok_col)
                continue

            if ch in '+-*/%=<>!&|^~':
                advance()
                add_token('OPERATOR', ch, tok_line, tok_col)
                continue

            if ch in '(){}[];,:.':
                advance()
                add_token('SEPARATOR', ch, tok_line, tok_col)
                continue

            self.errors.append(f"Line {tok_line}: Unexpected character '{ch}'")
            advance()
