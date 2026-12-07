import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import express from 'express';
import { CompilerService } from '../server/compilerService.ts';
import { checkEnvironment } from '../server/environment.ts';
import { extractJavaEntryMeta } from '../server/runner.ts';

const service = new CompilerService();

const C_SAMPLE = `#include <stdio.h>

int main(void) {
    int a = 10, b = 20;
    int sum = a + b;
    printf("Sum = %d\\n", sum);
    return 0;
}`;

const CPP_SAMPLE = `#include <iostream>
#include <vector>
using namespace std;

int main() {
    int a = 10, b = 20;
    vector<int> nums = {a, b};
    int sum = nums[0] + nums[1];
    cout << "Sum = " << sum << endl;
    return 0;
}`;

const JAVA_SAMPLE = `public class Main {
    public static void main(String[] args) {
        int a = 10, b = 20;
        int sum = a + b;
        System.out.println("Sum = " + sum);
    }
}`;

test('environment check finds gcc, g++, java, javac, and javap', () => {
  const env = checkEnvironment();
  assert.equal(env.gcc.available, true);
  assert.equal(env.gpp.available, true);
  assert.equal(env.java.available, true);
  assert.equal(env.javac.available, true);
  assert.equal(env.javap.available, true);
});

for (const [lang, code] of [
  ['c', C_SAMPLE],
  ['cpp', CPP_SAMPLE],
  ['java', JAVA_SAMPLE],
] as const) {
  test(`analyze integrates all 6 compiler phases for ${lang.toUpperCase()}`, () => {
    const res = service.analyze(lang, code);
    assert.equal(res.language, lang);
    assert.equal(res.success, true);
    assert.equal(res.phases.length, 6);

    const expectedNames = [
      'Lexical Analysis',
      'Syntax Analysis',
      'Semantic Analysis',
      'Intermediate Code Generation',
      'Code Optimization',
      'Target Code Generation',
    ];

    res.phases.forEach((phase, idx) => {
      assert.equal(phase.phase_number, idx + 1);
      assert.equal(phase.phase_name, expectedNames[idx]);
      assert.equal(phase.success, true, `${lang} phase ${idx + 1} failed: ${phase.errors.join(', ')}`);
      assert.ok(phase.result !== null && phase.result !== undefined);
    });

    // Phase 1: tokens
    assert.ok(Array.isArray(res.phases[0].result));
    assert.ok((res.phases[0].result as unknown[]).length > 5);

    // Phase 2: syntax analysis
    const p2 = res.phases[1].result as { status: string; constructs: string[] };
    assert.equal(p2.status, 'valid');
    assert.ok(Array.isArray(p2.constructs));

    // Phase 3: symbol table
    const p3 = res.phases[2].result as { symbol_table: Array<{ name: string }>; checks_passed: string[] };
    assert.ok(Array.isArray(p3.symbol_table));
    assert.ok(p3.symbol_table.some((s) => s.name === 'sum'));
    assert.ok(Array.isArray(p3.checks_passed));

    // Phase 4: TAC IR
    const p4 = res.phases[3].result as { instructions: string[] };
    assert.ok(Array.isArray(p4.instructions));
    assert.ok(p4.instructions.length > 0);

    // Phase 5: Optimization before/after
    const p5 = res.phases[4].result as {
      original: string[];
      optimized: string[];
      transformations: string[];
    };
    assert.ok(Array.isArray(p5.original) && p5.original.length > 0);
    assert.ok(Array.isArray(p5.optimized) && p5.optimized.length > 0);
    assert.ok(Array.isArray(p5.transformations));

    // Phase 6: Target code (assembly for C/C++, bytecode for Java)
    const p6 = res.phases[5].result as { assembly?: string; bytecode?: string };
    const target = p6.assembly || p6.bytecode || '';
    assert.equal(typeof target, 'string');
    assert.ok(target.trim().length > 0);
  });
}

