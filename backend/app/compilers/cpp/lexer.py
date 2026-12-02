from app.models.schemas import PhaseResult
from typing import List, Dict


CPP_KEYWORDS = {
    'auto', 'break', 'case', 'char', 'const', 'continue', 'default', 'do',
    'double', 'else', 'enum', 'extern', 'float', 'for', 'goto', 'if',
    'inline', 'int', 'long', 'register', 'restrict', 'return', 'short',
    'signed', 'sizeof', 'static', 'struct', 'switch', 'typedef', 'union',
    'unsigned', 'void', 'volatile', 'while',
    # C++ additions
    'class', 'namespace', 'public', 'private', 'protected', 'new', 'delete',
    'this', 'virtual', 'override', 'template', 'try', 'catch', 'throw',
    'using', 'bool', 'true', 'false', 'nullptr', 'string', 'cout', 'cin', 'endl',
}


class CppLexer:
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
                "The C++ lexer converts raw source text into a stream of tokens, "
                "recognizing C++ keywords, identifiers, literals, operators, and streams."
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

            if ch == '#':
                start = pos
                while pos < n and peek() != '\n':
                    advance()
                add_token('PREPROCESSOR', code[start:pos], tok_line, tok_col)
                continue

            if ch == '/' and peek(1) == '/':
                start = pos
                while pos < n and peek() != '\n':
                    advance()
                add_token('COMMENT', code[start:pos], tok_line, tok_col)
                continue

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

            if ch.isdigit() or (ch == '.' and peek(1).isdigit()):
                start = pos
                is_float = False
                if ch == '0' and peek(1) in ('x', 'X'):
                    advance(); advance()
                    while pos < n and (peek() in '0123456789abcdefABCDEF' or peek() == '_'):
                        advance()
                elif ch == '0' and peek(1).isdigit():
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
                while pos < n and peek() in 'uUlLfF':
                    advance()
                add_token('FLOAT' if is_float else 'INTEGER', code[start:pos], tok_line, tok_col)
                continue

            if ch.isalpha() or ch == '_':
                start = pos
                while pos < n and (peek().isalnum() or peek() == '_'):
                    advance()
                lexeme = code[start:pos]
                ttype = 'KEYWORD' if lexeme in CPP_KEYWORDS else 'IDENTIFIER'
                add_token(ttype, lexeme, tok_line, tok_col)
                continue

            two = ch + peek(1)
            if two in ('::', '==', '!=', '<=', '>=', '&&', '||', '++', '--',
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

            self.errors.append(f"Line {tok_line}: Unexpected character '{ch}'")
            advance()
