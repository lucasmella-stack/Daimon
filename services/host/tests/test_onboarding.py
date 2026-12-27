"""Tests for spore onboarding (dependency scan + plan)."""

from __future__ import annotations

from daimon_host.onboarding import (
    PlanItem,
    build_plan,
    scan_node_deps,
    scan_project,
    scan_python_deps,
)
from daimon_host.recommender import ModelRecommendation


def _rec(spore_model="Qwen2.5-Coder-1.5B", tier="A") -> ModelRecommendation:
    return ModelRecommendation(
        model_id="Qwen2.5-Coder-3B-Instruct",
        quant="Q4_K_M",
        runtime="llama.cpp (GGUF)",
        context_tokens=4096,
        spore_model=spore_model,
        spore_tier=tier,
        can_run_locally=True,
        rationale="test",
    )


def test_scan_python_deps_from_pyproject_and_requirements(tmp_path):
    (tmp_path / "pyproject.toml").write_text(
        '[project]\ndependencies = ["fastapi>=0.1", "uvicorn[standard]"]\n', encoding="utf-8"
    )
    (tmp_path / "requirements.txt").write_text("# comment\npolars==1.0\n-e .\n", encoding="utf-8")

    deps = scan_python_deps(tmp_path)
    assert {"fastapi", "uvicorn", "polars"} <= deps
    assert "-e" not in deps  # editable marker ignored


def test_scan_node_deps_from_package_json(tmp_path):
    (tmp_path / "package.json").write_text(
        '{"dependencies": {"react": "^18"}, "devDependencies": {"vite": "^6"}}',
        encoding="utf-8",
    )
    assert scan_node_deps(tmp_path) == {"react", "vite"}


def test_scan_project_combines_python_and_node(tmp_path):
    (tmp_path / "requirements.txt").write_text("polars\n", encoding="utf-8")
    (tmp_path / "package.json").write_text('{"dependencies": {"bun": "1"}}', encoding="utf-8")
    assert scan_project(tmp_path) == {"polars", "bun"}


def test_plan_uses_prebuilt_when_model_matches():
    plan = build_plan({"uv"}, _rec(spore_model="Qwen2.5-Coder-1.5B"))
    assert plan.items == [PlanItem("uv", "use_prebuilt", plan.items[0].reason)]
    assert "prebuilt" in plan.items[0].reason


def test_plan_recompiles_prebuilt_for_other_model():
    # uv has a 1.5B spore, but recommended model is 3B → must recompile.
    plan = build_plan({"uv"}, _rec(spore_model="Qwen2.5-Coder-3B", tier="A"))
    assert plan.by_action("compile_local") == ["uv"]


def test_plan_unknown_pkg_tier_a_compiles_local():
    plan = build_plan({"mylib"}, _rec(tier="A"))
    assert plan.by_action("compile_local") == ["mylib"]


def test_plan_unknown_pkg_tier_c_compiles_remote():
    plan = build_plan({"mylib"}, _rec(tier="C"))
    assert plan.by_action("compile_remote") == ["mylib"]
