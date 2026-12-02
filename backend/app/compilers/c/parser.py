from app.models.schemas import PhaseResult
from typing import List, Dict, Optional, Any


class CParser:
    """Recursive-descent parser for a subset of C grammar."""

    def __init__(self):
        self.ast = None
        self.errors: List[str] = []
        self._tokens: List[Dict] = []
        self._pos: int = 0
        self._constructs: List[str] = []

    def analyze(self, code: str, tokens: List[Dict]) -> PhaseResult:
        self.errors = []
        self._constructs = []
        # Filter out preprocessor and comments
        self._tokens = [t for t in tokens if t['token_type'] not in ('PREPROCESSOR', 'COMMENT')]
        self._pos = 0

        try:
            self.ast = self._parse_program()
        except Exception as e:
            self.errors.append(str(e))
            self.ast = {'type': 'Program', 'body': []}

        stmt_count = self._count_nodes(self.ast)
        return PhaseResult(
            phase_number=2,
            phase_name="Syntax Analysis",
            success=len(self.errors) == 0,
            description=f"Parsed {stmt_count} statements, recognized {len(self._constructs)} constructs",
            result={
                'ast': self.ast,
                'constructs': self._constructs,
            },
            explanation=(
                "The parser checks grammatical structure and builds an Abstract Syntax Tree (AST). "
                "Each node represents a language construct."
            ),
            errors=self.errors,
        )

    # ── helpers ──────────────────────────────────────────────────────────────

    def _peek(self, offset=0) -> Optional[Dict]:
        idx = self._pos + offset
        return self._tokens[idx] if idx < len(self._tokens) else None

    def _current(self) -> Optional[Dict]:
        return self._peek(0)

    def _advance(self) -> Optional[Dict]:
        tok = self._current()
        self._pos += 1
        return tok

    def _check(self, ttype: str = None, lexeme: str = None) -> bool:
        tok = self._current()
        if tok is None:
            return False
        if ttype and tok['token_type'] != ttype:
            return False
        if lexeme and tok['lexeme'] != lexeme:
            return False
        return True

    def _match(self, ttype: str = None, lexeme: str = None) -> Optional[Dict]:
        if self._check(ttype, lexeme):
            return self._advance()
        return None

    def _expect(self, ttype: str, lexeme: str = None) -> Dict:
        tok = self._match(ttype, lexeme)
        if tok is None:
            cur = self._current()
            loc = f"line {cur['line']}" if cur else "EOF"
            got = cur['lexeme'] if cur else 'EOF'
            expected = lexeme or ttype
            msg = f"Expected {expected} but got '{got}' at {loc}"
            self.errors.append(msg)
            raise SyntaxError(msg)
        return tok

    def _is_type_spec(self) -> bool:
        type_keywords = {'int', 'float', 'double', 'char', 'void', 'long',
                         'short', 'unsigned', 'signed', 'struct', 'enum', 'union'}
        tok = self._current()
        if tok and tok['token_type'] == 'KEYWORD' and tok['lexeme'] in type_keywords:
            return True
        return False

    def _count_nodes(self, node) -> int:
        if isinstance(node, dict):
            return 1 + sum(self._count_nodes(v) for v in node.values())
        elif isinstance(node, list):
            return sum(self._count_nodes(item) for item in node)
        return 0

    # ── grammar ──────────────────────────────────────────────────────────────

    def _parse_program(self) -> Dict:
        body = []
        while self._current() is not None:
            try:
                decl = self._parse_top_level()
                if decl:
                    body.append(decl)
            except SyntaxError:
                # skip to semicolon or closing brace to recover
                while self._current() and self._current()['lexeme'] not in (';', '}'):
                    self._advance()
                if self._current():
                    self._advance()
        return {'type': 'Program', 'body': body}

    def _parse_top_level(self) -> Optional[Dict]:
        if not self._is_type_spec():
            tok = self._current()
            if tok:
                self.errors.append(f"Unexpected token '{tok['lexeme']}' at line {tok['line']}")
                self._advance()
            return None

        type_tok = self._parse_type_spec()

        # Could be storage class prefix before type (static, extern, etc.)
        # Collect all type qualifiers
        while self._check('KEYWORD') and self._current()['lexeme'] in ('const', 'volatile', 'static', 'extern', 'inline', 'restrict'):
            type_tok += ' ' + self._advance()['lexeme']

        name_tok = self._match('IDENTIFIER')
        if name_tok is None:
            # could be e.g. `unsigned int`
            if self._is_type_spec():
                type_tok += ' ' + self._parse_type_spec()
            name_tok = self._expect('IDENTIFIER')

        # Function definition?
        if self._check('SEPARATOR', '('):
            return self._parse_function_def(type_tok, name_tok)
        else:
            return self._parse_global_var_decl(type_tok, name_tok)

    def _parse_type_spec(self) -> str:
        tok = self._advance()
        t = tok['lexeme']
        # handle combinations like `unsigned int`, `long long`
        while self._is_type_spec():
            t += ' ' + self._advance()['lexeme']
        return t

    def _parse_function_def(self, ret_type: str, name_tok: Dict) -> Dict:
        self._constructs.append(f"FunctionDef:{name_tok['lexeme']}")
        self._expect('SEPARATOR', '(')
        params = self._parse_params()
        self._expect('SEPARATOR', ')')

        if self._check('SEPARATOR', '{'):
            body = self._parse_compound_stmt()
        else:
            # just a declaration
            self._expect('SEPARATOR', ';')
            body = None

        return {
            'type': 'FunctionDef',
            'name': name_tok['lexeme'],
            'return_type': ret_type,
            'params': params,
            'body': body,
        }

    def _parse_params(self) -> List:
        params = []
        if self._check('SEPARATOR', ')'):
            return params
        if self._check('KEYWORD', 'void') and self._peek(1) and self._peek(1)['lexeme'] == ')':
            self._advance()
            return params
        while True:
            if not self._is_type_spec():
                break
            ptype = self._parse_type_spec()
            # optional pointer
            while self._check('OPERATOR', '*'):
                self._advance()
                ptype += '*'
            pname = self._match('IDENTIFIER')
            params.append({'type': 'Param', 'param_type': ptype, 'name': pname['lexeme'] if pname else None})
            if not self._match('SEPARATOR', ','):
                break
            if self._check('OPERATOR', '.') and self._peek(1) and self._peek(1)['lexeme'] == '.' and self._peek(2) and self._peek(2)['lexeme'] == '.':
                self._advance(); self._advance(); self._advance()
                params.append({'type': 'Vararg'})
                break
        return params

    def _parse_compound_stmt(self) -> Dict:
        self._expect('SEPARATOR', '{')
        stmts = []
        while self._current() and not self._check('SEPARATOR', '}'):
            try:
                stmt = self._parse_statement()
                if stmt:
                    stmts.append(stmt)
            except SyntaxError:
                # skip to end of statement
                while self._current() and self._current()['lexeme'] not in (';', '}'):
                    self._advance()
                if self._current() and self._current()['lexeme'] == ';':
                    self._advance()
        self._expect('SEPARATOR', '}')
        return {'type': 'CompoundStmt', 'body': stmts}

    def _parse_statement(self) -> Optional[Dict]:
        tok = self._current()
        if tok is None:
            return None

        # Declaration
        if self._is_type_spec():
            return self._parse_local_decl()

        if tok['token_type'] == 'KEYWORD':
            if tok['lexeme'] == 'if':
                return self._parse_if()
            if tok['lexeme'] == 'while':
                return self._parse_while()
            if tok['lexeme'] == 'for':
                return self._parse_for()
            if tok['lexeme'] == 'return':
                return self._parse_return()
            if tok['lexeme'] == 'break':
                self._advance()
                self._expect('SEPARATOR', ';')
                return {'type': 'BreakStmt'}
            if tok['lexeme'] == 'continue':
                self._advance()
                self._expect('SEPARATOR', ';')
                return {'type': 'ContinueStmt'}
            if tok['lexeme'] == 'do':
                return self._parse_do_while()

        if tok['lexeme'] == '{':
            return self._parse_compound_stmt()

        return self._parse_expr_stmt()

    def _parse_local_decl(self) -> Dict:
        base_type = self._parse_type_spec()
        decls = []
        while True:
            var_type = base_type
            while self._check('OPERATOR', '*'):
                self._advance()
                var_type += '*'
            name_tok = self._expect('IDENTIFIER')
            init = None
            if self._match('OPERATOR', '='):
                init = self._parse_expr()
            self._constructs.append(f"VarDecl:{name_tok['lexeme']}")
            decls.append({'type': 'VarDecl', 'var_type': var_type, 'name': name_tok['lexeme'], 'init': init})
            if not self._match('SEPARATOR', ','):
                break
        self._expect('SEPARATOR', ';')
        return decls[0] if len(decls) == 1 else {'type': 'CompoundStmt', 'body': decls}

    def _parse_global_var_decl(self, var_type: str, name_tok: Dict) -> Dict:
        init = None
        if self._match('OPERATOR', '='):
            init = self._parse_expr()
        self._expect('SEPARATOR', ';')
        self._constructs.append(f"GlobalVar:{name_tok['lexeme']}")
        return {'type': 'VarDecl', 'var_type': var_type, 'name': name_tok['lexeme'], 'init': init}

    def _parse_if(self) -> Dict:
        self._expect('KEYWORD', 'if')
        self._expect('SEPARATOR', '(')
        cond = self._parse_expr()
        self._expect('SEPARATOR', ')')
        then_branch = self._parse_statement()
        else_branch = None
        if self._match('KEYWORD', 'else'):
            else_branch = self._parse_statement()
        self._constructs.append("IfStmt")
        return {'type': 'IfStmt', 'condition': cond, 'then': then_branch, 'else': else_branch}

    def _parse_while(self) -> Dict:
        self._expect('KEYWORD', 'while')
        self._expect('SEPARATOR', '(')
        cond = self._parse_expr()
        self._expect('SEPARATOR', ')')
        body = self._parse_statement()
        self._constructs.append("WhileStmt")
        return {'type': 'WhileStmt', 'condition': cond, 'body': body}

    def _parse_do_while(self) -> Dict:
        self._expect('KEYWORD', 'do')
        body = self._parse_statement()
        self._expect('KEYWORD', 'while')
        self._expect('SEPARATOR', '(')
        cond = self._parse_expr()
        self._expect('SEPARATOR', ')')
        self._expect('SEPARATOR', ';')
        self._constructs.append("DoWhileStmt")
        return {'type': 'DoWhileStmt', 'condition': cond, 'body': body}

    def _parse_for(self) -> Dict:
        self._expect('KEYWORD', 'for')
        self._expect('SEPARATOR', '(')

        # init
        if self._is_type_spec():
            init = self._parse_local_decl()
        elif self._check('SEPARATOR', ';'):
            self._advance()
            init = None
        else:
            init = self._parse_expr()
            self._expect('SEPARATOR', ';')

        # condition
        if self._check('SEPARATOR', ';'):
            cond = None
            self._advance()
        else:
            cond = self._parse_expr()
            self._expect('SEPARATOR', ';')

        # update
        if self._check('SEPARATOR', ')'):
            update = None
        else:
            update = self._parse_expr()

        self._expect('SEPARATOR', ')')
        body = self._parse_statement()
        self._constructs.append("ForStmt")
        return {'type': 'ForStmt', 'init': init, 'condition': cond, 'update': update, 'body': body}

    def _parse_return(self) -> Dict:
        self._expect('KEYWORD', 'return')
        value = None
        if not self._check('SEPARATOR', ';'):
            value = self._parse_expr()
        self._expect('SEPARATOR', ';')
        return {'type': 'ReturnStmt', 'value': value}

    def _parse_expr_stmt(self) -> Dict:
        if self._check('SEPARATOR', ';'):
            self._advance()
            return {'type': 'EmptyStmt'}
        expr = self._parse_expr()
        self._expect('SEPARATOR', ';')
        return {'type': 'ExprStmt', 'expr': expr}

    # ── expressions ──────────────────────────────────────────────────────────

    def _parse_expr(self) -> Dict:
        return self._parse_assignment()

    def _parse_assignment(self) -> Dict:
        left = self._parse_logical_or()
        assign_ops = {'=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^='}
        tok = self._current()
        if tok and tok['token_type'] == 'OPERATOR' and tok['lexeme'] in assign_ops:
            op = self._advance()['lexeme']
            right = self._parse_assignment()
            name = left.get('name', '') if left.get('type') == 'Identifier' else ''
            return {'type': 'Assign', 'target': left, 'op': op, 'value': right}
        return left

    def _parse_logical_or(self) -> Dict:
        left = self._parse_logical_and()
        while self._check('OPERATOR', '||'):
            op = self._advance()['lexeme']
            right = self._parse_logical_and()
            left = {'type': 'BinaryOp', 'op': op, 'left': left, 'right': right}
        return left

    def _parse_logical_and(self) -> Dict:
        left = self._parse_equality()
        while self._check('OPERATOR', '&&'):
            op = self._advance()['lexeme']
            right = self._parse_equality()
            left = {'type': 'BinaryOp', 'op': op, 'left': left, 'right': right}
        return left

    def _parse_equality(self) -> Dict:
        left = self._parse_comparison()
        while self._current() and self._current()['token_type'] == 'OPERATOR' and self._current()['lexeme'] in ('==', '!='):
            op = self._advance()['lexeme']
            right = self._parse_comparison()
            left = {'type': 'BinaryOp', 'op': op, 'left': left, 'right': right}
        return left

    def _parse_comparison(self) -> Dict:
        left = self._parse_additive()
        while self._current() and self._current()['token_type'] == 'OPERATOR' and self._current()['lexeme'] in ('<', '>', '<=', '>='):
            op = self._advance()['lexeme']
            right = self._parse_additive()
            left = {'type': 'BinaryOp', 'op': op, 'left': left, 'right': right}
        return left

    def _parse_additive(self) -> Dict:
        left = self._parse_multiplicative()
        while self._current() and self._current()['token_type'] == 'OPERATOR' and self._current()['lexeme'] in ('+', '-'):
            op = self._advance()['lexeme']
            right = self._parse_multiplicative()
            left = {'type': 'BinaryOp', 'op': op, 'left': left, 'right': right}
        return left

    def _parse_multiplicative(self) -> Dict:
        left = self._parse_unary()
        while self._current() and self._current()['token_type'] == 'OPERATOR' and self._current()['lexeme'] in ('*', '/', '%'):
            op = self._advance()['lexeme']
            right = self._parse_unary()
            left = {'type': 'BinaryOp', 'op': op, 'left': left, 'right': right}
        return left

    def _parse_unary(self) -> Dict:
        tok = self._current()
        if tok and tok['token_type'] == 'OPERATOR' and tok['lexeme'] in ('!', '-', '~', '++', '--', '&', '*'):
            op = self._advance()['lexeme']
            operand = self._parse_unary()
            return {'type': 'UnaryOp', 'op': op, 'operand': operand}
        if tok and tok['token_type'] == 'KEYWORD' and tok['lexeme'] == 'sizeof':
            self._advance()
            if self._check('SEPARATOR', '('):
                self._advance()
                if self._is_type_spec():
                    t = self._parse_type_spec()
                    self._expect('SEPARATOR', ')')
                    return {'type': 'SizeofType', 'operand_type': t}
                else:
                    expr = self._parse_expr()
                    self._expect('SEPARATOR', ')')
                    return {'type': 'Sizeof', 'operand': expr}
            else:
                operand = self._parse_unary()
                return {'type': 'Sizeof', 'operand': operand}
        return self._parse_postfix()

    def _parse_postfix(self) -> Dict:
        node = self._parse_primary()
        while True:
            if self._check('OPERATOR', '++'):
                self._advance()
                node = {'type': 'PostfixOp', 'op': '++', 'operand': node}
            elif self._check('OPERATOR', '--'):
                self._advance()
                node = {'type': 'PostfixOp', 'op': '--', 'operand': node}
            elif self._check('SEPARATOR', '('):
                self._advance()
                args = self._parse_args()
                self._expect('SEPARATOR', ')')
                name = node.get('name', '') if isinstance(node, dict) else ''
                self._constructs.append(f"FunctionCall:{name}")
                node = {'type': 'FunctionCall', 'name': name, 'callee': node, 'args': args}
            elif self._check('SEPARATOR', '['):
                self._advance()
                idx = self._parse_expr()
                self._expect('SEPARATOR', ']')
                node = {'type': 'ArrayAccess', 'array': node, 'index': idx}
            elif self._check('OPERATOR', '.'):
                self._advance()
                field = self._expect('IDENTIFIER')
                node = {'type': 'MemberAccess', 'object': node, 'field': field['lexeme']}
            elif self._check('OPERATOR', '->'):
                self._advance()
                field = self._expect('IDENTIFIER')
                node = {'type': 'PtrMemberAccess', 'object': node, 'field': field['lexeme']}
            else:
                break
        return node

    def _parse_args(self) -> List:
        args = []
        if self._check('SEPARATOR', ')'):
            return args
        args.append(self._parse_expr())
        while self._match('SEPARATOR', ','):
            args.append(self._parse_expr())
        return args

    def _parse_primary(self) -> Dict:
        tok = self._current()
        if tok is None:
            msg = "Unexpected EOF in expression"
            self.errors.append(msg)
            raise SyntaxError(msg)

        if tok['token_type'] == 'INTEGER':
            self._advance()
            try:
                val = int(tok['lexeme'].rstrip('uUlL'), 0)
            except Exception:
                val = 0
            return {'type': 'IntLiteral', 'value': val}

        if tok['token_type'] == 'FLOAT':
            self._advance()
            try:
                val = float(tok['lexeme'].rstrip('fFlL'))
            except Exception:
                val = 0.0
            return {'type': 'FloatLiteral', 'value': val}

        if tok['token_type'] == 'STRING':
            self._advance()
            return {'type': 'StringLiteral', 'value': tok['lexeme']}

        if tok['token_type'] == 'CHAR':
            self._advance()
            return {'type': 'CharLiteral', 'value': tok['lexeme']}

        if tok['token_type'] == 'IDENTIFIER':
            self._advance()
            return {'type': 'Identifier', 'name': tok['lexeme']}

        if tok['lexeme'] == '(':
            self._advance()
            # cast expression check
            if self._is_type_spec():
                t = self._parse_type_spec()
                if self._check('SEPARATOR', ')'):
                    self._advance()
                    operand = self._parse_unary()
                    return {'type': 'Cast', 'cast_type': t, 'operand': operand}
                # not a cast, treat as grouped expr with type spec identifier
                self._pos -= len(t.split())  # rough rewind
            expr = self._parse_expr()
            self._expect('SEPARATOR', ')')
            return expr

        # fallback: skip unknown token
        self.errors.append(f"Unexpected token '{tok['lexeme']}' at line {tok['line']}")
        self._advance()
        return {'type': 'ErrorNode', 'lexeme': tok['lexeme']}
