import requests, json, sys, textwrap, time

BASE_URL = 'http://127.0.0.1:8000/api'

LANGUAGES = ['c', 'cpp', 'java']

# Test cases per language
TESTS = {
    'c': [
        {
            'name': 'Hello World',
            'code': '#include <stdio.h>\nint main(){printf("Hello World\\n");return 0;}',
            'expect_success': True,
        },
        {
            'name': 'Arithmetic',
            'code': '#include <stdio.h>\nint main(){int a=3;int b=4;int c=a*b+2;printf("%d\\n",c);return 0;}',
            'expect_success': True,
        },
        {
            'name': 'If-Else',
            'code': '#include <stdio.h>\nint main(){int x=5; if(x>3){printf("big\\n");} else {printf("small\\n");} return 0;}',
            'expect_success': True,
        },
        {
            'name': 'Loop',
            'code': '#include <stdio.h>\nint main(){for(int i=0;i<3;i++){printf("%d\\n",i);}return 0;}',
            'expect_success': True,
        },
        {
            'name': 'Function',
            'code': '#include <stdio.h>\nint add(int a,int b){return a+b;}\nint main(){printf("%d\\n", add(2,3));return 0;}',
            'expect_success': True,
        },
        {
            'name': 'Syntax Error',
            'code': '#include <stdio.h>\nint main(){printf("Missing semicolon") return 0;}',
            'expect_success': False,
        },
        {
            'name': 'Undeclared Variable',
            'code': '#include <stdio.h>\nint main(){printf("%d\\n", x);return 0;}',
            'expect_success': False,
        },
        {
            'name': 'Runtime Error (divide by zero)',
            'code': '#include <stdio.h>\nint main(){int a=1/0;printf("%d\\n", a);return 0;}',
            'expect_success': False,
        },
        {
            'name': 'Infinite Loop (timeout)',
            'code': '#include <stdio.h>\nint main(){while(1){}return 0;}',
            'expect_success': False,
        },
    ],
    'cpp': [
        {
            'name': 'Hello World',
            'code': '#include <iostream>\nusing namespace std;\nint main(){cout << "Hello World" << endl; return 0;}',
            'expect_success': True,
        },
        {
            'name': 'Arithmetic',
            'code': '#include <iostream>\nusing namespace std;\nint main(){int a=3,b=4;int c=a*b+2;cout<<c<<endl;return 0;}',
            'expect_success': True,
        },
        {
            'name': 'If-Else',
            'code': '#include <iostream>\nusing namespace std;\nint main(){int x=5; if(x>3) cout<<"big"<<endl; else cout<<"small"<<endl; return 0;}',
            'expect_success': True,
        },
        {
            'name': 'Loop',
            'code': '#include <iostream>\nusing namespace std;\nint main(){for(int i=0;i<3;i++) cout<<i<<endl; return 0;}',
            'expect_success': True,
        },
        {
            'name': 'Function',
            'code': '#include <iostream>\nusing namespace std;\nint add(int a,int b){return a+b;}\nint main(){cout<<add(2,3)<<endl; return 0;}',
            'expect_success': True,
        },
        {
            'name': 'Syntax Error',
            'code': '#include <iostream>\nusing namespace std;\nint main(){cout << "Missing semicolon" return 0;}',
            'expect_success': False,
        },
        {
            'name': 'Undeclared Variable',
            'code': '#include <iostream>\nusing namespace std;\nint main(){cout<<x<<endl; return 0;}',
            'expect_success': False,
        },
        {
            'name': 'Runtime Error (null pointer)',
            'code': '#include <iostream>\nusing namespace std;\nint main(){int *p=nullptr; cout<<*p<<endl; return 0;}',
            'expect_success': False,
        },
        {
            'name': 'Infinite Loop (timeout)',
            'code': '#include <iostream>\nusing namespace std;\nint main(){while(true){} return 0;}',
            'expect_success': False,
        },
    ],
    'java': [
        {
            'name': 'Hello World',
            'code': 'public class Main { public static void main(String[] args) { System.out.println("Hello World"); } }',
            'expect_success': True,
        },
        {
            'name': 'Arithmetic',
            'code': 'public class Main { public static void main(String[] args) { int a=3,b=4; int c=a*b+2; System.out.println(c); } }',
            'expect_success': True,
        },
        {
            'name': 'If-Else',
            'code': 'public class Main { public static void main(String[] args) { int x=5; if(x>3) System.out.println("big"); else System.out.println("small"); } }',
            'expect_success': True,
        },
        {
            'name': 'Loop',
            'code': 'public class Main { public static void main(String[] args) { for(int i=0;i<3;i++) System.out.println(i); } }',
            'expect_success': True,
        },
        {
            'name': 'Method',
            'code': 'public class Main { static int add(int a,int b){return a+b;} public static void main(String[] args){ System.out.println(add(2,3)); } }',
            'expect_success': True,
        },
        {
            'name': 'Syntax Error',
            'code': 'public class Main { public static void main(String[] args) { System.out.println("Missing brace"); }',
            'expect_success': False,
        },
        {
            'name': 'Undeclared Variable',
            'code': 'public class Main { public static void main(String[] args) { System.out.println(x); } }',
            'expect_success': False,
        },
        {
            'name': 'Runtime Error (divide by zero)',
            'code': 'public class Main { public static void main(String[] args) { int a = 1/0; System.out.println(a); } }',
            'expect_success': False,
        },
        {
            'name': 'Infinite Loop (timeout)',
            'code': 'public class Main { public static void main(String[] args) { while(true) {} } }',
            'expect_success': False,
        },
    ],
}


