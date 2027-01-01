#!/usr/bin/env python3
"""Stage TMTO static site into _site/ for GitHub Pages and run verification checks."""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys
import tempfile
import urllib.parse
from html.parser import HTMLParser
from pathlib import Path

PROTECTED_DIRS = (
    ".git", ".github", "scripts", "tests", "src", "entrypoints",
    "site", "docs", "node_modules", ".output", ".wxt", "public",
)
REQUIRED_STAGED = (".nojekyll", "index.html", "docs/index.html", "404.html", "search-index.json", "llms.txt")
REQUIRED_IMAGES = (
    "live-tabs-dark.png", "live-tabs-light.png",
    "bookmarks-menu-dark.png", "bookmarks-menu-light.png",
    "reorganize-preview-dark.png", "reorganize-preview-light.png",
    "settings-dark.png", "settings-light.png",
)
REPO_DOCS = ("README.md", "CONTRIBUTING.md", "AGENTS.md", "CHANGELOG.md", "docs/ARCHITECTURE.md", "docs/WORKFLOWS.md")
SITE_TEXT_EXTS = {".html", ".htm", ".json", ".txt", ".js", ".css", ".svg", ".xml", ".webmanifest"}
IGNORED_SCHEMES = {"https", "mailto"}
ALLOWED_EMAIL_DOMAINS = {"example.com", "example.org", "example.net"}
BANNED_TERMS_RE = re.compile(r"\bWave\s+\d+[A-Za-z]?\b|Variant A1|Option A trunk|Pillar 1|Send to Mobile", re.IGNORECASE)
DELETED_DOCS_RE = re.compile(r"\b(?:SPECIFICATIONS|USER_GUIDE|USE_CASES)\.md\b")
PII_PATTERNS = (
    ("local home path", re.compile(r"/home/|/Users/|[A-Za-z]:\\Users\\")),
    ("RFC1918 IP", re.compile(r"(?<![0-9.])(?:192\.168\.|10\.\d{1,3}\.|172\.(?:1[6-9]|2\d|3[01])\.)")),
    ("private key header", re.compile(r"BEGIN [A-Z0-9 ]*PRIVATE KEY")),
    ("Google API key", re.compile(r"AIza[0-9A-Za-z_-]{20,}")),
    ("API token", re.compile(r"\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]+)\b")),
)
EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
MD_LINK_RE = re.compile(r"\[[^\]]+\]\(([^)\s]+)(?:\s+\"[^\"]*\")?\)")
CANONICAL_PREFIX = "https://projects.oaworkbench.org/too-many-tabs-open/"
GITHUB_BLOB_PREFIX = "https://github.com/FrankXLT/too-many-tabs-open/blob/main/"


class StageError(Exception):
    """Raised on unsafe staging paths, missing sources, or validation failures."""


