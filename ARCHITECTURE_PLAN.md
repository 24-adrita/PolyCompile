# Architecture Plan — MultiLang Compiler Lab

## System Overview

```
┌─────────────────────────────────────────────────────────┐
│                     Browser (React)                     │
│  Code Editor  │  Output Panel  │  Language Selector     │
└──────────────────────┬──────────────────────────────────┘
                       │  HTTP / JSON  (REST)
┌──────────────────────▼──────────────────────────────────┐
│                  FastAPI Backend                         │
│  /api/analyze   /api/execute   /api/environment         │
│  /api/languages                                         │
│                                                         │
│  ┌────────────┐  ┌──────────────┐  ┌────────────────┐  │
│  │  Compilers │  │  Execution   │  │  Models/Schema │  │
│  │  c / cpp   │  │  Runner      │  │  (Pydantic)    │  │
│  │  java      │  │  (subprocess)│  │                │  │
│  └────────────┘  └──────────────┘  └────────────────┘  │
└──────────────────────┬──────────────────────────────────┘
                       │  subprocess calls
┌──────────────────────▼──────────────────────────────────┐
│          Local Toolchain (OS Process Layer)              │
│    gcc / g++    javac / java    (PATH-resolved)         │
└─────────────────────────────────────────────────────────┘
```

---

## Compiler Pipeline (per language, 6 phases)

Each language compiler module (`app/compilers/<lang>/`) implements the same 6-phase pipeline:

```
Phase 1 — Source Ingestion
  Accept raw source string; validate encoding; write to temp file.

Phase 2 — Pre-processing / Validation
  Language-specific static checks before invoking the system compiler
  (e.g., detect missing main(), verify class name matches file for Java).

Phase 3 — Compilation
  Invoke the system compiler via subprocess with captured stdout/stderr.
  Enforce a compile-time timeout (default 15 s).

Phase 4 — Error Parsing
  Parse raw compiler output into structured diagnostics:
  { file, line, column, severity, message }

Phase 5 — Binary / Bytecode Staging
  On success, move the output artifact (ELF binary or .class files)
  to a per-request temp directory with a unique UUID.

Phase 6 — Result Assembly
  Return a CompilationResult schema:
  { success, diagnostics[], artifact_path, compile_time_ms }
```

---

## API Endpoints

| Method | Path                | Request Body          | Response                    | Description                        |
|--------|---------------------|-----------------------|-----------------------------|------------------------------------|
| POST   | `/api/analyze`      | `AnalyzeRequest`      | `AnalyzeResponse`           | Compile only; return diagnostics   |
| POST   | `/api/execute`      | `ExecuteRequest`      | `ExecuteResponse`           | Compile then run; return output    |
| GET    | `/api/environment`  | —                     | `EnvironmentResponse`       | Report toolchain availability      |
| GET    | `/api/languages`    | —                     | `LanguagesResponse`         | List supported languages & versions|

### Schema Sketches

```python
# AnalyzeRequest
{ "language": "c" | "cpp" | "java", "source": "<source code>" }

# ExecuteRequest
{ "language": "c" | "cpp" | "java", "source": "<source code>",
  "stdin": "<optional input>", "timeout": 10 }

# ExecuteResponse
{ "success": bool, "stdout": str, "stderr": str,
  "exit_code": int, "runtime_ms": int,
  "diagnostics": [{ "line": int, "col": int, "severity": str, "message": str }] }
```

---

## Execution Workflow

```
flowchart:

POST /api/execute
  │
  ▼
Validate request (Pydantic)
  │
  ▼
Dispatch to compiler module (by language)
  │
  ├─► Phase 1-4: Compile source
  │       │
  │       ├─ FAIL → return ExecuteResponse(success=False, diagnostics=[...])
  │       │
  │       └─ OK  → artifact in /tmp/mclabs/<uuid>/
  │
  ▼
ExecutionRunner.run(artifact, stdin, timeout)
  │  subprocess with:
  │    stdout=PIPE, stderr=PIPE
  │    timeout=<request.timeout>
  │    cwd=/tmp/mclabs/<uuid>/
  │
  ├─ TimeoutExpired → kill process, return timeout error
  │
  └─ Completed → capture stdout, stderr, exit_code
  │
  ▼
Cleanup temp directory
  │
  ▼
Return ExecuteResponse
```

---

## Temp File Strategy

- Each request gets a UUID-named directory under the system temp folder:
  `{tempdir}/mclabs/{uuid}/`
- **C/C++**: source written as `main.c` / `main.cpp`, compiled to `program.exe` (Windows) or `program` (Linux/macOS).
- **Java**: source written as `{ClassName}.java`, compiled to `{ClassName}.class`.
- Directories are deleted after execution (success or failure).

---

## Timeout & Resource Policy

| Parameter          | Default | Notes                                    |
|--------------------|---------|------------------------------------------|
| Compile timeout    | 15 s    | Hard kill on `subprocess.TimeoutExpired` |
| Execution timeout  | 10 s    | Configurable per request (max 30 s)      |
| Max source size    | 64 KB   | Rejected at validation layer             |
| Max output size    | 1 MB    | Stdout/stderr truncated if exceeded      |

---

## Frontend Architecture

- **Framework**: React 18 + Vite
- **Code Editor**: Monaco Editor (VS Code engine)
- **State**: React hooks (`useState`, `useCallback`, `useEffect`)
- **HTTP client**: native `fetch`
- **Layout**: split-pane — editor left, output right
- **Components**:
  - `CodeEditor` — Monaco wrapper
  - `LanguageSelector` — dropdown
  - `OutputPanel` — stdout/stderr display with ANSI stripping
  - `DiagnosticsPanel` — inline error list linked to editor lines
  - `EnvironmentStatus` — calls `/api/environment` on load

---

## Security Considerations

> [!CAUTION]
> This architecture runs untrusted code **without a sandbox**. For production or multi-user use, wrap the execution layer with one of:
> - **Windows**: Job Objects with restricted token
> - **Linux**: Docker container per request, or `seccomp` + `namespaces`
> - **Cloud**: Google Cloud Run one-shot containers

For local/educational use, the timeout and output-size limits provide minimal guardrails.