test('execute compiles and runs C, C++, and Java programs with stdin', async () => {
  const cRes = await service.execute(
    'c',
    `#include <stdio.h>
int main(void) {
    int x = 0;
    if (scanf("%d", &x) == 1) printf("VAL=%d\\n", x * 2);
    return 0;
}`,
    '21\n'
  );
  assert.equal(cRes.success, true);
  assert.equal(cRes.exit_code, 0);
  assert.equal(cRes.stdout.trim(), 'VAL=42');

  const cppRes = await service.execute('cpp', CPP_SAMPLE);
  assert.equal(cppRes.success, true);
  assert.equal(cppRes.exit_code, 0);
  assert.equal(cppRes.stdout.trim(), 'Sum = 30');

  const javaRes = await service.execute('java', JAVA_SAMPLE);
  assert.equal(javaRes.success, true);
  assert.equal(javaRes.exit_code, 0);
  assert.equal(javaRes.stdout.trim(), 'Sum = 30');
});

test('execute reports compilation errors cleanly', async () => {
  const bad = await service.execute('c', 'int main(void) { return missing_var; }');
  assert.equal(bad.success, false);
  assert.notEqual(bad.exit_code, 0);
  assert.ok((bad.compilation_error || bad.stderr).length > 0);
});

test('analyze halts pipeline immediately at the failing phase and marks downstream phases BLOCKED', () => {
  const assertBlockedAfter = (
    res: ReturnType<typeof service.analyze>,
    failPhase: number
  ) => {
    assert.equal(res.success, false);
    assert.equal(res.status, 'FAILED');
    assert.equal(res.phases.length, 6);
    for (let i = 0; i < failPhase - 1; i += 1) {
      assert.equal(res.phases[i].success, true);
      assert.ok(res.phases[i].status === 'PASSED' || res.phases[i].status === 'WARNING');
      assert.equal(res.phases[i].executed, true);
    }
    assert.equal(res.phases[failPhase - 1].phase_number, failPhase);
    assert.equal(res.phases[failPhase - 1].success, false);
    assert.equal(res.phases[failPhase - 1].status, 'FAILED');
    assert.equal(res.phases[failPhase - 1].executed, true);
    for (let i = failPhase; i < 6; i += 1) {
      assert.equal(res.phases[i].success, false);
      assert.equal(res.phases[i].status, 'BLOCKED');
      assert.equal(res.phases[i].executed, false);
      assert.equal(res.phases[i].result, null);
    }
  };

  const emptyLex = service.analyze('c', '   ');
  assertBlockedAfter(emptyLex, 1);
  assert.ok((emptyLex.diagnostics?.length || 0) >= 1);
  assert.equal(emptyLex.diagnostics?.[0]?.location_available, false);
  assert.equal(emptyLex.diagnostics?.[0]?.location, 'Location unavailable');

  const badLex = service.analyze('c', 'int main(void) { int x = "unterminated; return 0; }');
  assertBlockedAfter(badLex, 1);

  const badSyntax = service.analyze('c', 'int main(void) { int x = ; return 0; }');
  assertBlockedAfter(badSyntax, 2);

  const badSemantic = service.analyze(
    'java',
    'public class Main { public static void main(String[] args) { int x = unknownVar; } }'
  );
  assertBlockedAfter(badSemantic, 3);
});

