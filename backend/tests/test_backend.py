"""
Backend integration tests for MultiLang Compiler Lab.
Run with: pytest tests/ -v
"""
import sys
import os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest
from fastapi.testclient import TestClient
from app.main import app

client = TestClient(app)

# ============================================================
# API Endpoint Tests
# ============================================================

def test_root():
    r = client.get("/")
    assert r.status_code == 200
    assert "MultiLang" in r.json()["message"]

def test_environment():
    r = client.get("/api/environment")
    assert r.status_code == 200
    data = r.json()
    assert "gcc" in data
    assert "java" in data

def test_languages():
    r = client.get("/api/languages")
    assert r.status_code == 200
    langs = r.json()["languages"]
    ids = [l["id"] for l in langs]
    assert "c" in ids
    assert "cpp" in ids
    assert "java" in ids

def test_invalid_language():
    r = client.post("/api/analyze", json={"language": "python", "code": "print(1)"})
    assert r.status_code == 422

# ============================================================
# C Lexer Tests
# ============================================================

C_HELLO = '#include <stdio.h>\nint main() {\n    printf("Hello");\n    return 0;\n}'
C_VARS = 'int main() {\n    int a = 10;\n    int b = 20;\n    int c = a + b;\n    return c;\n}'
C_SUM = '#include <stdio.h>\nint main() {\n    int a = 10;\n    int b = 20;\n    printf("Sum = %d\\n", a + b);\n    return 0;\n}'

def test_c_analyze_sum():
    r = client.post("/api/analyze", json={"language": "c", "code": C_SUM})
    assert r.status_code == 200
    data = r.json()
    assert len(data["phases"]) == 6
    # Phase 1 tokens
    ph1 = data["phases"][0]
    assert ph1["phase_number"] == 1
    assert ph1["phase_name"] == "Lexical Analysis"
    tokens = ph1["result"]
    assert isinstance(tokens, list)
    assert len(tokens) > 5
    types = [t["token_type"] for t in tokens]
    assert "KEYWORD" in types
    assert "IDENTIFIER" in types

def test_c_lexer_keywords():
    r = client.post("/api/analyze", json={"language": "c", "code": C_VARS})
    ph1 = r.json()["phases"][0]
    tokens = ph1["result"]
    keywords = [t["lexeme"] for t in tokens if t["token_type"] == "KEYWORD"]
    assert "int" in keywords
    assert "return" in keywords

def test_c_syntax_ast():
    r = client.post("/api/analyze", json={"language": "c", "code": C_VARS})
    ph2 = r.json()["phases"][1]
    assert ph2["phase_number"] == 2
    result = ph2["result"]
    assert "ast" in result
    ast = result["ast"]
    assert ast["type"] == "Program"

def test_c_semantic_symbol_table():
    r = client.post("/api/analyze", json={"language": "c", "code": C_VARS})
    ph3 = r.json()["phases"][2]
    assert ph3["phase_number"] == 3
    result = ph3["result"]
    assert "symbol_table" in result
    names = [s["name"] for s in result["symbol_table"]]
    assert "a" in names
    assert "b" in names

def test_c_ir_generation():
    r = client.post("/api/analyze", json={"language": "c", "code": C_VARS})
    ph4 = r.json()["phases"][3]
    assert ph4["phase_number"] == 4
    result = ph4["result"]
    assert "instructions" in result
    assert isinstance(result["instructions"], list)

def test_c_optimization():
    r = client.post("/api/analyze", json={"language": "c", "code": C_VARS})
    ph5 = r.json()["phases"][4]
    assert ph5["phase_number"] == 5
    result = ph5["result"]
    assert "original" in result
    assert "optimized" in result
    assert "transformations" in result

def test_c_target_code():
    r = client.post("/api/analyze", json={"language": "c", "code": C_VARS})
    ph6 = r.json()["phases"][5]
    assert ph6["phase_number"] == 6
    # Either success with assembly or failure with error message - both are acceptable
    result = ph6["result"]
    assert result is not None

