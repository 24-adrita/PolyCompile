from app.models.schemas import PhaseResult
from typing import List, Dict, Optional, Any


class JavaParser:
    """Recursive-descent parser for a subset of Java grammar."""

    def __init__(self):
        self.ast = None
        self.errors: List[str] = []
        self._tokens: List[Dict] = []
        self._pos: int = 0
        self._constructs: List[str] = []

    def analyze(self, code: str, tokens: List[Dict]) -> PhaseResult:
        self.errors = []
        self._constructs = []
        self._tokens = [t for t in tokens if t['token_type'] not in ('COMMENT',)]
        self._pos = 0

        try:
            self.ast = self._parse_compilation_unit()
        except Exception as e:
            self.errors.append(str(e))
            self.ast = {'type': 'CompilationUnit', 'classes': []}

        stmt_count = self._count_nodes(self.ast)
        return PhaseResult(
            phase_number=2,
            phase_name="Syntax Analysis",
            success=len(self.errors) == 0,
            description=f"Parsed {stmt_count} statements/nodes, recognized {len(self._constructs)} constructs",
            result={
                'ast': self.ast,
                'constructs': self._constructs,
            },
            explanation=(
                "The Java parser checks grammatical structure according to Java grammar subset "
                "and produces an Abstract Syntax Tree (AST)."
            ),
            errors=self.errors,
        )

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

    def _count_nodes(self, node) -> int:
        if isinstance(node, dict):
            return 1 + sum(self._count_nodes(v) for v in node.values())
        elif isinstance(node, list):
            return sum(self._count_nodes(item) for item in node)
        return 0

    def _parse_compilation_unit(self) -> Dict:
        classes = []
        while self._current() is not None:
            try:
                # Skip package/import declarations if present
                if self._check('KEYWORD', 'package') or self._check('KEYWORD', 'import'):
                    while self._current() and self._current()['lexeme'] != ';':
                        self._advance()
                    if self._current():
                        self._advance()
                    continue

                cls_node = self._parse_class_declaration()
                if cls_node:
                    classes.append(cls_node)
            except SyntaxError:
                while self._current() and self._current()['lexeme'] not in (';', '}'):
                    self._advance()
                if self._current():
                    self._advance()
        return {'type': 'CompilationUnit', 'classes': classes}

    def _parse_class_declaration(self) -> Optional[Dict]:
        modifiers = []
        while self._current() and self._current()['lexeme'] in ('public', 'protected', 'private', 'static', 'abstract', 'final'):
            modifiers.append(self._advance()['lexeme'])

        if not self._check('KEYWORD', 'class'):
            tok = self._advance()
            if tok:
                self.errors.append(f"Expected class declaration, got '{tok['lexeme']}'")
            return None

        self._advance()  # 'class'
        name_tok = self._expect('IDENTIFIER')
        class_name = name_tok['lexeme']
        self._constructs.append(f"Class:{class_name}")

        # Optional extends / implements
        if self._match('KEYWORD', 'extends'):
            self._advance()
        if self._match('KEYWORD', 'implements'):
            self._advance()
            while self._match('SEPARATOR', ','):
                self._advance()

        self._expect('SEPARATOR', '{')
        members = []
        while self._current() and not self._check('SEPARATOR', '}'):
            try:
                mem = self._parse_class_member()
                if mem:
                    members.append(mem)
            except SyntaxError:
                while self._current() and self._current()['lexeme'] not in (';', '}'):
                    self._advance()
                if self._current() and self._current()['lexeme'] == ';':
                    self._advance()

        self._expect('SEPARATOR', '}')
        return {
            'type': 'ClassDeclaration',
            'name': class_name,
            'modifiers': modifiers,
            'members': members,
        }

    def _parse_class_member(self) -> Optional[Dict]:
        modifiers = []
        while self._current() and self._current()['lexeme'] in ('public', 'protected', 'private', 'static', 'final', 'abstract', 'synchronized'):
            modifiers.append(self._advance()['lexeme'])

        ret_type = self._parse_type()
        name_tok = self._expect('IDENTIFIER')
        name = name_tok['lexeme']

        # Method vs field
        if self._check('SEPARATOR', '('):
            self._constructs.append(f"Method:{name}")
            self._advance()  # (
            params = self._parse_params()
            self._expect('SEPARATOR', ')')

            # throws?
            if self._match('KEYWORD', 'throws'):
                while self._current() and self._current()['lexeme'] not in (';', '{'):
                    self._advance()

            if self._check('SEPARATOR', '{'):
                body = self._parse_block()
            else:
                self._expect('SEPARATOR', ';')
                body = None

            return {
                'type': 'MethodDeclaration',
                'name': name,
                'return_type': ret_type,
                'modifiers': modifiers,
                'params': params,
                'body': body,
            }
        else:
            # Field declaration
            init = None
            if self._match('OPERATOR', '='):
                init = self._parse_expr()
            self._expect('SEPARATOR', ';')
            self._constructs.append(f"Field:{name}")
            return {
                'type': 'FieldDeclaration',
                'name': name,
                'field_type': ret_type,
                'modifiers': modifiers,
                'init': init,
            }

    def _parse_type(self) -> str:
        tok = self._advance()
        t = tok['lexeme'] if tok else 'void'
        # Check array brackets
        while self._check('SEPARATOR', '[') and self._peek(1) and self._peek(1)['lexeme'] == ']':
            self._advance(); self._advance()
            t += '[]'
        return t

    def _parse_params(self) -> List[Dict]:
        params = []
        if self._check('SEPARATOR', ')'):
            return params
        while True:
            ptype = self._parse_type()
            # Varargs
            if self._check('SEPARATOR', '.') and self._peek(1) and self._peek(1)['lexeme'] == '.' and self._peek(2) and self._peek(2)['lexeme'] == '.':
                self._advance(); self._advance(); self._advance()
                ptype += '...'
            pname = self._expect('IDENTIFIER')
            # Bracket after param name: String args[]
            while self._check('SEPARATOR', '[') and self._peek(1) and self._peek(1)['lexeme'] == ']':
                self._advance(); self._advance()
                ptype += '[]'
            params.append({'type': 'Param', 'param_type': ptype, 'name': pname['lexeme']})
            if not self._match('SEPARATOR', ','):
                break
        return params

    def _parse_block(self) -> Dict:
        self._expect('SEPARATOR', '{')
        stmts = []
        while self._current() and not self._check('SEPARATOR', '}'):
            try:
                stmt = self._parse_statement()
                if stmt:
                    stmts.append(stmt)
            except SyntaxError:
                while self._current() and self._current()['lexeme'] not in (';', '}'):
                    self._advance()
                if self._current() and self._current()['lexeme'] == ';':
                    self._advance()
        self._expect('SEPARATOR', '}')
        return {'type': 'Block', 'body': stmts}

    def _is_type_token(self) -> bool:
        type_keywords = {'int', 'float', 'double', 'char', 'void', 'long', 'short', 'boolean', 'byte', 'String'}
        tok = self._current()
        if not tok:
            return False
        if tok['lexeme'] in type_keywords:
            return True
        # Check if IDENTIFIER followed by IDENTIFIER (e.g. Object x)
        if tok['token_type'] == 'IDENTIFIER':
            nxt = self._peek(1)
            if nxt and (nxt['token_type'] == 'IDENTIFIER' or (nxt['lexeme'] == '[' and self._peek(2) and self._peek(2)['lexeme'] == ']')):
                return True
        return False

    def _parse_statement(self) -> Optional[Dict]:
        tok = self._current()
        if not tok:
            return None

        if self._is_type_token():
            return self._parse_local_var_decl()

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

        if tok['lexeme'] == '{':
            return self._parse_block()

        # Handle System.out.println / print directly or as expr statement
        return self._parse_expr_stmt()

    def _parse_local_var_decl(self) -> Dict:
        vtype = self._parse_type()
        decls = []
        while True:
            name_tok = self._expect('IDENTIFIER')
            init = None
            if self._match('OPERATOR', '='):
                init = self._parse_expr()
            self._constructs.append(f"VarDecl:{name_tok['lexeme']}")
            decls.append({'type': 'VarDecl', 'var_type': vtype, 'name': name_tok['lexeme'], 'init': init})
            if not self._match('SEPARATOR', ','):
                break
        self._expect('SEPARATOR', ';')
        return decls[0] if len(decls) == 1 else {'type': 'Block', 'body': decls}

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

    def _parse_for(self) -> Dict:
        self._expect('KEYWORD', 'for')
        self._expect('SEPARATOR', '(')
        if self._is_type_token():
            init = self._parse_local_var_decl()
        elif self._check('SEPARATOR', ';'):
            self._advance()
            init = None
        else:
            init = self._parse_expr()
            self._expect('SEPARATOR', ';')
        cond = None if self._check('SEPARATOR', ';') else self._parse_expr()
        self._expect('SEPARATOR', ';')
        update = None if self._check('SEPARATOR', ')') else self._parse_expr()
        self._expect('SEPARATOR', ')')
        body = self._parse_statement()
        self._constructs.append("ForStmt")
        return {'type': 'ForStmt', 'init': init, 'condition': cond, 'update': update, 'body': body}

    def _parse_return(self) -> Dict:
        self._expect('KEYWORD', 'return')
        val = None if self._check('SEPARATOR', ';') else self._parse_expr()
        self._expect('SEPARATOR', ';')
        return {'type': 'ReturnStmt', 'value': val}

    def _parse_expr_stmt(self) -> Dict:
        if self._check('SEPARATOR', ';'):
            self._advance()
            return {'type': 'EmptyStmt'}
        expr = self._parse_expr()
        self._expect('SEPARATOR', ';')
        return {'type': 'ExprStmt', 'expr': expr}

    def _parse_expr(self) -> Dict:
        return self._parse_assignment()

    def _parse_assignment(self) -> Dict:
        left = self._parse_logical_or()
        assign_ops = {'=', '+=', '-=', '*=', '/=', '%='}
        tok = self._current()
        if tok and tok['token_type'] == 'OPERATOR' and tok['lexeme'] in assign_ops:
            op = self._advance()['lexeme']
            right = self._parse_assignment()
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
        if tok and tok['token_type'] == 'OPERATOR' and tok['lexeme'] in ('!', '-', '~', '++', '--'):
            op = self._advance()['lexeme']
            return {'type': 'UnaryOp', 'op': op, 'operand': self._parse_unary()}
        return self._parse_postfix()

    def _parse_postfix(self) -> Dict:
        node = self._parse_primary()
        while True:
            if self._check('OPERATOR', '++') or self._check('OPERATOR', '--'):
                op = self._advance()['lexeme']
                node = {'type': 'PostfixOp', 'op': op, 'operand': node}
            elif self._check('SEPARATOR', '('):
                self._advance()
                args = self._parse_args()
                self._expect('SEPARATOR', ')')
                name = node.get('name', '') if isinstance(node, dict) else ''
                self._constructs.append(f"MethodCall:{name}")
                node = {'type': 'MethodCall', 'callee': node, 'name': name, 'args': args}
            elif self._check('SEPARATOR', '['):
                self._advance()
                idx = self._parse_expr()
                self._expect('SEPARATOR', ']')
                node = {'type': 'ArrayAccess', 'array': node, 'index': idx}
            elif self._check('SEPARATOR', '.'):
                self._advance()
                field = self._expect('IDENTIFIER')
                # Check for member access or chained call
                node = {'type': 'MemberAccess', 'object': node, 'field': field['lexeme']}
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
        if not tok:
            msg = "Unexpected EOF in expression"
            self.errors.append(msg)
            raise SyntaxError(msg)

        if tok['token_type'] == 'INTEGER':
            self._advance()
            try:
                val = int(tok['lexeme'].rstrip('lL'), 0)
            except Exception:
                val = 0
            return {'type': 'IntLiteral', 'value': val}

        if tok['token_type'] == 'FLOAT':
            self._advance()
            try:
                val = float(tok['lexeme'].rstrip('fFdD'))
            except Exception:
                val = 0.0
            return {'type': 'FloatLiteral', 'value': val}

        if tok['token_type'] == 'STRING':
            self._advance()
            return {'type': 'StringLiteral', 'value': tok['lexeme']}

        if tok['token_type'] == 'CHAR':
            self._advance()
            return {'type': 'CharLiteral', 'value': tok['lexeme']}

        if tok['token_type'] == 'KEYWORD' and tok['lexeme'] in ('true', 'false'):
            self._advance()
            return {'type': 'BoolLiteral', 'value': tok['lexeme'] == 'true'}

        if tok['token_type'] == 'KEYWORD' and tok['lexeme'] == 'null':
            self._advance()
            return {'type': 'NullLiteral'}

        if tok['token_type'] in ('IDENTIFIER', 'KEYWORD'):
            # Some keywords can act as identifiers in AST context: System, out, println, print, String
            self._advance()
            return {'type': 'Identifier', 'name': tok['lexeme']}

        if tok['lexeme'] == '(':
            self._advance()
            expr = self._parse_expr()
            self._expect('SEPARATOR', ')')
            return expr

        self.errors.append(f"Unexpected token '{tok['lexeme']}' at line {tok['line']}")
        self._advance()
        return {'type': 'ErrorNode', 'lexeme': tok['lexeme']}
