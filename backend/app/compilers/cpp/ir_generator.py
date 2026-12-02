from app.compilers.c.ir_generator import CIRGenerator
from typing import Any, Optional


class CppIRGenerator(CIRGenerator):
    """Generates Three-Address Code (TAC) for C++ ASTs."""

    def _gen(self, node: Any) -> Optional[str]:
        if not isinstance(node, dict):
            return None
        ntype = node.get('type')

        if ntype == 'UsingNamespace':
            return None

        if ntype == 'ClassDef':
            cname = node.get('name', 'Class')
            self.instructions.append(f"class_begin {cname}:")
            for m in node.get('members', []):
                self._gen(m)
            self.instructions.append(f"class_end {cname}")
            return None

        if ntype == 'CoutStmt':
            for item in node.get('items', []):
                val = self._gen(item)
                self.instructions.append(f"param {val}")
                self.instructions.append("call cout<<, 1")
            return None

        if ntype == 'CinStmt':
            for tgt in node.get('targets', []):
                val = self._gen(tgt)
                self.instructions.append(f"param {val}")
                self.instructions.append("call cin>>, 1")
            return None

        if ntype == 'BoolLiteral':
            return '1' if node.get('value') else '0'

        return super()._gen(node)
