import requests, json, sys

def test(lang, code):
    url = 'http://127.0.0.1:8000/api/analyze'
    payload = {'language': lang, 'code': code}
    r = requests.post(url, json=payload)
    print('Analyze', lang, r.status_code)
    print(json.dumps(r.json(), indent=2)[:1000])
    exec_url = 'http://127.0.0.1:8000/api/execute'
    r2 = requests.post(exec_url, json={'language': lang, 'code': code, 'stdin': ''})
    print('Execute', lang, r2.status_code)
    print(json.dumps(r2.json(), indent=2)[:500])

if __name__ == '__main__':
    c_code = '#include <stdio.h>\nint main(){int a=10;int b=20;printf("Sum = %d\\n", a+b);return 0;}'
    cpp_code = '#include <iostream>\nusing namespace std;\nint main(){int a=10;int b=20;cout << "Sum = " << a+b << endl;return 0;}'
    java_code = 'public class Main {\n    public static void main(String[] args) {\n        int a = 10;\n        int b = 20;\n        System.out.println("Sum = " + (a + b));\n    }\n}'
    for lang, code in [('c', c_code), ('cpp', cpp_code), ('java', java_code)]:
        test(lang, code)
