from app.models.schemas import PhaseResult
from typing import List, Dict, Any, Optional


CPP_STDLIB = {
    'cout': 'ostream', 'cin': 'istream', 'endl': 'manipulator',
    'printf': 'int', 'scanf': 'int', 'malloc': 'void*', 'free': 'void',
    'abs': 'int', 'sqrt': 'double', 'pow': 'double',
    'std': 'namespace',
}


class CppSemanticAnalyzer:
    def __init__(self):
        self.errors: List[str] = []
        self.symbol_table: List[Dict] = []
        self.scopes: List[str] = []
        self.checks_passed: List[str] = []
        self._scope_stack: List[Dict[str, Dict]] = []
        self._current_function: Optional[str] = None

    def analyze(self, code: str, ast: Optional[Dict]) -> PhaseResult:
        self.errors = []
        self.symbol_table = []
        self.scopes = ['global']
        self.checks_passed = []
        self._scope_stack = [{}]
        self._current_function = None

        for fname, ftype in CPP_STDLIB.items():
            self._declare('global', fname, ftype, 0)

        if ast:
            self._walk(ast)

        self.checks_passed.append("Symbol table built")
        self.checks_passed.append("Namespace & class tracking completed")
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
                "Semantic analysis checks C++ symbol declarations, class/namespace scopes, "
                "and identifier usage."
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

        if ntype == 'Program':
            for child in node.get('body', []):
                self._walk(child)
        elif ntype == 'UsingNamespace':
            ns = node.get('namespace', '')
            self._declare('global', ns, 'namespace', 0)
        elif ntype == 'ClassDef':
            cname = node.get('name', '')
            self._declare('global', cname, 'class', 0)
            self._push_scope(f'class:{cname}')
            for member in node.get('members', []):
                self._walk(member)
            self._pop_scope()
        elif ntype == 'FunctionDef':
            fname = node.get('name', '')
            ret_type = node.get('return_type', 'void')
            self._declare('global', fname, ret_type, 0)
            self._current_function = fname
            self._push_scope(f'function:{fname}')
            for param in node.get('params', []):
                if isinstance(param, dict) and param.get('name'):
                    self._declare(f'function:{fname}', param['name'], param.get('param_type', 'unknown'), 0)
            if node.get('body'):
                self._walk(node['body'])
            self._pop_scope()
            self._current_function = None
        elif ntype == 'VarDecl':
            vname = node.get('name', '')
            vtype = node.get('var_type', 'unknown')
            scope = f'function:{self._current_function}' if self._current_function else 'global'
            self._declare(scope, vname, vtype, 0)
            if node.get('init'):
                self._walk(node['init'])
        elif ntype == 'CoutStmt':
            for item in node.get('items', []):
                self._walk(item)
        elif ntype == 'CinStmt':
            for tgt in node.get('targets', []):
                self._walk(tgt)
        elif ntype == 'Identifier':
            self._use(node.get('name', ''), 0)
        elif ntype == 'FunctionCall':
            name = node.get('name', '')
            if name:
                self._use(name, 0)
            for arg in node.get('args', []):
                self._walk(arg)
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
        elif ntype == 'CompoundStmt':
            for stmt in node.get('body', []):
                self._walk(stmt)
        elif ntype in ('ArrayAccess', 'MemberAccess'):
            self._walk(node.get('array') or node.get('object'))
            self._walk(node.get('index'))
        elif ntype == 'PostfixOp':
            self._walk(node.get('operand'))
