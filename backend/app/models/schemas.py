from pydantic import BaseModel, field_validator
from typing import Optional, List, Any, Dict


class AnalyzeRequest(BaseModel):
    language: str
    code: str

    @field_validator('language')
    @classmethod
    def validate_language(cls, v):
        if v not in ('c', 'cpp', 'java'):
            raise ValueError('Language must be c, cpp, or java')
        return v

    @field_validator('code')
    @classmethod
    def validate_code(cls, v):
        if len(v) > 50000:
            raise ValueError('Code too large (max 50000 chars)')
        return v


class ExecuteRequest(BaseModel):
    language: str
    code: str
    stdin: Optional[str] = ""

    @field_validator('language')
    @classmethod
    def validate_language(cls, v):
        if v not in ('c', 'cpp', 'java'):
            raise ValueError('Language must be c, cpp, or java')
        return v


class Token(BaseModel):
    token_type: str
    lexeme: str
    line: int
    column: int


class SymbolEntry(BaseModel):
    name: str
    type: str
    scope: str
    declared_at: int
    used_at: List[int]


class PhaseResult(BaseModel):
    phase_number: int
    phase_name: str
    success: bool
    description: str
    result: Any
    explanation: str
    errors: List[str] = []


class AnalyzeResponse(BaseModel):
    language: str
    success: bool
    phases: List[PhaseResult]
    errors: List[str] = []


class ExecuteResponse(BaseModel):
    language: str
    success: bool
    stdout: str
    stderr: str
    exit_code: int
    execution_time_ms: float
    compilation_error: Optional[str] = None
