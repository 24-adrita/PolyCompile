from fastapi import APIRouter, HTTPException
from app.models.schemas import AnalyzeRequest, ExecuteRequest, AnalyzeResponse, ExecuteResponse
from app.services.compiler_service import CompilerService
from app.core.environment import check_environment

router = APIRouter()
service = CompilerService()


@router.get("/environment")
def get_environment():
    return check_environment()


@router.get("/languages")
def get_languages():
    return {
        "languages": [
            {
                "id": "c",
                "name": "C",
                "extension": ".c",
                "example": '#include <stdio.h>\n\nint main() {\n    int a = 10;\n    int b = 20;\n    printf("Sum = %d\\n", a + b);\n    return 0;\n}'
            },
            {
                "id": "cpp",
                "name": "C++",
                "extension": ".cpp",
                "example": '#include <iostream>\nusing namespace std;\n\nint main() {\n    int a = 10;\n    int b = 20;\n    cout << "Sum = " << a + b << endl;\n    return 0;\n}'
            },
            {
                "id": "java",
                "name": "Java",
                "extension": ".java",
                "example": 'public class Main {\n    public static void main(String[] args) {\n        int a = 10;\n        int b = 20;\n        System.out.println("Sum = " + (a + b));\n    }\n}'
            },
        ]
    }


@router.post("/analyze", response_model=AnalyzeResponse)
def analyze_code(request: AnalyzeRequest):
    try:
        result = service.analyze(request.language, request.code)
        return result
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/execute", response_model=ExecuteResponse)
def execute_code(request: ExecuteRequest):
    try:
        result = service.execute(request.language, request.code, request.stdin)
        return result
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
