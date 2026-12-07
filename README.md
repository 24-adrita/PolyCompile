# PolyCompile

<p align="center">
  <a href="https://polycompile-ti9j.onrender.com/">
    <strong>LIVE DEMO — Try PolyCompile Online</strong>
  </a>
</p>

A web-based multi-language compiler, 6-phase compiler analyzer, and code execution environment for **C**, **C++**, and **Java**. Write, compile, execute, and inspect all six compiler phases directly in your browser or via the CLI.

---

## Features

- **Multi-language support**: C, C++, and Java
- **In-browser code editor** powered by Monaco Editor with custom syntax highlighting
- **6-Phase Compiler Analysis**:
  1. Lexical Analysis (token stream)
  2. Syntax Analysis (AST & grammar validation)
  3. Semantic Analysis (symbol table & type/scope checks)
  4. Intermediate Code Generation (Three-Address Code / TAC)
  5. Code Optimization (constant folding, propagation, dead code elimination, before/after comparison)
  6. Target Code Generation (x86-64 / JVM bytecode via GCC/G++/javac/javap)
- **Real compilation & execution** with custom `stdin`, `stdout`/`stderr` capture, and execution timing
- **Environment checker & CLI** (`npm run cli -- --run file.c` / `--analyze file.c`)
- **Full-stack TypeScript REST API** (Express + Vite SPA)

---

## Requirements

| Dependency   | Minimum Version | Purpose                    |
|--------------|-----------------|----------------------------|
| Node.js      | 22+             | Backend & build toolchain  |
| GCC / G++    | 11+             | C and C++ compilation      |
| JDK          | 17+             | Java compilation & runtime |

> [!IMPORTANT]
> All compiler tools (`gcc`, `g++`, `java`, `javac`, `javap`) must be available on the system **PATH** (or via `JAVA_HOME` for JDK tools).

---

## Quick Start (Local Development)

```bash
# 1. Install dependencies
npm install

# 2. Start full-stack dev server (Express API + Vite frontend on port 3000)
npm run dev
```

### Production Build & Start

```bash
npm run build
NODE_ENV=production npm start
```

### Running Tests & Checks

```bash
npm test
npm run lint
```

---

## Render Deployment

PolyCompile supports both the split Render deployment (Static Site frontend + Docker Web Service backend) and single-container deployment:

- **Backend Web Service (`https://polycompile-api.onrender.com`)**:
  - Runtime: **Docker** (`./Dockerfile` at repository root, includes Node.js 22, `gcc`, `g++`, `binutils`, `default-jdk`)
  - Root Directory: `.` (repository root)
  - Optional env var: `CORS_ORIGINS=https://polycompile-ti9j.onrender.com` (`*.onrender.com` origins are also allowed automatically)
- **Frontend Static Site (`https://polycompile-ti9j.onrender.com`)**:
  - Root Directory: `.` (repository root)
  - Build Command: `npm install && npm run build`
  - Publish Directory: `dist`
  - Environment Variable: `VITE_API_URL=https://polycompile-api.onrender.com`

---

## Supported Language Subsets

### C
- Variables and primitive types (`int`, `float`, `char`, `double`)
- Arithmetic and logical operators
- `printf` / `scanf` (`stdio.h`) and math functions (`-lm`)
- Control flow: `if`, `else`, `for`, `while`, `do-while`, `switch`
- Functions (declaration, definition, recursion), arrays, and pointers

### C++
- All C features plus C++17 (`iostream`, `cout` / `cin`, `std::string`)
- Classes, structs, templates, and STL containers (`vector`, `map`, etc.)

### Java
- Top-level class with `public static void main(String[] args)`
- `System.out.println` / `System.out.print`, `Scanner`, arrays, `String`, and OOP methods/classes

---

## Project Structure

```
PolyCompile/
├── src/                  # React + Vite + Tailwind CSS + Monaco frontend
│   ├── components/       # UI components (LanguageToolbar)
│   ├── services/         # API client (supports VITE_API_URL & same-origin /api)
│   ├── types/            # Shared frontend TypeScript interfaces
│   └── App.tsx           # Main workspace & 6-phase inspector
├── server/               # TypeScript compiler & execution backend
│   ├── compilerPhases.ts # 6-phase analysis pipeline (C, C++, Java)
│   ├── compilerService.ts# Service facade for analyze & execute
│   ├── environment.ts    # Toolchain & JAVA_HOME discovery
│   ├── runner.ts         # Sandboxed temp-dir compilation & execution
│   ├── cli.ts            # CLI runner (--run / --analyze / --env)
│   └── types.ts          # Shared backend TypeScript interfaces
├── tests/                # Backend integration & 18-phase verification tests
├── public/               # Static icons & favicon
├── server.ts             # Express HTTP server & Vite dev/prod integration
├── Dockerfile            # Production container (Node 22 + GCC + G++ + OpenJDK)
├── package.json          # Scripts & dependencies
└── .env.example          # Environment variable template
```

---

## License

MIT
