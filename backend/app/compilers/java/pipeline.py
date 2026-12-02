from app.compilers.java.lexer import JavaLexer
from app.compilers.java.parser import JavaParser
from app.compilers.java.semantic import JavaSemanticAnalyzer
from app.compilers.java.ir_generator import JavaIRGenerator
from app.compilers.java.optimizer import JavaOptimizer
from app.compilers.java.target_gen import JavaTargetGenerator
from app.execution.runner import run_program
from app.models.schemas import AnalyzeResponse, ExecuteResponse


class JavaPipeline:
    def analyze(self, code: str) -> AnalyzeResponse:
        phases = []
        errors = []

        lexer = JavaLexer()
        lex_result = lexer.analyze(code)
        phases.append(lex_result)
        if not lex_result.success:
            errors.extend(lex_result.errors)

        parser = JavaParser()
        parse_result = parser.analyze(code, lexer.tokens)
        phases.append(parse_result)
        if not parse_result.success:
            errors.extend(parse_result.errors)

        semantic = JavaSemanticAnalyzer()
        sem_result = semantic.analyze(code, parser.ast)
        phases.append(sem_result)
        if not sem_result.success:
            errors.extend(sem_result.errors)

        ir_gen = JavaIRGenerator()
        ir_result = ir_gen.generate(parser.ast)
        phases.append(ir_result)

        optimizer = JavaOptimizer()
        opt_result = optimizer.optimize(ir_gen.instructions)
        phases.append(opt_result)

        target_gen = JavaTargetGenerator()
        target_result = target_gen.generate(code)
        phases.append(target_result)
        if not target_result.success:
            errors.extend(target_result.errors)

        return AnalyzeResponse(
            language="java",
            success=all(p.success for p in phases),
            phases=phases,
            errors=errors,
        )

    def execute(self, code: str, stdin: str = "") -> ExecuteResponse:
        return run_program("java", code, stdin)
