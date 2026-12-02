import subprocess
import tempfile
import os
import time
import shutil
import re
from app.models.schemas import ExecuteResponse

MAX_OUTPUT = 100_000
TIMEOUT = 15


def run_program(language: str, code: str, stdin_data: str = "") -> ExecuteResponse:
    with tempfile.TemporaryDirectory() as tmpdir:
        try:
            if language == 'c':
                return _run_c(tmpdir, code, stdin_data)
            elif language == 'cpp':
                return _run_cpp(tmpdir, code, stdin_data)
            elif language == 'java':
                return _run_java(tmpdir, code, stdin_data)
            else:
                return ExecuteResponse(
                    language=language, success=False,
                    stdout="", stderr=f"Unsupported language: {language}", exit_code=-1,
                    execution_time_ms=0.0
                )
        except Exception as e:
            return ExecuteResponse(
                language=language, success=False,
                stdout="", stderr=str(e), exit_code=-1,
                execution_time_ms=0.0
            )


def _run_c(tmpdir: str, code: str, stdin_data: str) -> ExecuteResponse:
    if not shutil.which('gcc'):
        return ExecuteResponse(
            language='c', success=False, stdout='', stderr='gcc is not installed or not in PATH',
            exit_code=-1, execution_time_ms=0.0, compilation_error='gcc not found in PATH'
        )
    src = os.path.join(tmpdir, 'source.c')
    exe = os.path.join(tmpdir, 'source.exe' if os.name == 'nt' else 'source')
    with open(src, 'w', encoding='utf-8') as f:
        f.write(code)

    comp = subprocess.run(['gcc', '-o', exe, src], capture_output=True, text=True, timeout=15)
    if comp.returncode != 0:
        return ExecuteResponse(
            language='c', success=False, stdout='', stderr=comp.stderr,
            exit_code=comp.returncode, execution_time_ms=0.0,
            compilation_error=comp.stderr
        )
    return _run_exe(exe, stdin_data, 'c')


def _run_cpp(tmpdir: str, code: str, stdin_data: str) -> ExecuteResponse:
    if not shutil.which('g++'):
        return ExecuteResponse(
            language='cpp', success=False, stdout='', stderr='g++ is not installed or not in PATH',
            exit_code=-1, execution_time_ms=0.0, compilation_error='g++ not found in PATH'
        )
    src = os.path.join(tmpdir, 'source.cpp')
    exe = os.path.join(tmpdir, 'source.exe' if os.name == 'nt' else 'source')
    with open(src, 'w', encoding='utf-8') as f:
        f.write(code)

    comp = subprocess.run(['g++', '-o', exe, src], capture_output=True, text=True, timeout=15)
    if comp.returncode != 0:
        return ExecuteResponse(
            language='cpp', success=False, stdout='', stderr=comp.stderr,
            exit_code=comp.returncode, execution_time_ms=0.0,
            compilation_error=comp.stderr
        )
    return _run_exe(exe, stdin_data, 'cpp')


def _run_java(tmpdir: str, code: str, stdin_data: str) -> ExecuteResponse:
    if not shutil.which('javac') or not shutil.which('java'):
        return ExecuteResponse(
            language='java', success=False, stdout='', stderr='javac or java is not installed or not in PATH',
            exit_code=-1, execution_time_ms=0.0, compilation_error='javac/java not found in PATH'
        )
    match = re.search(r'public\s+class\s+(\w+)', code)
    class_name = match.group(1) if match else 'Main'
    src = os.path.join(tmpdir, f'{class_name}.java')
    with open(src, 'w', encoding='utf-8') as f:
        f.write(code)

    comp = subprocess.run(['javac', src], capture_output=True, text=True, timeout=15, cwd=tmpdir)
    if comp.returncode != 0:
        return ExecuteResponse(
            language='java', success=False, stdout='', stderr=comp.stderr,
            exit_code=comp.returncode, execution_time_ms=0.0,
            compilation_error=comp.stderr
        )

    start = time.time()
    try:
        run = subprocess.run(
            ['java', '-cp', tmpdir, class_name],
            input=stdin_data, capture_output=True, text=True, timeout=TIMEOUT
        )
        elapsed = (time.time() - start) * 1000
        return ExecuteResponse(
            language='java', success=run.returncode == 0,
            stdout=run.stdout[:MAX_OUTPUT], stderr=run.stderr[:MAX_OUTPUT],
            exit_code=run.returncode, execution_time_ms=elapsed
        )
    except subprocess.TimeoutExpired:
        return ExecuteResponse(
            language='java', success=False, stdout='', stderr='Execution timed out (15s)',
            exit_code=-1, execution_time_ms=TIMEOUT * 1000
        )


def _run_exe(exe: str, stdin_data: str, language: str) -> ExecuteResponse:
    start = time.time()
    try:
        run = subprocess.run([exe], input=stdin_data, capture_output=True, text=True, timeout=TIMEOUT)
        elapsed = (time.time() - start) * 1000
        return ExecuteResponse(
            language=language, success=run.returncode == 0,
            stdout=run.stdout[:MAX_OUTPUT], stderr=run.stderr[:MAX_OUTPUT],
            exit_code=run.returncode, execution_time_ms=elapsed
        )
    except subprocess.TimeoutExpired:
        return ExecuteResponse(
            language=language, success=False, stdout='', stderr='Execution timed out (15s)',
            exit_code=-1, execution_time_ms=TIMEOUT * 1000
        )