test('Java compiler passes all 6 phases and executes across diverse valid programs', async () => {
  const programs: Array<{ name: string; code: string; stdin?: string; expectedStdout: string }> = [
    {
      name: 'Hello World & UTF-8',
      code: `public class Main {
    public static void main(String[] args) {
        System.out.println("Hello, Java 17!");
    }
}`,
      expectedStdout: 'Hello, Java 17!',
    },
    {
      name: 'Variables, arithmetic, conditionals, loops, arrays',
      code: `public class Main {
    public static void main(String[] args) {
        int a = 10, b = 3;
        int sum = 0;
        int[][] grid = {{1, 2}, {3, 4}};
        for (int[] row : grid) {
            for (int v : row) sum += v;
        }
        int i = 0;
        while (i < 2) { sum += a / b; i++; }
        if (sum > 10) System.out.println(sum);
    }
}`,
      expectedStdout: '16',
    },
    {
      name: 'Overloaded methods, recursion, OOP inheritance',
      code: `class Base {
    protected int factor = 2;
}
class Calc extends Base {
    static int add(int x, int y) { return x + y; }
    static double add(double x, double y) { return x + y; }
    int scale(int n) { return n <= 1 ? factor : n * scale(n - 1); }
}
public class Main {
    public static void main(String[] args) {
        Calc c = new Calc();
        System.out.println(Calc.add(2, 3) + "," + (int) Calc.add(1.5, 2.5) + "," + c.scale(3));
    }
}`,
      expectedStdout: '5,4,12',
    },
    {
      name: 'Try-with-resources, multi-catch, Scanner stdin',
      code: `import java.util.Scanner;
public class Main {
    public static void main(String[] args) {
        try (Scanner sc = new Scanner(System.in)) {
            int n = sc.nextInt();
            System.out.println(n * 4);
        } catch (IllegalStateException | ArithmeticException ex) {
            System.out.println("ERR");
        }
    }
}`,
      stdin: '9\n',
      expectedStdout: '36',
    },
    {
      name: 'Enhanced switch arrow, switch expression, nested enum',
      code: `public class Main {
    enum Day { MON, TUE, WED }
    public static void main(String[] args) {
        Day d = Day.TUE;
        String res = switch (d) {
            case MON -> "Start";
            case TUE, WED -> "Mid";
        };
        System.out.println(res);
    }
}`,
      expectedStdout: 'Mid',
    },
    {
      name: 'Generics, records, lambdas, method references',
      code: `import java.util.*;
interface Mapper { int apply(int x); }
public class Main {
    record Pair(int a, int b) {
        int total() { return a + b; }
    }
    static <T> int count(List<T> list) { return list.size(); }
    public static void main(String[] args) {
        Mapper sq = x -> x * x;
        Pair p = new Pair(3, 4);
        List<String> items = Arrays.asList("a", "b");
        items.forEach(String::toUpperCase);
        System.out.println(sq.apply(5) + ":" + p.total() + ":" + count(items));
    }
}`,
      expectedStdout: '25:7:2',
    },
    {
      name: 'Custom public class name with helper class',
      code: `class Helper { static int dbl(int n) { return n * 2; } }
public class CustomEntry {
    public static void main(String[] args) {
        System.out.println(Helper.dbl(21));
    }
}`,
      expectedStdout: '42',
    },
  ];

  for (const prog of programs) {
    const an = service.analyze('java', prog.code);
    assert.equal(an.success, true, `${prog.name} analyze failed: ${an.errors.join('; ')}`);
    assert.equal(an.phases.length, 6, `${prog.name} did not run all 6 phases`);
    an.phases.forEach((ph) => {
      assert.equal(ph.success, true, `${prog.name} phase ${ph.phase_number} failed: ${ph.errors.join('; ')}`);
    });

    const ex = await service.execute('java', prog.code, prog.stdin || '');
    assert.equal(ex.success, true, `${prog.name} execute failed: ${ex.compilation_error || ex.stderr}`);
    assert.equal(ex.exit_code, 0);
    assert.equal(ex.stdout.trim(), prog.expectedStdout);
  }
});

