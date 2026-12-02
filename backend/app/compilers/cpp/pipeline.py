from app.compilers.cpp.lexer import CppLexer
from app.compilers.cpp.parser import CppParser
from app.compilers.cpp.semantic import CppSemanticAnalyzer
from app.compilers.cpp.ir_generator import CppIRGenerator
from app.compilers.cpp.optimizer import CppOptimizer
from app.compilers.cpp.target_gen import CppTargetGenerator
from app.execution.runner import run_program
from app.models.schemas import AnalyzeResponse, ExecuteResponse


class CppPipeline:
    def analyze(self, code: str) -> AnalyzeResponse:
        phases = []
        errors = []

        lexer = CppLexer()
        lex_result = lexer.analyze(code)
        phases.append(lex_result)
        if not lex_result.success:
            errors.extend(lex_result.errors)

        parser = CppParser()
        parse_result = parser.analyze(code, lexer.tokens)
        phases.append(parse_result)
        if not parse_result.success:
            errors.extend(parse_result.errors)

        semantic = CppSemanticAnalyzer()
        sem_result = semantic.analyze(code, parser.ast)
        phases.append(sem_result)
        if not sem_result.success:
            errors.extend(sem_result.errors)

        ir_gen = CppIRGenerator()
        ir_result = ir_gen.generate(parser.ast)
        phases.append(ir_result)

        optimizer = CppOptimizer()
        opt_result = optimizer.optimize(ir_gen.instructions)
        phases.append(opt_result)

        target_gen = CppTargetGenerator()
        target_result = target_gen.generate(code)
        phases.append(target_result)
        if not target_result.success:
            errors.extend(target_result.errors)

        return AnalyzeResponse(
            language="cpp",
            success=all(p.success for p in phases),
            phases=phases,
            errors=errors,
        )

    def execute(self, code: str, stdin: str = "") -> ExecuteResponse:
        return run_program("cpp", code, stdin)
