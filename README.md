# PolyCompiler

<p align="center">
  <a href="https://polycompile-ti9j.onrender.com/">
    <strong>🚀 LIVE DEMO — Try PolyCompile Online</strong>
  </a>
</p>

A web-based multi-language compiler and code execution environment. Write, compile, and run C, C++, and Java code directly in your browser with real-time feedback.

---

## Features


---

## Features

- **Multi-language support**: C, C++, and Java
- **In-browser code editor** with syntax highlighting
- **Real-time compilation** with detailed error messages
- **Code execution** with stdout/stderr capture
- **Environment checker** to verify local toolchain
- **Lightweight REST API** (FastAPI backend)

---

## Requirements

| Dependency   | Minimum Version | Purpose                    |
|--------------|-----------------|----------------------------|
| Python       | 3.10+           | Backend runtime            |
| Node.js      | 18+             | Frontend build toolchain   |
| GCC / G++    | 11+             | C and C++ compilation      |
| JDK          | 11+             | Java compilation & runtime |

> [!IMPORTANT]
> All tools (gcc, g++, java, javac) must be available on the system **PATH**.

---

## Quick Start (Windows)

```bat
start.bat
```

The batch file will:
1. Verify Python and Node.js are on PATH
2. Install Python backend dependencies (`pip install -r requirements.txt`)
3. Install Node.js frontend dependencies (`npm install`)
4. Launch the **backend** at `http://127.0.0.1:8000` in a new terminal window
5. Launch the **frontend** dev server at `http://127.0.0.1:5173` in a new terminal window
6. Open your default browser to `http://127.0.0.1:5173`

Alternatively, use the PowerShell scripts in `scripts\`:

```powershell
# Check your environment first
.\scripts\check-environment.ps1

# Start both servers
.\scripts\start-demo.ps1
```

---

## Supported Language Subsets

### C
- Variables and primitive types (`int`, `float`, `char`, `double`)
- Arithmetic and logical operators
- `printf` / `scanf` (stdio.h)
- Control flow: `if`, `else`, `for`, `while`, `do-while`, `switch`
- Functions (declaration, definition, recursion)
- Arrays and pointers (single-level)

### C++
- All C features listed above
- `cout` / `cin` (iostream)
- `std::string`
- Simple classes and structs
- Basic STL containers (`vector`, `map`)

### Java
- Single public class with `public static void main(String[] args)`
- `System.out.println` / `System.out.print`
- Primitive types, arrays, and `String`
- Control flow: `if`, `for`, `while`, `switch`
- Methods and basic OOP (single-file scope)

---

## Limitations

> [!WARNING]
> - **No sandboxing**: Compiled code runs with the same OS privileges as the backend process. Do **not** expose this service publicly without adding a sandbox layer.
> - **No multi-file compilation**: Each submission is a single source file.
> - **No standard-input streaming**: stdin is captured as a single pre-submitted string, not an interactive TTY.
> - **Execution timeout**: Programs are hard-killed after a configurable timeout (default 10 s).

---

## Project Structure

```
MultiLang-Compiler-Lab/
├── frontend/          # React + Vite frontend
├── backend/           # FastAPI backend
│   ├── app/
│   │   ├── api/       # Route handlers
│   │   ├── core/      # Config, settings
│   │   ├── models/    # Pydantic schemas
│   │   ├── services/  # Business logic
│   │   ├── compilers/ # Per-language compiler wrappers
│   │   └── execution/ # Process runner & sandbox
│   └── tests/
├── scripts/           # Helper scripts
├── start.bat          # One-click Windows launcher
├── ARCHITECTURE_PLAN.md
├── PROJECT_STATUS.md
└── IMPLEMENTATION_LOG.md
```

---

## License

MIT
