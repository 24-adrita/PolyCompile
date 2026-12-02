from app.compilers.c.pipeline import CPipeline
from app.compilers.cpp.pipeline import CppPipeline
from app.compilers.java.pipeline import JavaPipeline


class CompilerService:
    def __init__(self):
        self.pipelines = {
            'c': CPipeline(),
            'cpp': CppPipeline(),
            'java': JavaPipeline(),
        }

    def analyze(self, language: str, code: str):
        pipeline = self.pipelines[language]
        return pipeline.analyze(code)

    def execute(self, language: str, code: str, stdin: str = ""):
        pipeline = self.pipelines[language]
        return pipeline.execute(code, stdin)
