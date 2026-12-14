#!/usr/bin/env python3
"""Quiz Ledger build tool: validate the catalog and every bank, then compile figures.

    python3 tools/build.py            validate, compile new or changed figures
    python3 tools/build.py --check    validate only (no TeX needed)
    python3 tools/build.py --force    recompile every figure

Figures are written next to each bank as <bank>.figures.json, a generated file
that maps a figure key to its SVG. The browser never runs TeX.
Needs pdflatex (with TikZ / pgfplots) and pdftocairo (poppler) for figures.
"""
import argparse
import hashlib
import json
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BANKS = ROOT / "banks"
CATALOG_SCHEMA = "quiz-ledger/catalog@1"
SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]*$")
DEFAULT_PREAMBLE = (
    "\\documentclass[tikz,border=4pt]{standalone}\n"
    "\\usepackage{amsmath,amssymb}\n"
    "\\usepackage{pgfplots}\n\\pgfplotsset{compat=1.16}\n"
    "\\usetikzlibrary{arrows.meta}\n"
)


class Report:
    def __init__(self):
        self.errors, self.warnings = [], []

    def err(self, where, msg):
        self.errors.append(f"{where}: {msg}")

    def warn(self, where, msg):
        self.warnings.append(f"{where}: {msg}")


def load_json(path, rep):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        rep.err(str(path.relative_to(ROOT)), f"cannot read JSON ({exc})")
        return None


def is_text(v):
    return isinstance(v, str) and v.strip() != ""


def figure_key(q):
    fig = q.get("figure") or {}
    return fig.get("id") or q.get("id")


def validate_bank(path, bank, rep, expect_id=None):
    name = str(path.relative_to(ROOT))
    if not isinstance(bank, dict):
        rep.err(name, "expected a JSON object")
        return
    if expect_id and bank.get("id") != expect_id:
        rep.err(name, f"bank ID does not match {expect_id!r} in the catalog")
    try:
        result = subprocess.run(["node", str(ROOT / "tools/validate.mjs")],
                                input=json.dumps(bank), capture_output=True,
                                text=True, encoding="utf-8", check=False)
    except FileNotFoundError:
        rep.err(name, "Node.js 24 is required to run the shared bank validator")
        return
    if result.returncode:
        rep.err(name, result.stderr.strip() or "bank validation failed")


def check_catalog_course(entry, course, rep):
    # Old school banks omit scope. General banks may also omit blank school/term fields.
    absent = object()
    for key, field, default in (("scope", "scope", "school"), ("school", "institution", ""),
                                ("term", "term", ""), ("title", "title", absent), ("year", "year", absent)):
        if entry.get(key, default) != course.get(field, default):
            rep.err("banks/catalog.json", f"{entry['id']}.{key} must match course.{field}")


def render_svg(tex, timeout=120):
    with tempfile.TemporaryDirectory(prefix="qlfig-") as tmp:
        tmp = Path(tmp)
        (tmp / "fig.tex").write_text(tex, encoding="utf-8")
        run = subprocess.run(
            ["pdflatex", "-interaction=nonstopmode", "-halt-on-error", "-no-shell-escape", "fig.tex"],
            cwd=tmp, capture_output=True, text=True, errors="replace", timeout=timeout)
        if run.returncode != 0 or not (tmp / "fig.pdf").exists():
            lines = [ln for ln in run.stdout.splitlines() if ln.startswith("!") or ln.startswith("l.")]
            raise RuntimeError("; ".join(lines[:4]) or "pdflatex failed")
        run = subprocess.run(["pdftocairo", "-svg", "fig.pdf", "fig.svg"],
                             cwd=tmp, capture_output=True, text=True, timeout=timeout)
        if run.returncode != 0:
            raise RuntimeError(run.stderr.strip() or "pdftocairo failed")
        svg = (tmp / "fig.svg").read_text(encoding="utf-8")
    svg = re.sub(r"^<\?xml[^>]*\?>\s*", "", svg)
    return re.sub(r">\s+<", "><", svg).strip()