test('Java invalid programs halt at exact failing phase without fake downstream output', () => {
  const cases: Array<{ name: string; code: string; failPhase: number }> = [
    {
      name: 'Lexical error (unterminated string)',
      code: `public class Main { public static void main(String[] args) { String s = "oops; } }`,
      failPhase: 1,
    },
    {
      name: 'Syntax error (missing semicolon)',
      code: `public class Main { public static void main(String[] args) { int x = 5 } }`,
      failPhase: 2,
    },
    {
      name: 'Semantic error (undefined variable)',
      code: `public class Main { public static void main(String[] args) { int x = missingVar; } }`,
      failPhase: 3,
    },
    {
      name: 'Semantic error (String assigned to int)',
      code: `public class Main { public static void main(String[] args) { int x = "bad"; } }`,
      failPhase: 3,
    },
    {
      name: 'Semantic error (non-boolean if condition)',
      code: `public class Main { public static void main(String[] args) { if (42) System.out.println(1); } }`,
      failPhase: 3,
    },
    {
      name: 'Semantic error (constructor returning value)',
      code: `public class Main { Main() { return 5; } public static void main(String[] args) {} }`,
      failPhase: 3,
    },
    {
      name: 'Semantic error (missing return statement in non-void method)',
      code: `public class Main { static int f() { int x = 1; } public static void main(String[] args) { f(); } }`,
      failPhase: 3,
    },
    {
      name: 'Semantic error (bare return in non-void method)',
      code: `public class Main { static int f() { return; } public static void main(String[] args) { f(); } }`,
      failPhase: 3,
    },
    {
      name: 'Semantic error (wrong argument count in method call)',
      code: `public class Main { static int add(int a, int b) { return a + b; } public static void main(String[] args) { int r = add(1); } }`,
      failPhase: 3,
    },
    {
      name: 'Semantic error (wrong argument type in method call)',
      code: `public class Main { static int add(int a, int b) { return a + b; } public static void main(String[] args) { int r = add(1, "two"); } }`,
      failPhase: 3,
    },
    {
      name: 'Semantic error (indexing non-array)',
      code: `public class Main { public static void main(String[] args) { int x = 5; int y = x[0]; } }`,
      failPhase: 3,
    },
    {
      name: 'Semantic error (indexing array with String)',
      code: `public class Main { public static void main(String[] args) { int[] a = {1, 2}; int y = a["0"]; } }`,
      failPhase: 3,
    },
  ];

  for (const tc of cases) {
    const res = service.analyze('java', tc.code);
    assert.equal(res.success, false, `${tc.name} unexpectedly passed`);
    assert.equal(res.status, 'FAILED');
    assert.equal(res.phases.length, 6, `${tc.name} did not return 6 phase slots`);
    for (let i = 0; i < tc.failPhase - 1; i += 1) {
      assert.equal(res.phases[i].success, true);
      assert.ok(res.phases[i].status === 'PASSED' || res.phases[i].status === 'WARNING');
      assert.equal(res.phases[i].executed, true);
    }
    assert.equal(res.phases[tc.failPhase - 1].success, false);
    assert.equal(res.phases[tc.failPhase - 1].status, 'FAILED');
    assert.equal(res.phases[tc.failPhase - 1].executed, true);
    assert.ok(res.phases[tc.failPhase - 1].errors.length > 0);
    for (let i = tc.failPhase; i < 6; i += 1) {
      assert.equal(res.phases[i].status, 'BLOCKED');
      assert.equal(res.phases[i].executed, false);
      assert.equal(res.phases[i].result, null);
    }
  }
});