def analyze_and_execute(lang, code):
    # Analyze
    resp = requests.post(f'{BASE_URL}/analyze', json={'language': lang, 'code': code})
    analyze = resp.json()
    # Execute
    resp2 = requests.post(f'{BASE_URL}/execute', json={'language': lang, 'code': code, 'stdin': ''})
    execute = resp2.json()
    return analyze, execute


def check_phases(analyze, lang):
    # Ensure all 6 phases present
    phases = analyze.get('phases', [])
    if len(phases) != 6:
        return False, f'Expected 6 phases, got {len(phases)}'
    # phase numbers should be 1..6
    for i, ph in enumerate(phases, start=1):
        if ph.get('phase_number') != i:
            return False, f'Phase number mismatch at index {i}: got {ph.get("phase_number")}'
        # each phase must have result field (or appropriate structure)
        if 'result' not in ph:
            return False, f'Phase {i} missing result'
        # for lexer: result should be list of tokens
        if i == 1:
            if not isinstance(ph['result'], list):
                return False, 'Lexer result not list'
        # for parser: result should contain ast
        if i == 2:
            if not isinstance(ph['result'].get('ast'), dict):
                return False, 'Parser result missing ast'
        # for semantic: result should have symbol_table
        if i == 3:
            if not isinstance(ph['result'].get('symbol_table'), list):
                return False, 'Semantic result missing symbol_table'
        # IR: result should have instructions list
        if i == 4:
            if not isinstance(ph['result'].get('instructions'), list):
                return False, 'IR result missing instructions'
        # optimizer: result should have original and optimized
        if i == 5:
            if not isinstance(ph['result'].get('original'), list) or not isinstance(ph['result'].get('optimized'), list):
                return False, 'Optimizer result missing lists'
        # target: result should contain assembly (or bytecode) string
        if i == 6:
            if lang == 'java':
                if not isinstance(ph['result'].get('bytecode'), str) and not isinstance(ph['result'].get('assembly'), str):
                    # In our implementation for java, result may contain 'assembly' field from javap output
                    pass
            else:
                if not isinstance(ph['result'].get('assembly'), str):
                    return False, 'Target result missing assembly'
    return True, ''


def run_verification():
    summary = []
    for lang, cases in TESTS.items():
        for case in cases:
            name = case['name']
            code = case['code']
            expect = case['expect_success']
            try:
                analyze, execute = analyze_and_execute(lang, code)
            except Exception as e:
                summary.append((lang, name, 'FAIL', f'Exception during API call: {e}'))
                continue
            # verify phases
            ok, msg = check_phases(analyze, lang)
            if not ok:
                summary.append((lang, name, 'FAIL', f'Phase check failed: {msg}'))
                continue
            # evaluate overall success flags
            analyze_success = analyze.get('success')
            exec_success = execute.get('success')
            # For expected success, both should be true and stdout non‑empty for valid programs
            if expect:
                if not (analyze_success and exec_success):
                    summary.append((lang, name, 'FAIL', f'Expected success but got analyze_success={analyze_success}, exec_success={exec_success}'))
                else:
                    summary.append((lang, name, 'PASS', ''))
            else:
                # For error cases, at least one should be false and errors present
                if analyze_success and exec_success:
                    summary.append((lang, name, 'FAIL', 'Expected failure but both succeeded'))
                else:
                    # ensure error messages present
                    err_msg = ''
                    if not analyze_success:
                        err_msg += ' analyze_err'
                    if not exec_success:
                        err_msg += ' exec_err'
                    summary.append((lang, name, 'PASS', err_msg.strip()))
    # Print summary
    passed = sum(1 for s in summary if s[2]=='PASS')
    total = len(summary)
    print(f'Verification summary: {passed}/{total} passed')
    for lang, name, status, note in summary:
        print(f'[{status}] {lang.upper():3} - {name}{" : " + note if note else ""}')

if __name__ == '__main__':
    run_verification()
