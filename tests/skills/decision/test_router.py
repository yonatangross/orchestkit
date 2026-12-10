"""Tests for router.py: category and slug to the output folder."""

from __future__ import annotations

from pathlib import Path

import pytest
from router import VALID_CATEGORIES, detect_repo_root, resolve


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    (tmp_path / ".git").mkdir()
    return tmp_path


@pytest.mark.parametrize("category", ["infra", "dev", "product", "ops"])
def test_every_category_lands_under_docs_playgrounds(repo: Path, category: str) -> None:
    got = resolve(category, "pick-a-db", repo_root=repo)
    assert got == repo / "docs" / "playgrounds" / category / "pick-a-db"


def test_categories_are_the_documented_four() -> None:
    assert VALID_CATEGORIES == ("infra", "dev", "product", "ops")


@pytest.mark.parametrize("category", ["client", "finance", "", "INFRA", "../x"])
def test_unknown_category_is_refused(repo: Path, category: str) -> None:
    with pytest.raises(ValueError, match="category"):
        resolve(category, "pick-a-db", repo_root=repo)


@pytest.mark.parametrize(
    "slug", ["a", "ab", "Has-Caps", "-lead", "trail-", "has space", "../escape", "x" * 41]
)
def test_bad_slug_is_refused(repo: Path, slug: str) -> None:
    with pytest.raises(ValueError, match="slug"):
        resolve("dev", slug, repo_root=repo)


def test_result_never_leaves_the_repo(repo: Path) -> None:
    got = resolve("ops", "valid-slug", repo_root=repo)
    assert repo in got.parents


def test_detect_repo_root_prefers_git(tmp_path: Path) -> None:
    (tmp_path / ".git").mkdir()
    sub = tmp_path / "a" / "b"
    sub.mkdir(parents=True)
    assert detect_repo_root(sub) == tmp_path.resolve()


def test_detect_repo_root_falls_back_to_pyproject(tmp_path: Path) -> None:
    (tmp_path / "pyproject.toml").write_text("[project]\nname='x'\n")
    sub = tmp_path / "src"
    sub.mkdir()
    assert detect_repo_root(sub) == tmp_path.resolve()


def test_detect_repo_root_without_marker_raises(tmp_path: Path) -> None:
    # tmp_path has no marker; parents of the pytest tmp dir may, so anchor in a fresh root.
    # Skip when an ancestor carries a marker (a developer machine): the contract still holds
    # for the isolated case below.
    cur = tmp_path.resolve()
    if any((a / ".git").exists() or (a / "pyproject.toml").is_file() for a in [cur, *cur.parents]):
        pytest.skip("an ancestor of the temp dir carries a repo marker")
    with pytest.raises(RuntimeError):
        detect_repo_root(tmp_path)
