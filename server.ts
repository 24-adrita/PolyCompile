import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CompilerService } from './server/compilerService.ts';
import { checkEnvironment, ensureJdkAvailable, resolveJavaHome } from './server/environment.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

const SUPPORTED_LANGUAGES = new Set(['c', 'cpp', 'java']);

const LANGUAGES_PAYLOAD = {
  languages: [
    {
      id: 'c',
      name: 'C',
      extension: '.c',
      example:
        '#include <stdio.h>\n\nint main(void) {\n    int a = 10, b = 20;\n    int sum = a + b;\n    printf("Sum = %d\\n", sum);\n    return 0;\n}',
    },
    {
      id: 'cpp',
      name: 'C++',
      extension: '.cpp',
      example:
        '#include <iostream>\nusing namespace std;\n\nint main() {\n    int a = 10, b = 20;\n    int sum = a + b;\n    cout << "Sum = " << sum << endl;\n    return 0;\n}',
    },
    {
      id: 'java',
      name: 'Java',
      extension: '.java',
      example:
        'public class Main {\n    public static void main(String[] args) {\n        int a = 10, b = 20;\n        int sum = a + b;\n        System.out.println("Sum = " + sum);\n    }\n}',
    },
  ],
};

const DEFAULT_ALLOWED_ORIGINS = new Set([
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
]);

const RENDER_ORIGIN_REGEX = /^https:\/\/[a-zA-Z0-9-]+\.onrender\.com$/;

function getAllowedOrigins(): Set<string> {
  const raw = process.env.CORS_ORIGINS || '';
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim().replace(/\/+$/, ''))
      .filter(Boolean)
  );
}

function isOriginAllowed(origin: string, extraOrigins: Set<string>): boolean {
  const normalized = origin.replace(/\/+$/, '');
  return (
    extraOrigins.has('*') ||
    extraOrigins.has(normalized) ||
    DEFAULT_ALLOWED_ORIGINS.has(normalized) ||
    RENDER_ORIGIN_REGEX.test(normalized)
  );
}

function sanitizeServerError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.replace(/\/tmp\/polycompile-[A-Za-z0-9_-]+[\\/]?/g, '');
}

async function startServer() {
  const app = express();
  const compilerService = new CompilerService();
  const allowedOrigins = getAllowedOrigins();

  app.disable('x-powered-by');

  app.use('/api', (req, res, next) => {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
    if (origin && isOriginAllowed(origin, allowedOrigins)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(express.json({ limit: '1mb' }));

  app.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (err instanceof SyntaxError && 'body' in err) {
      if (req.path.startsWith('/api')) {
        res.status(400).json({ detail: 'Invalid JSON payload' });
        return;
      }
    }
    next(err);
  });

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.get('/api/environment', (_req, res) => {
    try {
      res.json(checkEnvironment());
    } catch (err: unknown) {
      res.status(500).json({ detail: sanitizeServerError(err) });
    }
  });

  app.get('/api/languages', (_req, res) => {
    res.json(LANGUAGES_PAYLOAD);
  });

  app.post('/api/analyze', (req, res) => {
    const body = req.body as { language?: unknown; code?: unknown } | undefined;
    const language = typeof body?.language === 'string' ? body.language : '';
    const code = typeof body?.code === 'string' ? body.code : null;

    if (!SUPPORTED_LANGUAGES.has(language)) {
      res.status(422).json({ detail: 'Language must be c, cpp, or java' });
      return;
    }
    if (code === null) {
      res.status(422).json({ detail: 'Code must be a string' });
      return;
    }
    if (code.length > 50000) {
      res.status(422).json({ detail: 'Code too large (max 50000 chars)' });
      return;
    }

    try {
      const result = compilerService.analyze(language as 'c' | 'cpp' | 'java', code);
      res.json(result);
    } catch (err: unknown) {
      res.status(500).json({ detail: sanitizeServerError(err) });
    }
  });

  app.post('/api/execute', async (req, res) => {
    const body = req.body as { language?: unknown; code?: unknown; stdin?: unknown } | undefined;
    const language = typeof body?.language === 'string' ? body.language : '';
    const code = typeof body?.code === 'string' ? body.code : null;
    const rawStdin = body?.stdin;

    if (!SUPPORTED_LANGUAGES.has(language)) {
      res.status(422).json({ detail: 'Language must be c, cpp, or java' });
      return;
    }
    if (code === null) {
      res.status(422).json({ detail: 'Code must be a string' });
      return;
    }
    if (code.length > 50000) {
      res.status(422).json({ detail: 'Code too large (max 50000 chars)' });
      return;
    }
    if (rawStdin !== undefined && rawStdin !== null && typeof rawStdin !== 'string') {
      res.status(422).json({ detail: 'Stdin must be a string' });
      return;
    }
    const stdin = typeof rawStdin === 'string' ? rawStdin : '';
    if (stdin.length > 200000) {
      res.status(422).json({ detail: 'Stdin too large (max 200000 chars)' });
      return;
    }

    try {
      const result = await compilerService.execute(language as 'c' | 'cpp' | 'java', code, stdin);
      res.json(result);
    } catch (err: unknown) {
      res.status(500).json({ detail: sanitizeServerError(err) });
    }
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ detail: 'API endpoint not found' });
  });

  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(__dirname, 'dist');

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.use((_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    app.get('/', (_req, res) => {
      res.json({ message: 'PolyCompile API', status: 'ok', version: '1.0.0' });
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`PolyCompile listening on http://${HOST}:${PORT}`);
    if (!resolveJavaHome()) {
      void ensureJdkAvailable();
    }
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