test('Java Phases 1-5 handle complex valid Java constructs without false errors', () => {
  const cases: Array<{ name: string; code: string; checkIr?: (ir: string[]) => void }> = [
    {
      name: 'Unsigned right shift assignment >>>=',
      code: `public class Main { public static void main(String[] args) { int m = 16; m >>>= 2; System.out.println(m); } }`,
      checkIr: (ir) => assert.ok(ir.some((l) => l.includes('>>>'))),
    },
    {
      name: 'Relational < and > with parenthesized RHS (not misparsed as generics)',
      code: `public class Main { public static void main(String[] args) { int a = 1, b = 2, c = 3, d = 1; boolean ok = a < b && c > (d + 1); System.out.println(ok); } }`,
      checkIr: (ir) => {
        assert.ok(ir.some((l) => l.includes('a < b')));
        assert.ok(!ir.some((l) => l.includes('call a,')));
      },
    },
    {
      name: 'Explicit generic witness and qualified inner instantiation',
      code: `import java.util.*;
public class Main {
    class Node { int v; Node(int v) { this.v = v; } }
    public static void main(String[] args) {
        List<String> xs = Collections.<String>emptyList();
        Main m = new Main();
        Node n = m.new Node(10);
        System.out.println(xs.size() + n.v);
    }
}`,
    },
    {
      name: 'assert, synchronized, and yield identifier usage',
      code: `public class Main {
    static final Object LOCK = new Object();
    public static void main(String[] args) {
        int yield = 1;
        yield++;
        yield += 3;
        yield %= 2;
        assert yield >= 0 : "non-negative";
        synchronized (LOCK) {
            System.out.println(yield);
        }
    }
}`,
    },
    {
      name: 'Lambda block return inside void main & qualified packages/static imports/primitive .class',
      code: `import java.time.LocalDate;
import java.util.function.*;
import static java.lang.Math.*;
public class Main {
    public static void main(String[] args) {
        IntUnaryOperator op = x -> { int y = x * 2; return y + 1; };
        int mx = java.lang.Math.max(3, 7);
        double p = PI;
        Class<?> c = int.class;
        System.out.println(op.applyAsInt(4) + ":" + mx + ":" + (p > 3) + ":" + c.getName() + ":" + LocalDate.class.getSimpleName());
    }
}`,
    },
    {
      name: 'Constructor bare return, overloading, varargs, and 2D arrays',
      code: `class Box {
    int v;
    Box(int v) {
        if (v < 0) { this.v = 0; return; }
        this.v = v;
    }
    static int add(int a, int b) { return a + b; }
    static double add(double a, double b) { return a + b; }
    static int sumAll(int... nums) { int s = 0; for (int n : nums) s += n; return s; }
}
public class Main {
    public static void main(String[] args) {
        int[][] grid = {{1, 2}, {3, 4}};
        Box b = new Box(5);
        System.out.println(Box.add(1, 2) + ":" + (int) Box.add(1.5, 2.5) + ":" + Box.sumAll(1, 2, 3) + ":" + grid[1][0] + ":" + b.v);
    }
}`,
    },
  ];

  for (const tc of cases) {
    const res = service.analyze('java', tc.code);
    assert.ok(res.phases.length >= 5, `${tc.name} produced fewer than 5 phases`);
    for (let i = 0; i < 5; i += 1) {
      assert.equal(
        res.phases[i].success,
        true,
        `${tc.name} failed at Phase ${i + 1}: ${res.phases[i].errors.join('; ')}`
      );
    }
    if (tc.checkIr) {
      const ir = (res.phases[3].result as { instructions: string[] }).instructions;
      tc.checkIr(ir);
    }
  }
});

test('extractJavaEntryMeta selects public class and static main(String[]) over helper main()', () => {
  const meta = extractJavaEntryMeta(`
    class Helper { void main() {} }
    public class AppEntry {
        public static void main(String[] args) {}
    }
  `);
  assert.equal(meta.className, 'AppEntry');
  assert.equal(meta.entryClassName, 'AppEntry');
  assert.equal(meta.fqcn, 'AppEntry');

  const pkgMeta = extractJavaEntryMeta(`
    package demo.app;
    class Worker { void main() {} }
    class Runner { public static void main(String... args) {} }
  `);
  assert.equal(pkgMeta.packageName, 'demo.app');
  assert.equal(pkgMeta.entryClassName, 'Runner');
  assert.equal(pkgMeta.fqcn, 'demo.app.Runner');
});

