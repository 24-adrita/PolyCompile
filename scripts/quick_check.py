import requests, json, sys, time

BASE_URL = "http://127.0.0.1:8000/api"
TIMEOUT = 15  # seconds per request

LANGUAGES = {
    "c": {
        "name": "C",
        "hello": "#include <stdio.h>\nint main(){printf(\"Hello World\\n\");return 0;}",
        "arithmetic": "#include <stdio.h>\nint main(){int a=3,b=4;int c=a*b+2;printf(\"%d\\n\",c);return 0;}",
        "ifelse": "#include <stdio.h>\nint main(){int x=5; if(x>3){printf(\"big\\n\");} else {printf(\"small\\n\");} return 0;}",
        "loop": "#include <stdio.h>\nint main(){for(int i=0;i<3;i++){printf(\"%d\\n\",i);}return 0;}",
        "function": "#include <stdio.h>\nint add(int a,int b){return a+b;}\nint main(){printf(\"%d\\n\", add(2,3));return 0;}",
        "syntax_error": "#include <stdio.h>\nint main(){printf(\"Missing semicolon\") return 0;}",
        "semantic_error": "#include <stdio.h>\nint main(){printf(\"%d\\n\", x);return 0;}",
    },
    "cpp": {
        "name": "C++",
        "hello": "#include <iostream>\nusing namespace std;\nint main(){cout << \"Hello World\" << endl; return 0;}",
        "arithmetic": "#include <iostream>\nusing namespace std;\nint main(){int a=3,b=4;int c=a*b+2;cout<<c<<endl;return 0;}",
        "ifelse": "#include <iostream>\nusing namespace std;\nint main(){int x=5; if(x>3) cout<<\"big\"<<endl; else cout<<\"small\"<<endl; return 0;}",
        "loop": "#include <iostream>\nusing namespace std;\nint main(){for(int i=0;i<3;i++) cout<<i<<endl; return 0;}",
        "function": "#include <iostream>\nusing namespace std;\nint add(int a,int b){return a+b;}\nint main(){cout<<add(2,3)<<endl; return 0;}",
        "syntax_error": "#include <iostream>\nusing namespace std;\nint main(){cout << \"Missing semicolon\" return 0;}",
        "semantic_error": "#include <iostream>\nusing namespace std;\nint main(){cout<<x<<endl; return 0;}",
    },
    "java": {
        "name": "Java",
        "hello": "public class Main { public static void main(String[] args) { System.out.println(\"Hello World\"); } }",
        "arithmetic": "public class Main { public static void main(String[] args) { int a=3,b=4; int c=a*b+2; System.out.println(c); } }",
        "ifelse": "public class Main { public static void main(String[] args) { int x=5; if(x>3) System.out.println(\"big\"); else System.out.println(\"small\"); } }",
        "loop": "public class Main { public static void main(String[] args) { for(int i=0;i<3;i++) System.out.println(i); } }",
        "method": "public class Main { static int add(int a,int b){return a+b;} public static void main(String[] args){ System.out.println(add(2,3)); } }",
        "syntax_error": "public class Main { public static void main(String[] args) { System.out.println(\"Missing brace\"); }",
        "semantic_error": "public class Main { public static void main(String[] args) { System.out.println(x); } }",
    },
}


def call_api(endpoint, payload):
    try:
        resp = requests.post(f"{BASE_URL}/{endpoint}", json=payload, timeout=TIMEOUT)
        resp.raise_for_status()
        return resp.json()
    except Exception as e:
        return {"error": str(e)}


def check_phases(analyze, lang, expect_success):
    phases = analyze.get('phases', [])
    if len(phases) != 6:
        return False, f"Expected 6 phases, got {len(phases)}"
    for i, ph in enumerate(phases, start=1):
        if ph.get('phase_number') != i:
            return False, f"Phase number mismatch at {i}"
        if 'result' not in ph:
            return False, f"Phase {i} missing result"
        # checks for phases 1-5
        if i == 1 and not isinstance(ph['result'], list):
            return False, "Lexer result not list"
        if i == 2 and not isinstance(ph['result'].get('ast'), dict):
            return False, "Parser missing ast"
        if i == 3 and not isinstance(ph['result'].get('symbol_table'), list):
            return False, "Semantic missing symbol_table"
        if i == 4 and not isinstance(ph['result'].get('instructions'), list):
            return False, "IR missing instructions"
        if i == 5 and not (isinstance(ph['result'].get('original'), list) and isinstance(ph['result'].get('optimized'), list)):
            return False, "Optimizer missing lists"
        if i == 6:
            if expect_success:
                if not ph.get('success'):
                    return False, "Target phase reported failure for valid program"
                if lang == 'java':
                    if not isinstance(ph['result'].get('bytecode'), str):
                        return False, "Java target missing bytecode"
                else:
                    if not isinstance(ph['result'].get('assembly'), str):
                        return False, f"{lang.upper()} target missing assembly"
            else:
                if ph.get('success'):
                    return False, "Target phase succeeded unexpectedly for invalid program"
                if not isinstance(ph['result'].get('compiler_error'), str):
                    return False, "Target missing compiler_error for failure"
                if not isinstance(ph['result'].get('failure_reason'), str):
                    return False, "Target missing failure_reason for failure"
    return True, "All phases ok"


def run_test(lang, code, expect_success, description):
    result = {"description": description, "expect_success": expect_success}
    analyze = call_api("analyze", {"language": lang, "code": code})
    if 'error' in analyze:
        result["analyze_error"] = analyze["error"]
        result["status"] = "FAIL"
        return result
    ok, msg = check_phases(analyze, lang, expect_success)
    if not ok:
        result["phase_error"] = msg
        result["status"] = "FAIL"
        return result
    exec_res = call_api("execute", {"language": lang, "code": code, "stdin": ""})
    if 'error' in exec_res:
        result["execute_error"] = exec_res["error"]
        result["status"] = "FAIL"
        return result
    success = exec_res.get('success', False)
    if expect_success:
        if not success:
            result["status"] = "FAIL"
            result["exec_fail"] = "Expected success but got failure"
        else:
            result["status"] = "PASS"
            result["output"] = exec_res.get('stdout', '').strip()
    else:
        if success:
            result["status"] = "FAIL"
            result["exec_unexpected_success"] = "Expected failure but succeeded"
        else:
            result["status"] = "PASS"
    return result


def main():
    log_lines = []
    # Hello World sanity
    for lang, data in LANGUAGES.items():
        res = run_test(lang, data["hello"], True, f"{data['name']} Hello World")
        log_lines.append(json.dumps({"lang": lang, "test": "hello", **res}))
    # Representative suite
    suite = [
        ("arithmetic", True),
        ("ifelse", True),
        ("loop", True),
        ("function", True),
        ("method", True),
        ("syntax_error", False),
        ("semantic_error", False),
    ]
    for test_name, expect in suite:
        for lang, data in LANGUAGES.items():
            if test_name not in data:
                continue
            res = run_test(lang, data[test_name], expect, f"{data['name']} {test_name.replace('_', ' ').title()}")
            log_lines.append(json.dumps({"lang": lang, "test": test_name, **res}))
    log_path = "C:/Users/HP/.gemini/antigravity/scratch/MultiLang-Compiler-Lab/scripts/quick_check.log"
    with open(log_path, "w", encoding="utf-8") as f:
        for line in log_lines:
            f.write(line + "\n")
    print(f"Quick check completed. Log written to {log_path}")

if __name__ == "__main__":
    main()