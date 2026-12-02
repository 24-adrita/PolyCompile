import subprocess
import shutil
import os


def check_tool(name: str, args: list = None) -> dict:
    if args is None:
        args = ["--version"]
    path = shutil.which(name)
    if not path:
        return {"available": False, "version": None, "path": None}
    try:
        result = subprocess.run([name] + args, capture_output=True, text=True, timeout=5)
        version_line = (result.stdout + result.stderr).strip().split('\n')[0]
        return {"available": True, "version": version_line, "path": path}
    except Exception as e:
        return {"available": False, "version": None, "path": None, "error": str(e)}


def find_javap():
    """Try to find javap even if not in PATH"""
    try:
        result = subprocess.run(
            ["java", "-XshowSettings:all", "-version"],
            capture_output=True, text=True, timeout=5
        )
        for line in (result.stdout + result.stderr).split('\n'):
            if 'java.home' in line:
                jhome = line.split('=')[1].strip()
                javap_path = os.path.join(jhome, 'bin', 'javap.exe')
                if os.path.exists(javap_path):
                    return javap_path
                javap_path = os.path.join(jhome, 'bin', 'javap')
                if os.path.exists(javap_path):
                    return javap_path
    except Exception:
        pass
    return shutil.which("javap")

# New helper to locate g++ executable
def find_gpp():
    """Return the path to the g++ compiler if available, else None."""
    return shutil.which("g++")
    """Try to find javap even if not in PATH"""
    try:
        result = subprocess.run(
            ["java", "-XshowSettings:all", "-version"],
            capture_output=True, text=True, timeout=5
        )
        for line in (result.stdout + result.stderr).split('\n'):
            if 'java.home' in line:
                jhome = line.split('=')[1].strip()
                javap_path = os.path.join(jhome, 'bin', 'javap.exe')
                if os.path.exists(javap_path):
                    return javap_path
                javap_path = os.path.join(jhome, 'bin', 'javap')
                if os.path.exists(javap_path):
                    return javap_path
    except Exception:
        pass
    return shutil.which("javap")
    """Try to find javap even if not in PATH"""
    try:
        result = subprocess.run(
            ["java", "-XshowSettings:all", "-version"],
            capture_output=True, text=True, timeout=5
        )
        for line in (result.stdout + result.stderr).split('\n'):
            if 'java.home' in line:
                jhome = line.split('=')[1].strip()
                javap_path = os.path.join(jhome, 'bin', 'javap.exe')
                if os.path.exists(javap_path):
                    return javap_path
                javap_path = os.path.join(jhome, 'bin', 'javap')
                if os.path.exists(javap_path):
                    return javap_path
    except Exception:
        pass
    return shutil.which("javap")


def check_environment():
    javap_path = find_javap()
    javap_info = {"available": False, "version": None, "path": None}
    if javap_path:
        try:
            result = subprocess.run([javap_path, "--version"], capture_output=True, text=True, timeout=5)
            version_line = (result.stdout + result.stderr).strip().split('\n')[0]
            javap_info = {"available": True, "version": version_line, "path": javap_path}
        except Exception:
            javap_info = {"available": True, "version": "found", "path": javap_path}

    return {
        "gcc": check_tool("gcc"),
        "gpp": check_tool("g++"),
        "java": check_tool("java", ["-version"]),
        "javac": check_tool("javac", ["-version"]),
        "javap": javap_info,
        "python": check_tool("python", ["--version"]),
    }