test('HTTP server API routes and Render CORS headers work end-to-end', async () => {
  const app = express();
  const renderOriginRegex = /^https:\/\/[a-zA-Z0-9-]+\.onrender\.com$/;

  app.use('/api', (req, res, next) => {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
    if (origin && renderOriginRegex.test(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });
  app.use(express.json());
  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
  app.post('/api/analyze', (req, res) => {
    const { language, code } = req.body as { language?: string; code?: string };
    if (language !== 'c' && language !== 'cpp' && language !== 'java') {
      res.status(422).json({ detail: 'Language must be c, cpp, or java' });
      return;
    }
    res.json(service.analyze(language, code || ''));
  });
  app.post('/api/execute', async (req, res) => {
    const { language, code, stdin } = req.body as { language?: string; code?: string; stdin?: string };
    if (language !== 'c' && language !== 'cpp' && language !== 'java') {
      res.status(422).json({ detail: 'Language must be c, cpp, or java' });
      return;
    }
    res.json(await service.execute(language, code || '', stdin || ''));
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const healthRes = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'https://polycompile-ti9j.onrender.com' },
    });
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('access-control-allow-origin'), 'https://polycompile-ti9j.onrender.com');

    const invalidRes = await fetch(`${baseUrl}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ language: 'python', code: 'print(1)' }),
    });
    assert.equal(invalidRes.status, 422);

    const execRes = await fetch(`${baseUrl}/api/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ language: 'c', code: C_SAMPLE, stdin: '' }),
    });
    assert.equal(execRes.status, 200);
    const execJson = (await execRes.json()) as { success: boolean; stdout: string };
    assert.equal(execJson.success, true);
    assert.equal(execJson.stdout.trim(), 'Sum = 30');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Java compilation, execution, stdin, compilation error, and runtime ArithmeticException work end-to-end', async () => {
  // Test 1: Hello World
  const helloCode = `public class Main {
    public static void main(String[] args) {
        System.out.println("Hello World");
    }
}`;
  const helloAn = service.analyze('java', helloCode);
  assert.equal(helloAn.success, true);
  assert.equal(helloAn.phases.length, 6);
  const helloEx = await service.execute('java', helloCode);
  assert.equal(helloEx.success, true);
  assert.equal(helloEx.exit_code, 0);
  assert.equal(helloEx.stdout.trim(), 'Hello World');

  // Test 2: User Input (Scanner)
  const inputCode = `import java.util.Scanner;

public class Main {
    public static void main(String[] args) {
        Scanner sc = new Scanner(System.in);
        int a = sc.nextInt();
        int b = sc.nextInt();
        System.out.println(a + b);
    }
}`;
  const inputAn = service.analyze('java', inputCode);
  assert.equal(inputAn.success, true);
  const inputEx = await service.execute('java', inputCode, '10\n20\n');
  assert.equal(inputEx.success, true);
  assert.equal(inputEx.exit_code, 0);
  assert.equal(inputEx.stdout.trim(), '30');

  // Test 3: Compilation Error
  const compErrCode = `public class Main {
    public static void main(String[] args) {
        int x = "Hello";
    }
}`;
  const compErrAn = service.analyze('java', compErrCode);
  assert.equal(compErrAn.success, false);
  assert.equal(compErrAn.status, 'FAILED');
  assert.equal(compErrAn.phases.length, 6);
  assert.equal(compErrAn.phases[2].success, false);
  assert.equal(compErrAn.phases[2].status, 'FAILED');
  assert.equal(compErrAn.phases[3].status, 'BLOCKED');
  const compErrEx = await service.execute('java', compErrCode);
  assert.equal(compErrEx.success, false);
  assert.notEqual(compErrEx.exit_code, 0);
  assert.ok((compErrEx.compilation_error || compErrEx.stderr).includes('incompatible types'));

  // Test 4: Runtime Error (ArithmeticException)
  const runtimeErrCode = `public class Main {
    public static void main(String[] args) {
        int a = 10 / 0;
        System.out.println(a);
    }
}`;
  const runtimeAn = service.analyze('java', runtimeErrCode);
  assert.equal(runtimeAn.success, true);
  assert.equal(runtimeAn.phases.length, 6);
  const runtimeEx = await service.execute('java', runtimeErrCode);
  assert.equal(runtimeEx.success, false);
  assert.notEqual(runtimeEx.exit_code, 0);
  assert.equal(runtimeEx.compilation_error, undefined);
  assert.ok(runtimeEx.stderr.includes('ArithmeticException'));
});