def build_figures(path, bank, rep, force=False):
    out_path = path.with_name(path.stem + ".figures.json")
    name = str(path.relative_to(ROOT))
    wanted = {}
    for q in bank.get("questions", []):
        fig = q.get("figure")
        if isinstance(fig, dict) and is_text(fig.get("latex")):
            wanted[figure_key(q)] = fig["latex"]
    if not wanted:
        if out_path.exists():
            out_path.unlink()
        return 0, 0
    old = {}
    if out_path.exists() and not force:
        try:
            old = json.loads(out_path.read_text(encoding="utf-8"))
        except ValueError:
            old = {}
    preamble = bank.get("figure_preamble") or DEFAULT_PREAMBLE
    result, compiled = {}, 0
    for key, latex in wanted.items():
        digest = hashlib.sha1((preamble + "\0" + latex).encode("utf-8")).hexdigest()[:16]
        prev = old.get(key)
        if isinstance(prev, dict) and prev.get("hash") == digest and prev.get("svg"):
            result[key] = prev
            continue
        tex = preamble.rstrip() + "\n\\begin{document}\n" + latex.strip() + "\n\\end{document}\n"
        try:
            result[key] = {"hash": digest, "svg": render_svg(tex)}
            compiled += 1
        except (RuntimeError, subprocess.TimeoutExpired) as exc:
            rep.err(f"{name} [figure {key}]", f"did not compile: {exc}")
    out_path.write_text(json.dumps(result, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    return len(result), compiled


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--check", action="store_true", help="validate only, do not compile figures")
    ap.add_argument("--force", action="store_true", help="recompile every figure")
    args = ap.parse_args()
    rep = Report()
    catalog = load_json(BANKS / "catalog.json", rep)
    entries = []
    if catalog is not None:
        if catalog.get("schema") != CATALOG_SCHEMA:
            rep.err("banks/catalog.json", f'`schema` must be "{CATALOG_SCHEMA}"')
        seen_ids = set()
        for s in catalog.get("semesters") or []:
            if not (isinstance(s.get("id"), str) and SLUG_RE.match(s["id"])):
                rep.err("banks/catalog.json", "every semester needs a slug `id`")
            for c in s.get("courses") or []:
                cid = c.get("id")
                if not (isinstance(cid, str) and SLUG_RE.match(cid)) or not is_text(c.get("bank")):
                    rep.err("banks/catalog.json", f"course {cid!r} needs a slug `id` and a `bank` path")
                    continue
                if cid in seen_ids:
                    rep.err("banks/catalog.json", f"course id {cid!r} appears twice")
                seen_ids.add(cid)
                entries.append((c, BANKS / c["bank"]))
        if not entries:
            rep.err("banks/catalog.json", "no courses listed")
    tex_ok = shutil.which("pdflatex") and shutil.which("pdftocairo")
    if not args.check and not tex_ok:
        rep.warn("figures", "pdflatex or pdftocairo not found; figures were not compiled")
    for entry, path in entries:
        cid = entry["id"]
        bank = load_json(path, rep)
        if bank is None:
            continue
        before = len(rep.errors)
        validate_bank(path, bank, rep, expect_id=cid)
        if not isinstance(bank, dict):
            continue
        course = bank.get("course")
        if isinstance(course, dict):
            check_catalog_course(entry, course, rep)
        n = len(bank["questions"]) if isinstance(bank.get("questions"), list) else 0
        line = f"  {path.relative_to(ROOT)}: {n} questions"
        if len(rep.errors) == before and not args.check and tex_ok:
            total, compiled = build_figures(path, bank, rep, force=args.force)
            line += f", {total} figures ({compiled} compiled)"
        print(line)
    for template in sorted((ROOT / "templates").glob("*.json")):
        tpl = load_json(template, rep)
        if tpl is not None:
            validate_bank(template, tpl, rep)
    for w in rep.warnings:
        print("warning:", w)
    for e in rep.errors:
        print("error:", e)
    print(f"{len(rep.errors)} error(s), {len(rep.warnings)} warning(s)")
    return 1 if rep.errors else 0


if __name__ == "__main__":
    sys.exit(main())
