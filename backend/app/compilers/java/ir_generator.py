from app.compilers.c.ir_generator import CIRGenerator
from typing import Any, Optional


class JavaIRGenerator(CIRGenerator):
    """Generates Three-Address Code (TAC) for Java ASTs."""

    def _gen(self, node: Any) -> Optional[str]:
        if not isinstance(node, dict):
            return None
        ntype = node.get('type')

        if ntype == 'CompilationUnit':
            for cls in node.get('classes', []):
                self._gen(cls)
            return None

        if ntype == 'ClassDeclaration':
            cname = node.get('name', 'Main')
            self.instructions.append(f"class_begin {cname}:")
            for m in node.get('members', []):
                self._gen(m)
            self.instructions.append(f"class_end {cname}")
            return None

        if ntype == 'FieldDeclaration':
            name = node.get('name', '')
            if node.get('init') is not None:
                val = self._gen(node['init'])
                self.instructions.append(f"{name} = {val}")
            return name

        if ntype == 'MethodDeclaration':
            mname = node.get('name', 'method')
            self.instructions.append(f"func_begin {mname}:")
            if node.get('body'):
                self._gen(node['body'])
            self.instructions.append(f"func_end {mname}")
            return None

        if ntype == 'Block':
            for stmt in node.get('body', []):
                self._gen(stmt)
            return None

        if ntype == 'MethodCall':
            callee = node.get('callee')
            name = self._extract_callee_name(callee) or node.get('name', 'call')
            args = [self._gen(a) for a in node.get('args', [])]
            for a in args:
                self.instructions.append(f"param {a}")
            temp = self._new_temp()
            self.instructions.append(f"{temp} = call {name}, {len(args)}")
            return temp

        if ntype == 'MemberAccess':
            obj = self._gen(node.get('object'))
            return f"{obj}.{node.get('field', '')}"

        if ntype == 'BoolLiteral':
            return 'true' if node.get('value') else 'false'

        if ntype == 'NullLiteral':
            return 'null'

        return super()._gen(node)

    def _extract_callee_name(self, callee: Any) -> str:
        if not isinstance(callee, dict):
            return ''
        if callee.get('type') == 'Identifier':
            return callee.get('name', '')
        if callee.get('type') == 'MemberAccess':
            obj_name = self._extract_callee_name(callee.get('object'))
            field = callee.get('field', '')
            return f"{obj_name}.{field}" if obj_name else field
        return ''
