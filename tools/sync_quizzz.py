"""Check Quizzz's three 26S2 courses. Only --apply updates the local release files."""
import argparse
import hashlib
import json
import re
import shutil
import sys
import tempfile
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

if __package__:
    from . import build, bundle
else:
    import build
    import bundle

REPO = "Hatsuyuki017/Quizzz"
TERM = "2026-s2"
SCHOOL = "Adelaide University"
COURSES = {
    "statx303-2026s2": "statx303",
    "ao-2026s2": "advanced-optimisation",
    "stat3006-2026s2": "stat3006",
}


def request(url):
    with urllib.request.urlopen(url, timeout=25) as response:
        raw = response.read(8_388_609)
    if len(raw) > 8_388_608:
        raise ValueError(f"文件过大 {url}")
    return json.loads(raw)


def source_checkout(local, commit):
    if local:
        return lambda rel: json.loads((local / "banks" / rel).read_bytes())
    # Resolve once so that a push between requests cannot mix versions.
    if not commit:
        commit = request(f"https://api.github.com/repos/{REPO}/commits/main")["sha"]
    if not re.fullmatch("[0-9a-f]{40}", commit):
        raise ValueError("请指定完整的 Quizzz 提交 SHA")
    print(f"Quizzz · {commit}")
    return lambda rel: request(f"https://raw.githubusercontent.com/{REPO}/{commit}/banks/{rel}")


def entries(catalog, term=None):
    result = {}
    if catalog["schema"] != "quiz-ledger/catalog@1":
        raise ValueError("目录格式有误")
    for group in catalog["semesters"]:
        if term and group["id"] != term:
            continue
        for entry in group["courses"]:
            cid = entry["id"]
            if cid in COURSES:
                if cid in result:
                    raise ValueError(f"重复课程 {cid}")
                result[cid] = entry
    if result.keys() != COURSES.keys():
        raise ValueError("课程目录缺少 26S2 课程，请核对源版本")
    return result


def check_figures(bank, figures):
    preamble = bank.get("figure_preamble") or build.DEFAULT_PREAMBLE
    wanted = {build.figure_key(q): q["figure"]["latex"] for q in bank["questions"] if q.get("figure")}
    if wanted.keys() != figures.keys():
        raise ValueError(f"{bank['id']} 配图列表与题目不符")
    for key, latex in wanted.items():
        digest = hashlib.sha1((preamble + "\0" + latex).encode()).hexdigest()[:16]
        if figures[key]["hash"] != digest:
            raise ValueError(f"{key} 配图与题目版本不同")
        svg = ET.fromstring(figures[key]["svg"])
        if svg.tag != "{http://www.w3.org/2000/svg}svg":
            raise ValueError(f"{key} 缺少 SVG")
        for node in svg.iter():
            tag = node.tag.split("}")[-1]
            if tag in ("script", "foreignObject", "iframe") or any(
                    attr.lower().startswith("on") or (attr.endswith("href") and not val.startswith("#"))
                    for attr, val in node.attrib.items()):
                raise ValueError(f"{key} 含动态内容或外部引用")


def checked_bank(entry, source, bank, old):
    cid = entry["id"]
    course = bank["course"]
    if (entry["school"] != SCHOOL or entry["term"] != TERM or
            course["institution"] != SCHOOL or course.get("term", TERM) != TERM or
            source.get("school", SCHOOL) != SCHOOL or source.get("term", TERM) != TERM or
            any(not (entry[k] == source[k] == course[k]) for k in ("code", "title"))):
        raise ValueError(f"{cid} 的学校、课程或学期发生变化，请另行核对")
    course["term"] = TERM
    report = build.Report()
    build.validate_bank(build.BANKS / entry["bank"], bank, report, cid)
    if report.errors:
        raise ValueError("\n".join(report.errors[:5]))
    before = {q["id"]: q for q in old["questions"]}
    after = {q["id"]: q for q in bank["questions"]}
    for key, q in before.items():
        if key not in after or q["type"] != after[key]["type"]:
            raise ValueError(f"{cid} 题号消失或题型改变 {key}，保留现有题库")
    changed = [key for key in before if before[key] != after[key]]
    added = [key for key in after if key not in before]
    print(f"{course['code']} · 共 {len(after)} 题 · 新增 {len(added)} · 修改 {len(changed)}")
    if changed:
        print("  修改题号", ", ".join(changed))


def synchronize(read, banks, apply=False):
    upstream = entries(read("catalog.json"), TERM)
    local = entries(json.loads((banks / "catalog.json").read_bytes()))
    changes = {}
    for cid, stem in COURSES.items():
        rel = f"{TERM}/{stem}.json"
        fig = f"{TERM}/{stem}.figures.json"
        if local[cid]["bank"] != rel or upstream[cid]["bank"] != rel:
            raise ValueError(f"{cid} 题库路径变更")
        old = json.loads((banks / rel).read_bytes())
        bank, figures = read(rel), read(fig)
        checked_bank(local[cid], upstream[cid], bank, old)
        check_figures(bank, figures)
        for path, obj, indent in ((rel, bank, 2), (fig, figures, 1)):
            if obj != json.loads((banks / path).read_bytes()):
                changes[path] = (json.dumps(obj, ensure_ascii=False, indent=indent) + "\n").encode()
    if not changes:
        print("三门课程和配图已是所选版本，无需更新。")
        return []
    # Validate the whole snapshot before changing any file. Publish the bundle last.
    with tempfile.TemporaryDirectory(dir=banks.parent) as tmp:
        stage = Path(tmp) / "banks"
        shutil.copytree(banks, stage)
        for rel, content in changes.items():
            (stage / rel).write_bytes(content)
        changes["bundle.js"] = bundle.render(stage).encode()
        (stage / "bundle.js").write_bytes(changes["bundle.js"])
        if apply:
            backup = Path(tmp) / "backup"
            backup.mkdir()
            written = []
            try:
                for rel in changes:
                    saved = backup / Path(rel).name
                    shutil.copy2(banks / rel, saved)
                    (stage / rel).replace(banks / rel)
                    written.append(rel)
            except BaseException:
                for rel in reversed(written):
                    (backup / Path(rel).name).replace(banks / rel)
                raise
        print("已更新本地文件" if apply else "仅预览，未写入", " · ".join(changes))
    return list(changes)


def main():
    args = argparse.ArgumentParser(description=__doc__)
    group = args.add_mutually_exclusive_group()
    group.add_argument("--source", type=Path, help="本地 Quizzz 仓库根目录")
    group.add_argument("--commit", help="指定 Quizzz 的完整提交 SHA，默认检查 main")
    args.add_argument("--apply", action="store_true", help="将已通过检查的内容写入本地题库")
    opts = args.parse_args()
    try:
        synchronize(source_checkout(opts.source, opts.commit), build.BANKS, opts.apply)
    except (OSError, ValueError, KeyError, TypeError, AttributeError, ET.ParseError) as exc:
        sys.exit(f"同步中止 · {exc}")


if __name__ == "__main__":
    main()
