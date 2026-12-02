from app.models.schemas import PhaseResult
from typing import List, Dict, Any, Optional


class CIRGenerator:
    """Generates Three-Address Code (TAC) from a C AST."""

    def __init__(self):
        self.instructions: List[str] = []
        self._temp_count: int = 0
        self._label_count: int = 0
        self.errors: List[str] = []

    def _new_temp(self) -> str:
        self._temp_count += 1
        return f"t{self._temp_count}"

    def _new_label(self) -> str:
        self._label_count += 1
        return f"L{self._label_count}"

    def generate(self, ast: Optional[Dict]) -> PhaseResult:
        self.instructions = []
        self._temp_count = 0
        self._label_count = 0
        self.errors = []

        if ast:
            self._gen(ast)

        return PhaseResult(
            phase_number=4,
            phase_name="Intermediate Code Generation",
            success=len(self.errors) == 0,
            description=(
                f"Generated {len(self.instructions)} TAC instructions "
                f"({self._temp_count} temps, {self._label_count} labels)"
            ),
            result={
                'instructions': self.instructions,
                'temp_count': self._temp_count,
                'label_count': self._label_count,
            },
            explanation=(
                "Three-Address Code (TAC) is a linear IR where each instruction has at most "
                "one operator and three operands. Temporary variables hold intermediate values."
            ),
            errors=self.errors,
        )

    def _gen(self, node: Any) -> Optional[str]:
        if not isinstance(node, dict):
            return None
        ntype = node.get('type')

        if ntype == 'Program':
            for child in node.get('body', []):
                self._gen(child)
            return None

        if ntype == 'FunctionDef':
            fname = node.get('name', 'func')
            self.instructions.append(f"func_begin {fname}:")
            if node.get('body'):
                self._gen(node['body'])
            self.instructions.append(f"func_end {fname}")
            return None

        if ntype == 'CompoundStmt':
            for stmt in node.get('body', []):
                self._gen(stmt)
            return None

        if ntype == 'VarDecl':
            name = node.get('name', '')
            init = node.get('init')
            if init is not None:
                val = self._gen(init)
                if val is not None:
                    self.instructions.append(f"{name} = {val}")
            return name

        if ntype == 'ExprStmt':
            return self._gen(node.get('expr'))

        if ntype == 'ReturnStmt':
            val = node.get('value')
            if val is not None:
                res = self._gen(val)
                self.instructions.append(f"return {res}")
            else:
                self.instructions.append("return")
            return None

        if ntype == 'IfStmt':
            cond = self._gen(node.get('condition'))
            else_label = self._new_label()
            end_label = self._new_label()
            if node.get('else'):
                self.instructions.append(f"iffalse {cond} goto {else_label}")
                self._gen(node.get('then'))
                self.instructions.append(f"goto {end_label}")
                self.instructions.append(f"label {else_label}:")
                self._gen(node.get('else'))
                self.instructions.append(f"label {end_label}:")
            else:
                self.instructions.append(f"iffalse {cond} goto {end_label}")
                self._gen(node.get('then'))
                self.instructions.append(f"label {end_label}:")
            return None

        if ntype == 'WhileStmt':
            start_label = self._new_label()
            end_label = self._new_label()
            self.instructions.append(f"label {start_label}:")
            cond = self._gen(node.get('condition'))
            self.instructions.append(f"iffalse {cond} goto {end_label}")
            self._gen(node.get('body'))
            self.instructions.append(f"goto {start_label}")
            self.instructions.append(f"label {end_label}:")
            return None

        if ntype == 'DoWhileStmt':
            start_label = self._new_label()
            self.instructions.append(f"label {start_label}:")
            self._gen(node.get('body'))
            cond = self._gen(node.get('condition'))
            self.instructions.append(f"if {cond} goto {start_label}")
            return None

        if ntype == 'ForStmt':
            if node.get('init'):
                self._gen(node['init'])
            start_label = self._new_label()
            end_label = self._new_label()
            self.instructions.append(f"label {start_label}:")
            if node.get('condition'):
                cond = self._gen(node['condition'])
                self.instructions.append(f"iffalse {cond} goto {end_label}")
            self._gen(node.get('body'))
            if node.get('update'):
                self._gen(node['update'])
            self.instructions.append(f"goto {start_label}")
            self.instructions.append(f"label {end_label}:")
            return None

        if ntype == 'Assign':
            target = node.get('target')
            tname = target.get('name', 'var') if isinstance(target, dict) else str(target)
            op = node.get('op', '=')
            rhs = self._gen(node.get('value'))
            if op == '=':
                self.instructions.append(f"{tname} = {rhs}")
            else:
                base_op = op[:-1]
                temp = self._new_temp()
                self.instructions.append(f"{temp} = {tname} {base_op} {rhs}")
                self.instructions.append(f"{tname} = {temp}")
            return tname

        if ntype == 'BinaryOp':
            left = self._gen(node.get('left'))
            right = self._gen(node.get('right'))
            op = node.get('op', '+')
            temp = self._new_temp()
            self.instructions.append(f"{temp} = {left} {op} {right}")
            return temp

        if ntype == 'UnaryOp':
            operand = self._gen(node.get('operand'))
            op = node.get('op', '-')
            if op in ('++', '--'):
                delta_op = '+' if op == '++' else '-'
                temp = self._new_temp()
                self.instructions.append(f"{temp} = {operand} {delta_op} 1")
                self.instructions.append(f"{operand} = {temp}")
                return operand
            temp = self._new_temp()
            self.instructions.append(f"{temp} = {op}{operand}")
            return temp

        if ntype == 'PostfixOp':
            operand = self._gen(node.get('operand'))
            op = node.get('op', '++')
            delta_op = '+' if op == '++' else '-'
            old_temp = self._new_temp()
            self.instructions.append(f"{old_temp} = {operand}")
            new_temp = self._new_temp()
            self.instructions.append(f"{new_temp} = {operand} {delta_op} 1")
            self.instructions.append(f"{operand} = {new_temp}")
            return old_temp

        if ntype == 'FunctionCall':
            fname = node.get('name', 'call')
            args = node.get('args', [])
            evaluated_args = [self._gen(a) for a in args]
            for arg_val in evaluated_args:
                self.instructions.append(f"param {arg_val}")
            temp = self._new_temp()
            self.instructions.append(f"{temp} = call {fname}, {len(evaluated_args)}")
            return temp

        if ntype == 'IntLiteral':
            return str(node.get('value', 0))

        if ntype == 'FloatLiteral':
            return str(node.get('value', 0.0))

        if ntype == 'StringLiteral':
            return str(node.get('value', '""'))

        if ntype == 'CharLiteral':
            return str(node.get('value', "''"))

        if ntype == 'Identifier':
            return node.get('name', '')

        if ntype == 'ArrayAccess':
            arr = self._gen(node.get('array'))
            idx = self._gen(node.get('index'))
            temp = self._new_temp()
            self.instructions.append(f"{temp} = {arr}[{idx}]")
            return temp

        if ntype == 'Cast':
            return self._gen(node.get('operand'))

        return None