test('Phase 1 lexical error detection accurately catches malformed literals, escapes, and comments', () => {
  const lexicalCases: Array<{ name: string; lang: 'c' | 'cpp' | 'java'; code: string }> = [
    { name: 'C hex literal missing digits', lang: 'c', code: 'int main(void) { int x = 0x; return 0; }' },
    { name: 'C binary invalid digit', lang: 'c', code: 'int main(void) { int x = 0b102; return 0; }' },
    { name: 'C octal invalid digit', lang: 'c', code: 'int main(void) { int x = 08; return 0; }' },
    { name: 'C++ numeric identifier suffix', lang: 'cpp', code: 'int main() { int x = 123abc; return 0; }' },
    { name: 'C multiple decimal dots', lang: 'c', code: 'int main(void) { double x = 1.2.3; return 0; }' },
    { name: 'C empty char literal', lang: 'c', code: "int main(void) { char c = ''; return 0; }" },
    {
      name: 'Java multi-char literal',
      lang: 'java',
      code: "public class Main { public static void main(String[] args) { char c = 'ab'; } }",
    },
    {
      name: 'Java illegal escape sequence',
      lang: 'java',
      code: 'public class Main { public static void main(String[] args) { String s = "\\q"; } }',
    },
    {
      name: 'Java invalid # character',
      lang: 'java',
      code: 'public class Main { public static void main(String[] args) { int x = 1 # 2; } }',
    },
    {
      name: 'C unterminated block comment',
      lang: 'c',
      code: 'int main(void) { /* not closed\nreturn 0; }',
    },
  ];

  for (const tc of lexicalCases) {
    const res = service.analyze(tc.lang, tc.code);
    assert.equal(res.success, false, `${tc.name} should fail`);
    assert.equal(res.phases[0].status, 'FAILED', `${tc.name} should fail Phase 1`);
    assert.equal(res.phases[1].status, 'BLOCKED', `${tc.name} should block Phase 2`);
    const diags = res.phases[0].diagnostics ?? [];
    assert.ok(diags.length >= 1, `${tc.name} missing structured diagnostic`);
    assert.ok(diags[0].id.startsWith('P1-E-'), `${tc.name} diagnostic ID should start with P1-E- (got ${diags[0].id})`);
    assert.equal(diags[0].location_available, true);
    assert.ok((diags[0].snippet || '').length > 0);
    assert.ok(diags[0].explanation.length > 0);
  }
});

test('Phase 2 syntax error detection handles structural errors without misrouting', () => {
  const syntaxCases: Array<{ name: string; lang: 'c' | 'cpp' | 'java'; code: string }> = [
    { name: 'C trailing comma in parameter list', lang: 'c', code: 'void f(int a, ) {}\nint main(void) { return 0; }' },
    { name: 'C++ unbalanced closing brace', lang: 'cpp', code: 'int main() { int a = 1; ' },
    { name: 'Java missing parenthesis in condition', lang: 'java', code: 'public class Main { public static void main(String[] args) { if (true { } } }' },
    { name: 'Java malformed class header', lang: 'java', code: 'public class { public static void main(String[] args) {} }' },
  ];

  for (const tc of syntaxCases) {
    const res = service.analyze(tc.lang, tc.code);
    assert.equal(res.success, false, `${tc.name} should fail`);
    assert.equal(res.phases[0].status, 'PASSED', `${tc.name} should pass Phase 1`);
    assert.equal(res.phases[1].status, 'FAILED', `${tc.name} should fail Phase 2`);
    assert.equal(res.phases[2].status, 'BLOCKED', `${tc.name} should block Phase 3`);
    const diags = res.phases[1].diagnostics ?? [];
    assert.ok(diags.length >= 1, `${tc.name} missing Phase 2 diagnostic`);
    assert.ok(diags[0].id.startsWith('P2-E-'), `${tc.name} diagnostic ID should start with P2-E- (got ${diags[0].id})`);
  }
});

