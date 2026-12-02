import subprocess
import tempfile
import os
import re
import shutil
from app.models.schemas import PhaseResult
from app.core.environment import find_javap


class JavaTargetGenerator:
    def generate(self, code: str) -> PhaseResult:
        if not shutil.which('javac'):
            msg = 'javac not found in PATH'
            return PhaseResult(
                phase_number=6,
                phase_name="Target Code Generation",
                success=False,
                description="javac is not available in PATH",
                result={
                    'status': 'failed',
                    'bytecode': None,
                    'compiler_error': msg,
                    'compiler_errors': msg,
                    'failure_reason': 'javac compiler executable was not found in PATH',
                },
                explanation="javac compiles Java source into JVM bytecode, and javap -c disassembles it.",
                errors=[msg],
            )

        match = re.search(r'public\s+class\s+(\w+)', code)
        class_name = match.group(1) if match else 'Main'

        with tempfile.TemporaryDirectory() as tmpdir:
            src = os.path.join(tmpdir, f'{class_name}.java')
            with open(src, 'w', encoding='utf-8') as f:
                f.write(code)

            try:
                comp = subprocess.run(
                    ['javac', src],
                    capture_output=True, text=True, timeout=15, cwd=tmpdir
                )
            except subprocess.TimeoutExpired:
                return PhaseResult(
                    phase_number=6,
                    phase_name="Target Code Generation",
                    success=False,
                    description="javac compilation timed out",
                    result={
                        'status': 'failed',
                        'bytecode': None,
                        'compiler_error': 'Timeout',
                        'compiler_errors': 'Timeout',
                        'failure_reason': 'javac compilation timed out after 15s',
                    },
                    explanation="javac compiles Java source into JVM bytecode, and javap -c disassembles it.",
                    errors=['javac timed out after 15s'],
                )

            if comp.returncode != 0:
                err_out = comp.stderr.strip() or f'javac exited with code {comp.returncode}'
                first_line = err_out.splitlines()[0] if err_out else 'Java compilation failed'
                return PhaseResult(
                    phase_number=6,
                    phase_name="Target Code Generation",
                    success=False,
                    description="Java compilation failed",
                    result={
                        'status': 'failed',
                        'bytecode': None,
                        'compiler_error': err_out,
                        'compiler_errors': err_out,
                        'failure_reason': first_line,
                    },
                    explanation="javac compiles Java source into JVM bytecode, and javap -c disassembles it.",
                    errors=[err_out],
                )

            javap_path = find_javap()
            if not javap_path:
                return PhaseResult(
                    phase_number=6,
                    phase_name="Target Code Generation",
                    success=True,
                    description=f"Compiled {class_name}.class successfully (javap not found for disassembly)",
                    result={
                        'status': 'success',
                        'bytecode': f"Compiled {class_name}.class (javap not available)",
                        'tool': 'javac',
                        'compiler_error': None,
                        'failure_reason': None,
                    },
                    explanation="javac compiled the Java source into JVM bytecode.",
                    errors=[],
                )

            try:
                dis = subprocess.run(
                    [javap_path, '-c', class_name],
                    capture_output=True, text=True, timeout=15, cwd=tmpdir
                )
                bytecode = dis.stdout if dis.returncode == 0 else dis.stderr
                if dis.returncode != 0:
                    err_out = dis.stderr.strip() or f'javap exited with code {dis.returncode}'
                    first_line = err_out.splitlines()[0] if err_out else 'javap disassembly failed'
                    return PhaseResult(
                        phase_number=6,
                        phase_name="Target Code Generation",
                        success=False,
                        description="javap disassembly failed",
                        result={
                            'status': 'failed',
                            'bytecode': None,
                            'compiler_error': err_out,
                            'compiler_errors': err_out,
                            'failure_reason': first_line,
                        },
                        explanation="javap -c disassembles compiled JVM bytecode.",
                        errors=[err_out],
                    )
                return PhaseResult(
                    phase_number=6,
                    phase_name="Target Code Generation",
                    success=True,
                    description=f"javap -c disassembled {len(bytecode.splitlines())} lines of JVM bytecode",
                    result={
                        'status': 'success',
                        'bytecode': bytecode,
                        'tool': 'javac + javap -c',
                        'compiler_error': None,
                        'failure_reason': None,
                    },
                    explanation=(
                        "javac compiles Java to JVM bytecode (.class), and javap -c "
                        "disassembles the bytecode instructions."
                    ),
                    errors=[],
                )
            except Exception as e:
                return PhaseResult(
                    phase_number=6,
                    phase_name="Target Code Generation",
                    success=False,
                    description="javap disassembly failed",
                    result={
                        'status': 'failed',
                        'bytecode': None,
                        'compiler_error': str(e),
                        'compiler_errors': str(e),
                        'failure_reason': str(e),
                    },
                    explanation="javap -c disassembles compiled JVM bytecode.",
                    errors=[str(e)],
                )
