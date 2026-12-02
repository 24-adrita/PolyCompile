"""pipeline_dispatcher.py

Utility module that maps a language identifier ("c", "cpp", "java") to the concrete
phase classes for that language. It defers tool discovery to the environment module
so that external compilers are only looked up when the *target‑generation* phase is
executed.

The dispatcher is deliberately lightweight – it simply imports the required classes
on demand and returns them in a small namespace object. This keeps the existing UI
and API contracts unchanged because the `CPipeline`, `CppPipeline` and `JavaPipeline`
classes continue to instantiate the same concrete classes they used before.
"""

from importlib import import_module
from types import SimpleNamespace
from typing import Dict, Tuple


def get_phase_classes(language: str) -> SimpleNamespace:
    """Return a SimpleNamespace containing the six phase classes for *language*.

    Parameters
    ----------
    language: str
        One of "c", "cpp", or "java" (case‑insensitive).

    Returns
    -------
    SimpleNamespace
        Public attributes are the concrete class objects named exactly as the classes
        (e.g. ``CLexer``, ``CppParser``).  For convenience a lower‑case alias (``lexer``
        etc.) is also provided.
    """
    lang = language.lower()
    # Mapping from language identifier to (package, class prefix)
    mapping: Dict[str, Tuple[str, str]] = {
        "c":    ("backend.app.compilers.c", "C"),
        "cpp":  ("backend.app.compilers.cpp", "Cpp"),
        "java": ("backend.app.compilers.java", "Java"),
    }
    if lang not in mapping:
        raise ValueError(f"Unsupported language '{language}'. Supported: c, cpp, java")

    base_pkg, prefix = mapping[lang]
    # Import concrete classes
    lexer_cls = getattr(import_module(f"{base_pkg}.lexer"), f"{prefix}Lexer")
    parser_cls = getattr(import_module(f"{base_pkg}.parser"), f"{prefix}Parser")
    semantic_cls = getattr(import_module(f"{base_pkg}.semantic"), f"{prefix}SemanticAnalyzer")
    ir_cls = getattr(import_module(f"{base_pkg}.ir_generator"), f"{prefix}IRGenerator")
    optimizer_cls = getattr(import_module(f"{base_pkg}.optimizer"), f"{prefix}Optimizer")
    target_cls = getattr(import_module(f"{base_pkg}.target_gen"), f"{prefix}TargetGenerator")

    # Build namespace with both capitalized names and lower‑case aliases
    ns = SimpleNamespace(
        lexer=lexer_cls,
        parser=parser_cls,
        semantic=semantic_cls,
        ir_generator=ir_cls,
        optimizer=optimizer_cls,
        target_generator=target_cls,
    )
    setattr(ns, f"{prefix}Lexer", lexer_cls)
    setattr(ns, f"{prefix}Parser", parser_cls)
    setattr(ns, f"{prefix}SemanticAnalyzer", semantic_cls)
    setattr(ns, f"{prefix}IRGenerator", ir_cls)
    setattr(ns, f"{prefix}Optimizer", optimizer_cls)
    setattr(ns, f"{prefix}TargetGenerator", target_cls)

    return ns
    """Return a SimpleNamespace containing the six phase classes for *language*.

    Parameters
    ----------
    language: str
        One of "c", "cpp", or "java" (case‑insensitive).

    Returns
    -------
    SimpleNamespace
        Attributes: lexer, parser, semantic, ir_generator, optimizer, target_generator
    """
    lang = language.lower()
    # Mapping from language identifier to (package, class prefix)
    mapping: Dict[str, Tuple[str, str]] = {
        "c": ("backend.app.compilers.c", "C"),
        "cpp": ("backend.app.compilers.cpp", "Cpp"),
        "java": ("backend.app.compilers.java", "Java"),
    }
    if lang not in mapping:
        raise ValueError(f"Unsupported language '{language}'. Supported: c, cpp, java")

    base_pkg, prefix = mapping[lang]
    lexer = getattr(import_module(f"{base_pkg}.lexer"), f"{prefix}Lexer")
    parser = getattr(import_module(f"{base_pkg}.parser"), f"{prefix}Parser")
    semantic = getattr(import_module(f"{base_pkg}.semantic"), f"{prefix}SemanticAnalyzer")
    ir_generator = getattr(import_module(f"{base_pkg}.ir_generator"), f"{prefix}IRGenerator")
    optimizer = getattr(import_module(f"{base_pkg}.optimizer"), f"{prefix}Optimizer")
    target_generator = getattr(import_module(f"{base_pkg}.target_gen"), f"{prefix}TargetGenerator")

    return SimpleNamespace(
        lexer=lexer,
        parser=parser,
        semantic=semantic,
        ir_generator=ir_generator,
        optimizer=optimizer,
        target_generator=target_generator,
    )
