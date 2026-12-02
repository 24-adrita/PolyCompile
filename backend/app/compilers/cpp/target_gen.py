from app.compilers.asm_utils import generate_gcc_assembly
from app.models.schemas import PhaseResult


class CppTargetGenerator:
    """Generates x86-64 target assembly for C++ source using G++."""

    def generate(self, code: str) -> PhaseResult:
        return generate_gcc_assembly("g++", "cpp", "C++", code)
