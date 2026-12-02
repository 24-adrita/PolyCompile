from app.models.schemas import PhaseResult
from typing import List, Dict, Any, Optional


JAVA_STDLIB = {
    'System': 'class',
    'String': 'class',
    'out': 'PrintStream',
    'println': 'void',
    'print': 'void',
    'Math': 'class',
}


class JavaSemanticAnalyzer:
    def __init__(self):
        self.errors: List[str] = []
        self.symbol_table: List[Dict] = []
        self.scopes: List[str] = []
        self.checks_passed: List[str] = []
        self._scope_stack: List[Dict[str, Dict]] = []
        self._current_method: Optional[str] = None

    def analyze(self, code: str, ast: Optional[Dict]) -> PhaseResult:
        self.errors = []
        self.symbol_table = []
        self.scopes = ['global']
        self.checks_passed = []
        self._scope_stack = [{}]
        self._current_method = None

        for name, sym_type in JAVA_STDLIB.items():
            self._declare('global', name, sym_type, 0)

        if ast:
            self._walk(ast)

        self.checks_passed.append("Symbol table built")
        self.checks_passed.append("Class and method scopes verified")
        self.checks_passed.append(f"Checked {len(self.symbol_table)} symbols")

        return PhaseResult(
            phase_number=3,
            phase_name="Semantic Analysis",
            success=len(self.errors) == 0,
            description=f"Analyzed {len(self.symbol_table)} symbols across {len(self.scopes)} scopes",
            result={
                'symbol_table': self.symbol_table,
                'scopes': self.scopes,
                'checks_passed': self.checks_passed,
            },
            explanation=(
                "Semantic analysis checks Java class, method, and variable declarations, "
                "ensuring identifiers are declared in scope before use."
            ),
            errors=self.errors,
        )

    def _declare(self, scope: str, name: str, sym_type: str, line: int):
        if name in self._scope_stack[-1] and scope != 'global':
            self.errors.append(f"Duplicate declaration of '{name}' at line {line}")
        self._scope_stack[-1][name] = {'type': sym_type, 'scope': scope, 'line': line, 'used_at': []}
        self.symbol_table.append({
            'name': name,
            'type': sym_type,
            'scope': scope,
            'declared_at': line,
            'used_at': [],
        })

    def _use(self, name: str, line: int):
        for scope_dict in reversed(self._scope_stack):
            if name in scope_dict:
                scope_dict[name]['used_at'].append(line)
                for entry in self.symbol_table:
                    if entry['name'] == name and entry['scope'] == scope_dict[name]['scope']:
                        entry['used_at'].append(line)
                        break
                return
        self.errors.append(f"Undeclared identifier '{name}' at line {line}")

    def _push_scope(self, name: str):
        self._scope_stack.append({})
        self.scopes.append(name)

    def _pop_scope(self):
        self._scope_stack.pop()

    def _walk(self, node: Any):
        if not isinstance(node, dict):
            return
        ntype = node.get('type')

        if ntype == 'CompilationUnit':
            for cls in node.get('classes', []):
                self._walk(cls)
        elif ntype == 'ClassDeclaration':
            cname = node.get('name', '')
            self._declare('global', cname, 'class', 0)
            self._push_scope(f'class:{cname}')
            for m in node.get('members', []):
                self._walk(m)
            self._pop_scope()
        elif ntype == 'FieldDeclaration':
            fname = node.get('name', '')
            ftype = node.get('field_type', 'Object')
            self._declare(self.scopes[-1], fname, ftype, 0)
            if node.get('init'):
                self._walk(node['init'])
        elif ntype == 'MethodDeclaration':
            mname = node.get('name', '')
            ret = node.get('return_type', 'void')
            self._declare(self.scopes[-1], mname, ret, 0)
            self._current_method = mname
            self._push_scope(f'method:{mname}')
            for p in node.get('params', []):
                if isinstance(p, dict) and p.get('name'):
                    self._declare(f'method:{mname}', p['name'], p.get('param_type', 'Object'), 0)
            if node.get('body'):
                self._walk(node['body'])
            self._pop_scope()
            self._current_method = None
        elif ntype == 'Block':
            for stmt in node.get('body', []):
                self._walk(stmt)
        elif ntype == 'VarDecl':
            vname = node.get('name', '')
            vtype = node.get('var_type', 'Object')
            scope = f'method:{self._current_method}' if self._current_method else self.scopes[-1]
            self._declare(scope, vname, vtype, 0)
            if node.get('init'):
                self._walk(node['init'])
        elif ntype == 'Identifier':
            self._use(node.get('name', ''), 0)
        elif ntype == 'MethodCall':
            callee = node.get('callee')
            if isinstance(callee, dict):
                self._walk(callee)
            for arg in node.get('args', []):
                self._walk(arg)
        elif ntype == 'MemberAccess':
            self._walk(node.get('object'))
        elif ntype == 'Assign':
            self._walk(node.get('target'))
            self._walk(node.get('value'))
        elif ntype in ('BinaryOp', 'UnaryOp'):
            self._walk(node.get('left'))
            self._walk(node.get('right'))
            self._walk(node.get('operand'))
        elif ntype == 'IfStmt':
            self._walk(node.get('condition'))
            self._push_scope('if-then')
            self._walk(node.get('then'))
            self._pop_scope()
            if node.get('else'):
                self._push_scope('if-else')
                self._walk(node['else'])
                self._pop_scope()
        elif ntype == 'WhileStmt':
            self._walk(node.get('condition'))
            self._push_scope('while-body')
            self._walk(node.get('body'))
            self._pop_scope()
        elif ntype == 'ForStmt':
            self._push_scope('for-scope')
            self._walk(node.get('init'))
            self._walk(node.get('condition'))
            self._walk(node.get('update'))
            self._walk(node.get('body'))
            self._pop_scope()
        elif ntype == 'ReturnStmt':
            if node.get('value'):
                self._walk(node['value'])
        elif ntype == 'ExprStmt':
            self._walk(node.get('expr'))
        elif ntype == 'ArrayAccess':
            self._walk(node.get('array'))
            self._walk(node.get('index'))
        elif ntype == 'PostfixOp':
            self._walk(node.get('operand'))
