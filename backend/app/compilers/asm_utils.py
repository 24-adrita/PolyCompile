"""Shared helper for running GCC/G++ assembly generation and formatting readable output."""

import os
import re
import shutil
import subprocess
import tempfile

from app.models.schemas import PhaseResult

_REFPTR_RE = re.compile(r"QWORD PTR \.refptr\.(_Z[A-Za-z0-9_]+)(?:\[rip\])?")


def _demangle_text(text: str) -> str:
    """Demangle C++ symbols via c++filt when available."""
    if not shutil.which("c++filt"):
        return text
    try:
        dem = subprocess.run(
            ["c++filt"],
            input=text,
            capture_output=True,
            text=True,
            timeout=5,
        )
        if dem.returncode == 0 and dem.stdout:
            return dem.stdout
    except Exception:
        pass
    return text


def _shorten_cxx_names(line: str) -> str:
    """Simplify verbose demangled C++ std::ostream/iostream names for clean display."""
    line = line.replace(
        "std::basic_ostream<char, std::char_traits<char> >& std::operator<< "
        "<std::char_traits<char> >(std::basic_ostream<char, std::char_traits<char> >&, char const*)",
        "std::operator<<(ostream&, const char*)",
    )
    line = line.replace(
        "std::basic_ostream<char, std::char_traits<char> >::operator<<"
        "(std::basic_ostream<char, std::char_traits<char> >& (*)"
        "(std::basic_ostream<char, std::char_traits<char> >&))",
        "std::ostream::operator<<(endl)",
    )
    line = line.replace(
        "std::basic_ostream<char, std::char_traits<char> >::operator<<(int)",
        "std::ostream::operator<<(int)",
    )
    line = line.replace(
        "std::basic_ostream<char, std::char_traits<char> >& std::endl"
        "<char, std::char_traits<char> >(std::basic_ostream<char, std::char_traits<char> >&)",
        "std::endl",
    )
    return line


def format_readable_assembly(raw_asm: str) -> str:
    """Demangle C++ symbols and strip Windows/CRT metadata directives so user code stands out."""
    # Strip `.refptr.` prefix before c++filt so `.refptr._ZSt4cout[rip]` demangles cleanly
    text = _REFPTR_RE.sub(r"\1", raw_asm)
    text = _demangle_text(text)

    lines = text.splitlines()
    out = []
    skip_fn = False
    skip_section = False
    skip_labels = {"__tcf_0", "_GLOBAL__sub_I_main"}

    for line in lines:
        stripped = line.strip()

        if stripped.startswith((
            ".file", ".ident", ".def", ".scl", ".type", ".endef",
            ".intel_syntax", ".align", ".space", ".lcomm", ".linkonce",
            ".seh_", ".globl", ".text",
        )):
            continue

        if stripped in ("call\t__main", "call __main"):
            continue

        if stripped.startswith(".section"):
            if ".refptr." in stripped or ".ctors" in stripped or ".dtors" in stripped:
                skip_section = True
            continue

        if skip_section:
            if stripped.endswith(":") and not stripped.startswith(".refptr."):
                skip_section = False
            else:
                continue

        if stripped.endswith(":"):
            lbl = stripped[:-1]
            if lbl == "std::piecewise_construct":
                continue
            if (
                lbl in skip_labels
                or lbl.startswith("__static_initialization_and_destruction_0")
                or lbl.startswith("_GLOBAL__sub_I_")
                or lbl.startswith(".refptr.")
            ):
                skip_fn = True
                continue
            if not lbl.startswith(".L") or lbl.startswith(".LC"):
                skip_fn = False

        if skip_fn:
            continue

        out.append(_shorten_cxx_names(line))

    cleaned = "\n".join(out).strip()
    return cleaned if cleaned else raw_asm.strip()


def generate_gcc_assembly(compiler: str, ext: str, lang_label: str, code: str) -> PhaseResult:
    """Invoke gcc/g++ -S to produce genuine Intel x86-64 assembly focused on user code."""
    flags = [compiler, "-S", "-O0", "-masm=intel", "-fno-asynchronous-unwind-tables", "-fno-ident"]
    tool_label = f"{compiler} -S -O0 -masm=intel"

    if not shutil.which(compiler):
        msg = f"{compiler} not found in PATH"
        return PhaseResult(
            phase_number=6,
            phase_name="Target Code Generation",
            success=False,
            description=f"{compiler.upper()} is not available in PATH",
            result={
                "status": "failed",
                "assembly": None,
                "compiler_error": msg,
                "compiler_errors": msg,
                "failure_reason": f"{compiler.upper()} compiler executable was not found in PATH",
            },
            explanation=f"{compiler.upper()} -S generates x86-64 assembly from the {lang_label} source.",
            errors=[msg],
        )

    with tempfile.TemporaryDirectory() as tmpdir:
        src = os.path.join(tmpdir, f"source.{ext}")
        asm = os.path.join(tmpdir, "source.s")
        with open(src, "w", encoding="utf-8") as f:
            f.write(code)
        try:
            proc = subprocess.run(
                flags + ["-o", asm, src],
                capture_output=True,
                text=True,
                timeout=15,
            )
        except subprocess.TimeoutExpired:
            return PhaseResult(
                phase_number=6,
                phase_name="Target Code Generation",
                success=False,
                description=f"{compiler.upper()} assembly generation timed out",
                result={
                    "status": "failed",
                    "assembly": None,
                    "compiler_error": "Timeout",
                    "compiler_errors": "Timeout",
                    "failure_reason": f"{compiler.upper()} assembly generation timed out after 15s",
                },
                explanation=f"{compiler.upper()} -S generates x86-64 assembly from the {lang_label} source.",
                errors=[f"{compiler.upper()} timed out after 15s"],
            )

        if proc.returncode != 0:
            err_out = proc.stderr.strip() or f"{compiler} exited with code {proc.returncode}"
            first_line = err_out.splitlines()[0] if err_out else f"{compiler.upper()} compilation failed"
            return PhaseResult(
                phase_number=6,
                phase_name="Target Code Generation",
                success=False,
                description=f"{compiler.upper()} assembly generation failed",
                result={
                    "status": "failed",
                    "assembly": None,
                    "compiler_error": err_out,
                    "compiler_errors": err_out,
                    "failure_reason": first_line,
                },
                explanation=f"{compiler.upper()} -S generates x86-64 assembly from the {lang_label} source.",
                errors=[err_out],
            )

        with open(asm, "r", encoding="utf-8") as f:
            raw_assembly = f.read()

        clean_assembly = format_readable_assembly(raw_assembly)

        return PhaseResult(
            phase_number=6,
            phase_name="Target Code Generation",
            success=True,
            description=f"{compiler.upper()} generated {len(clean_assembly.splitlines())} lines of x86-64 assembly",
            result={
                "status": "success",
                "assembly": clean_assembly,
                "tool": tool_label,
                "compiler_error": None,
                "failure_reason": None,
            },
            explanation=f"{compiler.upper()} generates real Intel x86-64 assembly directly from your {lang_label} source code.",
            errors=[],
        )
