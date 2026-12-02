from app.models.schemas import PhaseResult
from typing import List, Dict


C_KEYWORDS = {
    'auto', 'break', 'case', 'char', 'const', 'continue', 'default', 'do',
    'double', 'else', 'enum', 'extern', 'float', 'for', 'goto', 'if',
    'inline', 'int', 'long', 'register', 'restrict', 'return', 'short',
    'signed', 'sizeof', 'static', 'struct', 'switch', 'typedef', 'union',
    'unsigned', 'void', 'volatile', 'while'
}


class CLexer:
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
                "The lexer converts raw source text into a stream of tokens. "
                "Each token has a type, its text (lexeme), and its position."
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

            # Whitespace
            if ch in ' \t\r\n':
                advance()
                continue

            # Preprocessor directive
            if ch == '#':
                start = pos
                start_col = col
                while pos < n and peek() != '\n':
                    advance()
                lexeme = code[start:pos]
                add_token('PREPROCESSOR', lexeme, tok_line, tok_col)
                continue

            # Single-line comment
            if ch == '/' and peek(1) == '/':
                start = pos
                while pos < n and peek() != '\n':
                    advance()
                lexeme = code[start:pos]
                add_token('COMMENT', lexeme, tok_line, tok_col)
                continue

            # Multi-line comment
            if ch == '/' and peek(1) == '*':
                start = pos
                advance()  # /
                advance()  # *
                while pos < n - 1:
                    if peek() == '*' and peek(1) == '/':
                        advance()  # *
                        advance()  # /
                        break
                    advance()
                else:
                    self.errors.append(f"Line {tok_line}: Unterminated block comment")
                lexeme = code[start:pos]
                add_token('COMMENT', lexeme, tok_line, tok_col)
                continue

            # String literal
            if ch == '"':
                start = pos
                advance()  # opening "
                while pos < n and peek() != '"':
                    if peek() == '\\':
                        advance()  # backslash
                        if pos < n:
                            advance()  # escaped char
                    elif peek() == '\n':
                        self.errors.append(f"Line {tok_line}: Unterminated string literal")
                        break
                    else:
                        advance()
                if pos < n:
                    advance()  # closing "
                lexeme = code[start:pos]
                add_token('STRING', lexeme, tok_line, tok_col)
                continue

            # Char literal
            if ch == "'":
                start = pos
                advance()  # opening '
                if pos < n and peek() == '\\':
                    advance()  # backslash
                    if pos < n:
                        advance()  # escaped char
                elif pos < n:
                    advance()  # char
                if pos < n and peek() == "'":
                    advance()  # closing '
                else:
                    self.errors.append(f"Line {tok_line}: Unterminated char literal")
                lexeme = code[start:pos]
                add_token('CHAR', lexeme, tok_line, tok_col)
                continue

            # Number literals
            if ch.isdigit() or (ch == '.' and peek(1).isdigit()):
                start = pos
                is_float = False
                is_hex = False

                if ch == '0' and peek(1) in ('x', 'X'):
                    advance(); advance()  # 0x
                    is_hex = True
                    while pos < n and (peek() in '0123456789abcdefABCDEF' or peek() == '_'):
                        advance()
                elif ch == '0' and peek(1).isdigit():
                    # octal
                    while pos < n and peek().isdigit():
                        advance()
                else:
                    while pos < n and peek().isdigit():
                        advance()
                    if pos < n and peek() == '.':
                        is_float = True
                        advance()
                        while pos < n and peek().isdigit():
                            advance()
                    if pos < n and peek() in ('e', 'E'):
                        is_float = True
                        advance()
                        if pos < n and peek() in ('+', '-'):
                            advance()
                        while pos < n and peek().isdigit():
                            advance()

                # optional suffix: u, l, ul, ll, f, etc.
                while pos < n and peek() in 'uUlLfF':
                    advance()

                lexeme = code[start:pos]
                ttype = 'FLOAT' if is_float else 'INTEGER'
                add_token(ttype, lexeme, tok_line, tok_col)
                continue

            # Identifiers / keywords
            if ch.isalpha() or ch == '_':
                start = pos
                while pos < n and (peek().isalnum() or peek() == '_'):
                    advance()
                lexeme = code[start:pos]
                ttype = 'KEYWORD' if lexeme in C_KEYWORDS else 'IDENTIFIER'
                add_token(ttype, lexeme, tok_line, tok_col)
                continue

            # Operators and separators
            # Two-character operators first
            two = ch + peek(1)
            if two in ('==', '!=', '<=', '>=', '&&', '||', '++', '--',
                        '+=', '-=', '*=', '/=', '%=', '<<', '>>', '->', '&=', '|=', '^='):
                advance(); advance()
                add_token('OPERATOR', two, tok_line, tok_col)
                continue

            if ch in '+-*/%=<>!&|^~.':
                advance()
                add_token('OPERATOR', ch, tok_line, tok_col)
                continue

            if ch in '(){}[];,:':
                advance()
                add_token('SEPARATOR', ch, tok_line, tok_col)
                continue

            # Unknown character
            self.errors.append(f"Line {tok_line}: Unexpected character '{ch}'")
            advance()