test('Phase 3 semantic errors including invalid lvalues (10 = 20;) fail Phase 3 and NEVER Phase 6', () => {
  const semanticCases: Array<{ name: string; lang: 'c' | 'cpp' | 'java'; code: string }> = [
    { name: 'C invalid lvalue 10 = 20;', lang: 'c', code: 'int main(void) { 10 = 20; return 0; }' },
    { name: 'C++ invalid lvalue 10 = 20;', lang: 'cpp', code: 'int main() { 10 = 20; return 0; }' },
    {
      name: 'Java invalid lvalue 10 = 20;',
      lang: 'java',
      code: 'public class Main { public static void main(String[] args) { 10 = 20; } }',
    },
    { name: 'C const reassignment', lang: 'c', code: 'int main(void) { const int x = 1; x = 2; return 0; }' },
    {
      name: 'Java final reassignment',
      lang: 'java',
      code: 'public class Main { public static void main(String[] args) { final int x = 1; x = 2; } }',
    },
    { name: 'C++ undeclared variable', lang: 'cpp', code: 'int main() { return nope; }' },
    { name: 'C duplicate variable declaration', lang: 'c', code: 'int main(void) { int a = 1; int a = 2; return a; }' },
  ];

  for (const tc of semanticCases) {
    const res = service.analyze(tc.lang, tc.code);
    assert.equal(res.success, false, `${tc.name} should fail`);
    assert.equal(res.phases[0].status, 'PASSED', `${tc.name} should pass Phase 1`);
    assert.equal(res.phases[1].status, 'PASSED', `${tc.name} should pass Phase 2`);
    assert.equal(res.phases[2].status, 'FAILED', `${tc.name} MUST fail Phase 3`);
    assert.equal(res.phases[3].status, 'BLOCKED', `${tc.name} must block Phase 4`);
    assert.equal(res.phases[4].status, 'BLOCKED', `${tc.name} must block Phase 5`);
    assert.equal(res.phases[5].status, 'BLOCKED', `${tc.name} must block Phase 6 (not fail Phase 6!)`);
    const diags = res.phases[2].diagnostics ?? [];
    assert.ok(diags.length >= 1, `${tc.name} missing Phase 3 diagnostic`);
    assert.ok(diags[0].id.startsWith('P3-E-'), `${tc.name} diagnostic ID should start with P3-E- (got ${diags[0].id})`);
  }
});

test('Multiple diagnostics in one phase and compiler warnings are reported accurately', () => {
  const multiSemantic = service.analyze(
    'c',
    `int main(void) {
    int a = missingOne;
    int b = missingTwo;
    return a + b;
}`
  );
  assert.equal(multiSemantic.success, false);
  assert.equal(multiSemantic.phases[2].status, 'FAILED');
  assert.ok((multiSemantic.phases[2].diagnostics?.length ?? 0) >= 2);
  assert.ok((multiSemantic.summary?.total_errors ?? 0) >= 2);

  // Valid C program with unused variable triggers compiler warning while succeeding
  const cWarning = service.analyze(
    'c',
    `#include <stdio.h>
int main(void) {
    int unusedVar = 42;
    printf("ok\\n");
    return 0;
}`
  );
  assert.equal(cWarning.success, true);
  assert.equal(cWarning.status, 'WARNING');
  assert.ok((cWarning.summary?.total_warnings ?? 0) >= 1);
  assert.equal(cWarning.phases[2].status, 'WARNING');
  assert.equal(cWarning.phases[5].status, 'PASSED');
});

test('Phase 4 verifies TAC integrity and Phase 5 performs CSE and unreachable code elimination', () => {
  const res = service.analyze(
    'c',
    `int compute(int a, int b) {
    int x = a + b;
    int y = a + b;
    return x + y;
    int unreachableVar = 99;
}
int main(void) {
    return compute(4, 5);
}`
  );
  assert.equal(res.success, true, `Analyze failed: ${res.errors.join('; ')}`);

  const p4 = res.phases[3].result as {
    instructions: string[];
    verifications?: string[];
  };
  assert.ok(Array.isArray(p4.verifications) && p4.verifications.length >= 2);
  assert.ok(p4.verifications.every((v) => typeof v === 'string' && v.trim().length > 0));

  const p5 = res.phases[4].result as {
    original: string[];
    optimized: string[];
    transformations: string[];
    techniques_applied?: Array<{ technique: string; count: number }>;
  };
  assert.ok(
    p5.transformations.some((t) => t.toLowerCase().includes('common subexpression elimination')),
    `Expected CSE transform, got: ${p5.transformations.join(' | ')}`
  );
  assert.ok(
    p5.transformations.some((t) => t.toLowerCase().includes('unreachable code elimination')),
    `Expected unreachable code transform, got: ${p5.transformations.join(' | ')}`
  );
  const techMap = new Map((p5.techniques_applied || []).map((t) => [t.technique, t.count]));
  assert.ok((techMap.get('Common Subexpression Elimination') ?? 0) >= 1);
  assert.ok((techMap.get('Unreachable Code Elimination') ?? 0) >= 1);
});