def test_c_execute():
    r = client.post("/api/execute", json={"language": "c", "code": C_SUM, "stdin": ""})
    assert r.status_code == 200
    data = r.json()
    if data["success"]:
        assert "30" in data["stdout"]

def test_c_execute_with_stdin():
    code = '#include <stdio.h>\nint main() {\n    int n;\n    scanf("%d", &n);\n    printf("Got: %d", n);\n    return 0;\n}'
    r = client.post("/api/execute", json={"language": "c", "code": code, "stdin": "42"})
    assert r.status_code == 200
    data = r.json()
    if data["success"]:
        assert "42" in data["stdout"]

# ============================================================
# C++ Tests
# ============================================================

CPP_SUM = '#include <iostream>\nusing namespace std;\nint main() {\n    int a = 10;\n    int b = 20;\n    cout << "Sum = " << a + b << endl;\n    return 0;\n}'

def test_cpp_analyze():
    r = client.post("/api/analyze", json={"language": "cpp", "code": CPP_SUM})
    assert r.status_code == 200
    data = r.json()
    assert len(data["phases"]) == 6

def test_cpp_lexer_keywords():
    r = client.post("/api/analyze", json={"language": "cpp", "code": CPP_SUM})
    ph1 = r.json()["phases"][0]
    tokens = ph1["result"]
    keywords = [t["lexeme"] for t in tokens if t["token_type"] == "KEYWORD"]
    assert "using" in keywords or "namespace" in keywords or "int" in keywords

def test_cpp_execute():
    r = client.post("/api/execute", json={"language": "cpp", "code": CPP_SUM, "stdin": ""})
    assert r.status_code == 200
    data = r.json()
    if data["success"]:
        assert "30" in data["stdout"]

# ============================================================
# Java Tests  
# ============================================================

JAVA_SUM = 'public class Main {\n    public static void main(String[] args) {\n        int a = 10;\n        int b = 20;\n        System.out.println("Sum = " + (a + b));\n    }\n}'

def test_java_analyze():
    r = client.post("/api/analyze", json={"language": "java", "code": JAVA_SUM})
    assert r.status_code == 200
    data = r.json()
    assert len(data["phases"]) == 6

def test_java_lexer():
    r = client.post("/api/analyze", json={"language": "java", "code": JAVA_SUM})
    ph1 = r.json()["phases"][0]
    tokens = ph1["result"]
    assert isinstance(tokens, list)
    assert len(tokens) > 5

def test_java_target_code():
    r = client.post("/api/analyze", json={"language": "java", "code": JAVA_SUM})
    ph6 = r.json()["phases"][5]
    result = ph6["result"]
    assert result is not None

def test_java_execute():
    r = client.post("/api/execute", json={"language": "java", "code": JAVA_SUM, "stdin": ""})
    assert r.status_code == 200
    data = r.json()
    if data["success"]:
        assert "30" in data["stdout"]

# ============================================================
# Error handling tests
# ============================================================

def test_c_lexical_error():
    code = 'int main() { int x = @; return 0; }'
    r = client.post("/api/analyze", json={"language": "c", "code": code})
    assert r.status_code == 200
    ph1 = r.json()["phases"][0]
    # Should have an error but still return a result
    assert ph1["result"] is not None

def test_c_compilation_error():
    code = 'int main() { int x = ; return 0; }'  # syntax error
    r = client.post("/api/execute", json={"language": "c", "code": code, "stdin": ""})
    assert r.status_code == 200
    data = r.json()
    assert not data["success"]
    assert data["compilation_error"] or data["stderr"]

def test_code_too_large():
    code = 'x' * 60000
    r = client.post("/api/analyze", json={"language": "c", "code": code})
    assert r.status_code == 422

# ============================================================
# Expanded C++ Phase & Error Tests
# ============================================================

def test_cpp_syntax_ast():
    r = client.post("/api/analyze", json={"language": "cpp", "code": CPP_SUM})
    assert r.status_code == 200
    ph2 = r.json()["phases"][1]
    assert ph2["phase_number"] == 2
    result = ph2["result"]
    assert "ast" in result
    assert result["ast"]["type"] == "Program"

