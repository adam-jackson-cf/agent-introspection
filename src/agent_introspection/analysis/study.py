"""Public facade for Diagnosis v2 Stages 0-2 (scope_study, extract, theme_packets)."""

from __future__ import annotations

from agent_introspection.analysis.extract import extract
from agent_introspection.analysis.extract_sources import ExtractDeps, scope_study
from agent_introspection.analysis.theme_runner import theme_packets

__all__ = [
    "ExtractDeps",
    "extract",
    "scope_study",
    "theme_packets",
]
