import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import express from 'express';
import { CompilerService } from '../server/compilerService.ts';
import { checkEnvironment } from '../server/environment.ts';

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

test('analyze halts pipeline immediately at the failing phase', () => {
  const emptyLex = service.analyze('c', '   ');
  assert.equal(emptyLex.success, false);
  assert.equal(emptyLex.phases.length, 1);
  assert.equal(emptyLex.phases[0].phase_number, 1);
  assert.equal(emptyLex.phases[0].success, false);

  const badLex = service.analyze('c', 'int main(void) { int x = "unterminated; return 0; }');
  assert.equal(badLex.success, false);
  assert.equal(badLex.phases.length, 1);
  assert.equal(badLex.phases[0].phase_number, 1);
  assert.equal(badLex.phases[0].success, false);

  const badSyntax = service.analyze('c', 'int main(void) { int x = ; return 0; }');
  assert.equal(badSyntax.success, false);
  assert.equal(badSyntax.phases.length, 2);
  assert.equal(badSyntax.phases[0].success, true);
  assert.equal(badSyntax.phases[1].phase_number, 2);
  assert.equal(badSyntax.phases[1].success, false);

  const badSemantic = service.analyze(
    'java',
    'public class Main { public static void main(String[] args) { int x = unknownVar; } }'
  );
  assert.equal(badSemantic.success, false);
  assert.equal(badSemantic.phases.length, 3);
  assert.equal(badSemantic.phases[0].success, true);
  assert.equal(badSemantic.phases[1].success, true);
  assert.equal(badSemantic.phases[2].phase_number, 3);
  assert.equal(badSemantic.phases[2].success, false);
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
  ];

  for (const tc of cases) {
    const res = service.analyze('java', tc.code);
    assert.equal(res.success, false, `${tc.name} unexpectedly passed`);
    assert.equal(res.phases.length, tc.failPhase, `${tc.name} ran wrong number of phases`);
    for (let i = 0; i < tc.failPhase - 1; i += 1) {
      assert.equal(res.phases[i].success, true);
    }
    assert.equal(res.phases[tc.failPhase - 1].success, false);
    assert.ok(res.phases[tc.failPhase - 1].errors.length > 0);
  }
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