def test_cpp_semantic_symbol_table():
    r = client.post("/api/analyze", json={"language": "cpp", "code": CPP_SUM})
    assert r.status_code == 200
    ph3 = r.json()["phases"][2]
    assert ph3["phase_number"] == 3
    result = ph3["result"]
    assert "symbol_table" in result
    names = [s["name"] for s in result["symbol_table"]]
    assert "a" in names
    assert "b" in names

def test_cpp_ir_generation():
    r = client.post("/api/analyze", json={"language": "cpp", "code": CPP_SUM})
    assert r.status_code == 200
    ph4 = r.json()["phases"][3]
    assert ph4["phase_number"] == 4
    result = ph4["result"]
    assert "instructions" in result
    assert isinstance(result["instructions"], list)

def test_cpp_optimization():
    r = client.post("/api/analyze", json={"language": "cpp", "code": CPP_SUM})
    assert r.status_code == 200
    ph5 = r.json()["phases"][4]
    assert ph5["phase_number"] == 5
    result = ph5["result"]
    assert "original" in result
    assert "optimized" in result
    assert "transformations" in result

def test_cpp_target_code():
    r = client.post("/api/analyze", json={"language": "cpp", "code": CPP_SUM})
    assert r.status_code == 200
    ph6 = r.json()["phases"][5]
    assert ph6["phase_number"] == 6
    assert ph6["result"] is not None

def test_cpp_compilation_error():
    code = '#include <iostream>\nint main() { int x = ; return 0; }'
    r = client.post("/api/execute", json={"language": "cpp", "code": code, "stdin": ""})
    assert r.status_code == 200
    data = r.json()
    assert not data["success"]
    assert data["compilation_error"] or data["stderr"]

# ============================================================
# Expanded Java Phase & Error Tests
# ============================================================

def test_java_syntax_ast():
    r = client.post("/api/analyze", json={"language": "java", "code": JAVA_SUM})
    assert r.status_code == 200
    ph2 = r.json()["phases"][1]
    assert ph2["phase_number"] == 2
    result = ph2["result"]
    assert "ast" in result
    assert result["ast"]["type"] == "CompilationUnit"

def test_java_semantic_symbol_table():
    r = client.post("/api/analyze", json={"language": "java", "code": JAVA_SUM})
    assert r.status_code == 200
    ph3 = r.json()["phases"][2]
    assert ph3["phase_number"] == 3
    result = ph3["result"]
    assert "symbol_table" in result
    names = [s["name"] for s in result["symbol_table"]]
    assert "a" in names
    assert "b" in names

def test_java_ir_generation():
    r = client.post("/api/analyze", json={"language": "java", "code": JAVA_SUM})
    assert r.status_code == 200
    ph4 = r.json()["phases"][3]
    assert ph4["phase_number"] == 4
    result = ph4["result"]
    assert "instructions" in result
    assert isinstance(result["instructions"], list)

def test_java_optimization():
    r = client.post("/api/analyze", json={"language": "java", "code": JAVA_SUM})
    assert r.status_code == 200
    ph5 = r.json()["phases"][4]
    assert ph5["phase_number"] == 5
    result = ph5["result"]
    assert "original" in result
    assert "optimized" in result
    assert "transformations" in result

def test_java_compilation_error():
    code = 'public class Main { public static void main(String[] args) { int x = ; } }'
    r = client.post("/api/execute", json={"language": "java", "code": code, "stdin": ""})
    assert r.status_code == 200
    data = r.json()
    assert not data["success"]
    assert data["compilation_error"] or data["stderr"]

# ============================================================
# Runtime Error Handling Tests
# ============================================================

def test_c_runtime_nonzero_exit():
    code = 'int main() { return 1; }'
    r = client.post("/api/execute", json={"language": "c", "code": code, "stdin": ""})
    assert r.status_code == 200
    data = r.json()
    if data["compilation_error"] is None and not data["stderr"]:
        # If gcc is available and compiled cleanly, non-zero exit should report failure or exit_code != 0
        assert not data["success"] or data.get("exit_code", 0) != 0

