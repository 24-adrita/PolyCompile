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

test('analyze rejects syntax and semantic errors cleanly', () => {
  const badSyntax = service.analyze('c', 'int main(void) { int x = ; return 0; }');
  assert.equal(badSyntax.success, false);
  assert.equal(badSyntax.phases[1].success, false);

  const badSemantic = service.analyze('java', 'public class Main { public static void main(String[] args) { int x = unknownVar; } }');
  assert.equal(badSemantic.success, false);
  assert.equal(badSemantic.phases[2].success, false);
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
