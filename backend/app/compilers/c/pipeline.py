from app.compilers.c.lexer import CLexer
from app.compilers.c.parser import CParser
from app.compilers.c.semantic import CSemanticAnalyzer
from app.compilers.c.ir_generator import CIRGenerator
from app.compilers.c.optimizer import COptimizer
from app.compilers.c.target_gen import CTargetGenerator
from app.execution.runner import run_program
from app.models.schemas import AnalyzeResponse, ExecuteResponse


class CPipeline:
    def analyze(self, code: str) -> AnalyzeResponse:
        phases = []
        errors = []

        # Phase 1: Lexical Analysis
        lexer = CLexer()
        lex_result = lexer.analyze(code)
        phases.append(lex_result)
        if not lex_result.success:
            errors.extend(lex_result.errors)

        # Phase 2: Syntax Analysis
        parser = CParser()
        parse_result = parser.analyze(code, lexer.tokens)
        phases.append(parse_result)
        if not parse_result.success:
            errors.extend(parse_result.errors)

        # Phase 3: Semantic Analysis
        semantic = CSemanticAnalyzer()
        sem_result = semantic.analyze(code, parser.ast)
        phases.append(sem_result)
        if not sem_result.success:
            errors.extend(sem_result.errors)

        # Phase 4: IR Generation
        ir_gen = CIRGenerator()
        ir_result = ir_gen.generate(parser.ast)
        phases.append(ir_result)

        # Phase 5: Optimization
        optimizer = COptimizer()
        opt_result = optimizer.optimize(ir_gen.instructions)
        phases.append(opt_result)

        # Phase 6: Target Code
        target_gen = CTargetGenerator()
        target_result = target_gen.generate(code)
        phases.append(target_result)
        if not target_result.success:
            errors.extend(target_result.errors)

        return AnalyzeResponse(
            language="c",
            success=all(p.success for p in phases),
            phases=phases,
            errors=errors,
        )

    def execute(self, code: str, stdin: str = "") -> ExecuteResponse:
        return run_program("c", code, stdin)