class _HtmlCollector(HTMLParser):
    """Collect href/src attributes (with tag/rel metadata) and element IDs from HTML."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.links: list[tuple[str, str, str, str]] = []
        self.ids: set[str] = set()

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr_map = {k.lower(): v for k, v in attrs if v is not None}
        rel_val = attr_map.get("rel", "").lower()
        for attr in ("href", "src"):
            if attr in attr_map:
                self.links.append((tag.lower(), rel_val, attr, attr_map[attr]))
        el_id = attr_map.get("id", "").strip()
        if el_id:
            self.ids.add(el_id)


def _check_symlink_components(raw: Path, root_resolved: Path, out_arg: str) -> None:
    """Reject symlink components for relative paths and unsafe absolute path segments."""
    if not raw.is_absolute():
        curr = root_resolved
        for part in raw.parts:
            curr = curr / part
            if curr.is_symlink():
                raise StageError(f"Refusing symlink component in --out target: {out_arg!r}")
        return
    tmp_resolved = Path(tempfile.gettempdir()).resolve()
    curr = Path(raw.anchor)
    for part in raw.parts[1:]:
        curr = curr / part
        if curr.is_symlink() and curr.resolve() != tmp_resolved:
            raise StageError(f"Refusing symlink component in --out target: {out_arg!r}")


def _resolve_safe_out(out_arg: str, root_resolved: Path) -> Path:
    """Resolve --out and reject '..' traversal, symlinks, roots, and protected dirs."""
    if not out_arg or not out_arg.strip():
        raise StageError("--out must be a non-empty path.")
    raw = Path(out_arg)
    if ".." in raw.parts:
        raise StageError(f"Unsafe --out path containing '..': {out_arg!r}")
    candidate = raw if raw.is_absolute() else root_resolved / raw
    _check_symlink_components(raw, root_resolved, out_arg)
    out_resolved = candidate.resolve()
    if out_resolved == out_resolved.parent:
        raise StageError(f"Refusing filesystem root --out target: {out_arg!r}")
    for anchor in (root_resolved, Path.cwd().resolve(), Path.home().resolve(), Path(tempfile.gettempdir()).resolve()):
        if out_resolved == anchor or anchor.is_relative_to(out_resolved):
            raise StageError(f"Unsafe --out overlaps protected directory: {out_arg!r}")
    if not raw.is_absolute() and not out_resolved.is_relative_to(root_resolved):
        raise StageError(f"Relative --out escapes repository root: {out_arg!r}")
    for name in PROTECTED_DIRS:
        protected = (root_resolved / name).resolve()
        if out_resolved == protected or out_resolved.is_relative_to(protected) or protected.is_relative_to(out_resolved):
            raise StageError(f"Unsafe --out overlaps protected directory {name!r}: {out_arg!r}")
    if out_resolved.exists() and not out_resolved.is_dir():
        raise StageError(f"--out exists and is not a directory: {out_arg!r}")
    return out_resolved


def _validate_source_tree(src: Path, name: str, root_resolved: Path) -> Path:
    """Verify source directory resolves inside root_resolved and contains zero symlinks."""
    if src.is_symlink() or not src.is_dir():
        raise StageError(f"Required source directory missing or symlinked: {name!r} under {root_resolved}")
    resolved = src.resolve()
    if not resolved.is_relative_to(root_resolved) or resolved == root_resolved:
        raise StageError(f"Source directory {name!r} escapes repository root: {src}")
    for dirpath, dirnames, filenames in os.walk(resolved, followlinks=False):
        cur = Path(dirpath)
        for entry_name in (*dirnames, *filenames):
            entry = cur / entry_name
            if entry.is_symlink():
                raise StageError(f"Symlink rejected in source tree {name!r}: {entry}")
    return resolved


def _reject_symlinks(directory: str, names: list[str]) -> set[str]:
    """Fail fast if a symlink appears inside a source tree during copytree."""
    for name in names:
        entry = Path(directory) / name
        if entry.is_symlink():
            raise StageError(f"Symlink rejected in source tree during copy: {entry}")
    return set()


def stage_site(root_resolved: Path, out_dir: Path) -> None:
    """Stage site/*, PNG screenshots from docs/images/, and .nojekyll into out_dir."""
    site_src = _validate_source_tree(root_resolved / "site", "site", root_resolved)
    images_src = _validate_source_tree(root_resolved / "docs" / "images", "docs/images", root_resolved)
    if out_dir.exists():
        shutil.rmtree(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    shutil.copytree(site_src, out_dir, dirs_exist_ok=True, symlinks=False, ignore=_reject_symlinks)
    out_images = out_dir / "images"
    out_images.mkdir(parents=True, exist_ok=True)
    for item in sorted(images_src.iterdir()):
        if item.is_symlink():
            raise StageError(f"Symlink rejected in docs/images: {item}")
        if item.is_file() and item.suffix.lower() == ".png":
            shutil.copy2(item, out_images / item.name)
    (out_dir / ".nojekyll").write_text("", encoding="utf-8")


def _parse_html_files(out_dir: Path) -> dict[Path, _HtmlCollector]:
    """Parse every staged HTML file once and return collected links and element IDs."""
    parsed: dict[Path, _HtmlCollector] = {}
    for html_path in sorted(p for p in out_dir.rglob("*") if p.is_file() and p.suffix.lower() in (".html", ".htm")):
        collector = _HtmlCollector()
        collector.feed(html_path.read_text(encoding="utf-8"))
        collector.close()
        parsed[html_path.resolve()] = collector
    return parsed


def _resolve_html_target(base_dir: Path, raw_rel: str, out_dir: Path) -> tuple[Path | None, str | None]:
    """Resolve a relative staged path (optional dir->index.html) and return (target, error)."""
    if raw_rel.startswith("/"):
        return None, f"non-relative path {raw_rel!r}"
    target = (base_dir / raw_rel).resolve()
    if not target.is_relative_to(out_dir):
        return None, f"escaping path {raw_rel!r}"
    if target.is_dir():
        target = (target / "index.html").resolve()
    if not target.is_file():
        return None, f"broken path {raw_rel!r}"
    return target, None


def _check_html_links(html_files: dict[Path, _HtmlCollector], out_dir: Path) -> list[str]:
    """Verify all local relative href/src links and #fragment IDs across staged HTML."""
    errors: list[str] = []
    for html_path, collector in html_files.items():
        rel_html = html_path.relative_to(out_dir).as_posix()
        for tag, rel_val, attr, raw_val in collector.links:
            val = raw_val.strip()
            if not val:
                continue
            if val.startswith("#"):
                frag = urllib.parse.unquote(val[1:])
                if frag and frag not in collector.ids:
                    errors.append(f"{rel_html}: missing same-page fragment {attr}={raw_val!r}")
                continue
            if tag == "link" and attr == "href" and "icon" in rel_val.split() and val == "data:,":
                continue
            try:
                parsed = urllib.parse.urlsplit(val)
            except ValueError:
                errors.append(f"{rel_html}: malformed {attr}={raw_val!r}")
                continue
            if parsed.scheme:
                if parsed.scheme.lower() not in IGNORED_SCHEMES:
                    errors.append(f"{rel_html}: unsupported scheme {attr}={raw_val!r}")
                continue
            if parsed.netloc:
                errors.append(f"{rel_html}: protocol-relative URL rejected {attr}={raw_val!r}")
                continue
            rel_part = urllib.parse.unquote(parsed.path)
            target, err = _resolve_html_target(html_path.parent, rel_part, out_dir)
            if err:
                errors.append(f"{rel_html}: {err} ({attr}={raw_val!r})")
                continue
            frag = urllib.parse.unquote(parsed.fragment)
            if frag and target in html_files and frag not in html_files[target].ids:
                errors.append(f"{rel_html}: missing target fragment #{frag} in {attr}={raw_val!r}")
    return errors


def _check_search_index(out_dir: Path, html_files: dict[Path, _HtmlCollector]) -> list[str]:
    """Validate search-index.json schema, item count, canonical URLs, and staged targets."""
    idx_path = out_dir / "search-index.json"
    if not idx_path.is_file():
        return []
    try:
        data = json.loads(idx_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        return [f"search-index.json: invalid JSON ({exc})"]
    errors: list[str] = []
    expected_top = {
        "version": "1",
        "project": "too-many-tabs-open",
        "projectTitle": "Too Many Tabs Open",
        "release": "0.8.0",
    }
    if not isinstance(data, dict):
        return ["search-index.json: root must be a JSON object"]
    for key, val in expected_top.items():
        if data.get(key) != val:
            errors.append(f"search-index.json: expected {key}={val!r}, got {data.get(key)!r}")
    items = data.get("items")
    if not isinstance(items, list) or not (20 <= len(items) <= 30):
        count = len(items) if isinstance(items, list) else type(items).__name__
        errors.append(f"search-index.json: expected 20..30 items, got {count}")
        return errors
    seen_ids: set[str] = set()
    for i, item in enumerate(items):
        if not isinstance(item, dict):
            errors.append(f"search-index.json: item[{i}] must be an object")
            continue
        item_id = item.get("id")
        if not isinstance(item_id, str) or not item_id.strip():
            errors.append(f"search-index.json: item[{i}] missing non-empty id")
        elif item_id in seen_ids:
            errors.append(f"search-index.json: duplicate id {item_id!r}")
        else:
            seen_ids.add(item_id)
        for field in ("title", "summary", "section", "project", "path", "url"):
            if not isinstance(item.get(field), str) or not item[field].strip():
                errors.append(f"search-index.json: item[{i}] missing non-empty {field}")
        if item.get("scope") != "projects" or item.get("pillar") != "Projects":
            errors.append(f"search-index.json: item[{i}] must have scope='projects' and pillar='Projects'")
        url = item.get("url", "")
        if isinstance(url, str) and not url.startswith(CANONICAL_PREFIX):
            errors.append(f"search-index.json: item[{i}] url must start with {CANONICAL_PREFIX!r}")
        kw = item.get("keywords")
        if not isinstance(kw, list) or not kw or not all(isinstance(k, str) and k.strip() for k in kw):
            errors.append(f"search-index.json: item[{i}] keywords must be a non-empty string array")
        rel_raw = item.get("path", "")
        if isinstance(rel_raw, str) and rel_raw.strip():
            parsed = urllib.parse.urlsplit(rel_raw.strip())
            if parsed.scheme or parsed.netloc:
                errors.append(f"search-index.json: item[{i}] path must be relative, got {rel_raw!r}")
                continue
            rel_norm = rel_raw.strip()[2:] if rel_raw.strip().startswith("./") else rel_raw.strip()
            if isinstance(url, str) and url.startswith(CANONICAL_PREFIX) and url != CANONICAL_PREFIX + rel_norm:
                errors.append(f"search-index.json: item[{i}] url {url!r} does not match path {rel_raw!r}")
            rel_path = urllib.parse.unquote(parsed.path) or "index.html"
            target, err = _resolve_html_target(out_dir, rel_path, out_dir)
            if err:
                errors.append(f"search-index.json: item[{i}] {err}")
            elif parsed.fragment:
                frag = urllib.parse.unquote(parsed.fragment)
                if target not in html_files or frag not in html_files[target].ids:
                    errors.append(f"search-index.json: item[{i}] missing fragment #{frag} in {rel_raw!r}")
    return errors


def _check_llms_txt(out_dir: Path, root_resolved: Path, html_files: dict[Path, _HtmlCollector]) -> list[str]:
    """Validate every Markdown link in llms.txt points to https:// or staged files."""
    llms_path = out_dir / "llms.txt"
    if not llms_path.is_file():
        return []
    errors: list[str] = []
    text = llms_path.read_text(encoding="utf-8")
    for raw_target in MD_LINK_RE.findall(text):
        target_str = raw_target.strip().strip("<>")
        if target_str.startswith("https://"):
            if target_str.startswith(GITHUB_BLOB_PREFIX):
                repo_rel = urllib.parse.unquote(urllib.parse.urlsplit(target_str[len(GITHUB_BLOB_PREFIX):]).path)
                repo_target = (root_resolved / repo_rel).resolve()
                if not repo_target.is_relative_to(root_resolved) or not repo_target.exists():
                    errors.append(f"llms.txt: GitHub blob link missing in repo: {target_str!r}")
            continue
        parsed = urllib.parse.urlsplit(target_str)
        if parsed.scheme or parsed.netloc:
            errors.append(f"llms.txt: non-https external link {target_str!r}")
            continue
        rel_path = urllib.parse.unquote(parsed.path)
        if not rel_path:
            errors.append(f"llms.txt: empty relative link {target_str!r}")
            continue
        target, err = _resolve_html_target(out_dir, rel_path, out_dir)
        if err:
            errors.append(f"llms.txt: {err}")
        elif parsed.fragment and target in html_files:
            frag = urllib.parse.unquote(parsed.fragment)
            if frag not in html_files[target].ids:
                errors.append(f"llms.txt: missing fragment #{frag} in {target_str!r}")
    return errors


def _scan_text_hygiene(label: str, text: str, check_banned: bool = True) -> list[str]:
    """Check text for PII/secret leaks, deleted doc names, and optionally banned wave labels."""
    errors: list[str] = []
    for name, pattern in PII_PATTERNS:
        if pattern.search(text):
            errors.append(f"{label}: contains forbidden {name}")
    for email in EMAIL_RE.findall(text):
        local, _, domain = email.lower().partition("@")
        if domain not in ALLOWED_EMAIL_DOMAINS and not (
            local.endswith("noreply") and domain == "users.noreply.github.com"
        ):
            errors.append(f"{label}: contains personal/non-example email {email!r}")
    if DELETED_DOCS_RE.search(text):
        errors.append(f"{label}: references deleted doc name")
    if check_banned and (m := BANNED_TERMS_RE.search(text)):
        errors.append(f"{label}: contains banned term {m.group(0)!r}")
    return errors


def _strip_fenced_code(text: str) -> str:
    """Remove fenced code blocks from Markdown so link extraction ignores examples."""
    out_lines: list[str] = []
    in_fence = False
    for line in text.splitlines():
        stripped = line.lstrip()
        if stripped.startswith("```") or stripped.startswith("~~~"):
            in_fence = not in_fence
            continue
        if not in_fence:
            out_lines.append(line)
    return "\n".join(out_lines)


def _check_repo_markdown(root_resolved: Path) -> list[str]:
    """Verify the 6 lean Markdown docs exist, have valid relative links, and pass hygiene."""
    errors: list[str] = []
    for rel in REPO_DOCS:
        md_path = root_resolved / rel
        if not md_path.is_file():
            errors.append(f"Missing required repo doc: {rel}")
            continue
        text = md_path.read_text(encoding="utf-8")
        errors.extend(_scan_text_hygiene(rel, text, check_banned=True))
        for raw_target in MD_LINK_RE.findall(_strip_fenced_code(text)):
            target_str = raw_target.strip().strip("<>")
            parsed = urllib.parse.urlsplit(target_str)
            if parsed.scheme or parsed.netloc or target_str.startswith("#"):
                continue
            rel_path = urllib.parse.unquote(parsed.path)
            if not rel_path:
                continue
            resolved = (md_path.parent / rel_path).resolve()
            if not resolved.is_relative_to(root_resolved) or not resolved.exists():
                errors.append(f"{rel}: broken relative link {target_str!r}")
    return errors


def check_staged_site(out_dir: Path, root_resolved: Path) -> list[str]:
    """Run all staging, link, search-index, llms.txt, repo doc, and hygiene checks."""
    errors = [f"Missing staged {name}" for name in REQUIRED_STAGED if not (out_dir / name).is_file()]
    errors.extend(f"Missing staged images/{name}" for name in REQUIRED_IMAGES if not (out_dir / "images" / name).is_file())
    html_files = _parse_html_files(out_dir)
    errors.extend(_check_html_links(html_files, out_dir))
    errors.extend(_check_search_index(out_dir, html_files))
    errors.extend(_check_llms_txt(out_dir, root_resolved, html_files))
    errors.extend(_check_repo_markdown(root_resolved))
    for path in sorted(p for p in out_dir.rglob("*") if p.is_file() and p.suffix.lower() in SITE_TEXT_EXTS):
        rel = path.relative_to(out_dir).as_posix()
        errors.extend(_scan_text_hygiene(f"site/{rel}", path.read_text(encoding="utf-8"), check_banned=True))
    return errors


def build_parser() -> argparse.ArgumentParser:
    """Build CLI argument parser."""
    parser = argparse.ArgumentParser(description="Stage GitHub Pages preview site into _site/.")
    parser.add_argument("--root", default=".", help="Repository root directory")
    parser.add_argument("--out", default="_site", help="Output staging directory (default: _site)")
    parser.add_argument("--check", action="store_true", help="Verify staged HTML/assets, links, and hygiene")
    return parser


def main(argv: list[str] | None = None) -> int:
    """CLI entry point returning 0 on success, 1 on check failure, 2 on error."""
    args = build_parser().parse_args(argv)
    try:
        if not (root_path := Path(args.root)).is_dir():
            raise StageError(f"Root path is not a directory: {args.root!r}")
        root_resolved = root_path.resolve()
        out_dir = _resolve_safe_out(args.out, root_resolved)
        stage_site(root_resolved, out_dir)
        if args.check and (errors := check_staged_site(out_dir, root_resolved)):
            for err in errors:
                print(f"CHECK FAIL: {err}", file=sys.stderr)
            return 1
    except (StageError, OSError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2
    print(f"Staged Pages site at {out_dir}" + (" (check passed)" if args.check else ""))
    return 0


if __name__ == "__main__":
    sys.exit(main())
