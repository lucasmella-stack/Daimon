"""Daimon host backend.

Runs on the always-on home machine that hosts Daimon. Provides the foundational
capabilities the rest of the stack builds on: hardware probing, hardware-aware
model recommendation, and the configurable escalation (honesty) policy.
"""

from .hardware import HardwareProfile, probe
from .policy import EscalationAction, EscalationMode, EscalationPolicy, decide
from .recommender import ModelRecommendation, recommend

__all__ = [
    "HardwareProfile",
    "probe",
    "ModelRecommendation",
    "recommend",
    "EscalationMode",
    "EscalationAction",
    "EscalationPolicy",
    "decide",
]
