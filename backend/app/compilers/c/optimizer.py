import re
from app.models.schemas import PhaseResult
from typing import List, Dict


class COptimizer:
    """Applies TAC optimizations: constant folding, algebraic simplification,
    constant propagation, copy propagation, and dead code elimination."""

    def optimize(self, instructions: List[str]) -> PhaseResult:
        original = list(instructions)
        current = list(instructions)
        transformations: List[str] = []

        # Pass 1: Constant folding & algebraic simplification
        current, t1 = self._constant_fold_and_simplify(current)
        transformations.extend(t1)

        # Pass 2: Constant & copy propagation
        current, t2 = self._propagate(current)
        transformations.extend(t2)

        # Pass 3: Fold again after propagation
        current, t3 = self._constant_fold_and_simplify(current)
        transformations.extend(t3)

        # Pass 4: Dead code elimination for unused temps
        current, t4 = self._dead_code_elimination(current)
        transformations.extend(t4)

        return PhaseResult(
            phase_number=5,
            phase_name="Code Optimization",
            success=True,
            description=(
                f"Applied {len(transformations)} optimizations "
                f"({len(original)} -> {len(current)} instructions)"
            ),
            result={
                'original': original,
                'optimized': current,
                'transformations': transformations,
            },
            explanation=(
                "Optimization transforms the IR to run faster or use less memory "
                "without changing the program's output."
            ),
            errors=[],
        )

    def _is_number(self, s: str) -> bool:
        try:
            float(s)
            return True
        except ValueError:
            return False

    def _parse_num(self, s: str):
        if '.' in s:
            return float(s)
        return int(s)

    def _constant_fold_and_simplify(self, instrs: List[str]):
        out = []
        transforms = []
        bin_re = re.compile(r'^(\w+)\s*=\s*(-?\d+(?:\.\d+)?|\w+)\s*([+\-*/%])\s*(-?\d+(?:\.\d+)?|\w+)$')

        for inst in instrs:
            m = bin_re.match(inst.strip())
            if m:
                lhs, op1, op, op2 = m.groups()
                # Constant folding
                if self._is_number(op1) and self._is_number(op2):
                    v1, v2 = self._parse_num(op1), self._parse_num(op2)
                    folded = None
                    try:
                        if op == '+':
                            folded = v1 + v2
                        elif op == '-':
                            folded = v1 - v2
                        elif op == '*':
                            folded = v1 * v2
                        elif op == '/' and v2 != 0:
                            folded = v1 // v2 if isinstance(v1, int) and isinstance(v2, int) else v1 / v2
                        elif op == '%' and v2 != 0 and isinstance(v1, int) and isinstance(v2, int):
                            folded = v1 % v2
                    except Exception:
                        folded = None
                    if folded is not None:
                        new_inst = f"{lhs} = {folded}"
                        transforms.append(f"Constant folding: '{inst}' -> '{new_inst}'")
                        out.append(new_inst)
                        continue

                # Algebraic simplification
                if op == '+' and op2 == '0':
                    new_inst = f"{lhs} = {op1}"
                    transforms.append(f"Algebraic simplification: '{inst}' -> '{new_inst}'")
                    out.append(new_inst)
                    continue
                if op == '+' and op1 == '0':
                    new_inst = f"{lhs} = {op2}"
                    transforms.append(f"Algebraic simplification: '{inst}' -> '{new_inst}'")
                    out.append(new_inst)
                    continue
                if op == '-' and op2 == '0':
                    new_inst = f"{lhs} = {op1}"
                    transforms.append(f"Algebraic simplification: '{inst}' -> '{new_inst}'")
                    out.append(new_inst)
                    continue
                if op == '*' and op2 == '1':
                    new_inst = f"{lhs} = {op1}"
                    transforms.append(f"Algebraic simplification: '{inst}' -> '{new_inst}'")
                    out.append(new_inst)
                    continue
                if op == '*' and op1 == '1':
                    new_inst = f"{lhs} = {op2}"
                    transforms.append(f"Algebraic simplification: '{inst}' -> '{new_inst}'")
                    out.append(new_inst)
                    continue
                if op == '*' and (op1 == '0' or op2 == '0'):
                    new_inst = f"{lhs} = 0"
                    transforms.append(f"Algebraic simplification: '{inst}' -> '{new_inst}'")
                    out.append(new_inst)
                    continue
                if op == '/' and op2 == '1':
                    new_inst = f"{lhs} = {op1}"
                    transforms.append(f"Algebraic simplification: '{inst}' -> '{new_inst}'")
                    out.append(new_inst)
                    continue

            out.append(inst)
        return out, transforms

    def _propagate(self, instrs: List[str]):
        out = []
        transforms = []
        env: Dict[str, str] = {}
        assign_re = re.compile(r'^(\w+)\s*=\s*(.+)$')

        for inst in instrs:
            stripped = inst.strip()
            # Reset propagation across labels, jumps, or function boundaries
            if (stripped.startswith('label ') or stripped.startswith('goto ')
                    or stripped.startswith('if') or stripped.startswith('func_')):
                env.clear()
                out.append(inst)
                continue

            m = assign_re.match(stripped)
            if m:
                lhs, rhs = m.group(1), m.group(2).strip()
                # Do not propagate into call instructions blindly, only replace operands
                new_rhs = rhs
                if not rhs.startswith('call '):
                    tokens = re.findall(r'\b\w+\b|[^\w\s]+|\s+', rhs)
                    replaced = []
                    for tok in tokens:
                        if tok in env:
                            replaced.append(env[tok])
                        else:
                            replaced.append(tok)
                    new_rhs = ''.join(replaced)

                if new_rhs != rhs:
                    transforms.append(f"Propagation: '{inst}' -> '{lhs} = {new_rhs}'")

                new_inst = f"{lhs} = {new_rhs}"
                out.append(new_inst)

                # Invalidate any entries in env that depended on lhs
                to_del = [k for k, v in env.items() if k == lhs or v == lhs]
                for k in to_del:
                    del env[k]

                # Record simple constant or copy
                if self._is_number(new_rhs) or re.match(r'^t\d+$', new_rhs):
                    env[lhs] = new_rhs
                continue

            # For param / return, replace known constants/copies
            if stripped.startswith('param ') or stripped.startswith('return '):
                parts = stripped.split(None, 1)
                if len(parts) == 2 and parts[1] in env:
                    new_inst = f"{parts[0]} {env[parts[1]]}"
                    transforms.append(f"Propagation: '{inst}' -> '{new_inst}'")
                    out.append(new_inst)
                    continue

            out.append(inst)

        return out, transforms

    def _dead_code_elimination(self, instrs: List[str]):
        transforms = []
        # Only eliminate unused temporary assignments (t1, t2, ...) that don't have side effects (no 'call')
        temp_assign_re = re.compile(r'^(t\d+)\s*=\s*(.+)$')
        # Count uses of each temp across all instructions
        uses: Dict[str, int] = {}
        for inst in instrs:
            stripped = inst.strip()
            m = temp_assign_re.match(stripped)
            rhs = m.group(2) if m else stripped
            for tok in re.findall(r'\bt\d+\b', rhs):
                uses[tok] = uses.get(tok, 0) + 1

        out = []
        for inst in instrs:
            m = temp_assign_re.match(inst.strip())
            if m:
                lhs, rhs = m.group(1), m.group(2)
                if not rhs.startswith('call ') and uses.get(lhs, 0) == 0:
                    transforms.append(f"Dead code elimination: removed '{inst}'")
                    continue
            out.append(inst)

        return out, transforms
