"""Research-gap analyzer for KesherAI's roadmap categories 1-15.

Parses the Markdown files under docs/ with regular expressions (re) and
directory navigation (os), extracts per-category evidence (research files,
technical-spec mentions, status tags), scores the remaining research gap of
each category and ranks the next research prompts, with a justification tied
to KesherAI's six workflows.

Usage:  python docs/research/research_gap_analyzer.py [report]
            Ranked list on stdout, docs/research/RESEARCH_GAPS.md, and a
            timestamped snapshot appended to docs/research/score_history.json
            (tagged by rubric hash, with the score diff to the last snapshot).
        python docs/research/research_gap_analyzer.py validate [--strict]
            Checks the foundational categories. With --strict, exit code 1
            when one is Not Reported (no status tag) or Failed (needs_research)
            under the current rubric. Checks recorded under an older rubric
            hash are expired and re-opened (re-checked, flagged in the output).
"""

from __future__ import annotations

import argparse
import hashlib
import inspect
import json
import os
import re
import sys
import time
from typing import Dict, List

# The docs tree this script analyzes (docs/ one level up from this file).
DOCS_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
OUTPUT_FILE = os.path.join(os.path.dirname(__file__), "RESEARCH_GAPS.md")
HISTORY_FILE = os.path.join(os.path.dirname(__file__), "score_history.json")

# Foundational categories: a gap here fails `validate --strict`.
FOUNDATIONAL = (1, 2, 3, 8, 11, 15)

# KesherAI's six workflows (the categories.yaml contract, r-20261202-90).
WORKFLOWS = {
    "chat": "main chat with models and helpers",
    "research": "Gemini research reader and the Research Library",
    "inbox": "task inbox, dispatchers and autonomous agents",
    "editors": "media editors (image, video, audio, 3D, sound, music)",
    "engines": "game-engine bridges (Unity, Unreal, Godot)",
    "remote": "phone / watch remote control and companion",
}

# Roadmap categories 1-15. The original audit
# (gemini-2026-12-02-kesherai-roadmap-audit-and-res.md) is not stored in this
# repository, so the table below reconstructs the categories from the summaries
# that are (r-20261202-68, r-20261202-87, r-20261202-90) and from docs/VISION.md
# and README.md's roadmap. Keywords are how the analyzer finds evidence.
CATEGORIES: Dict[int, Dict] = {
    1: {
        "title": "Local models and built-in engines",
        "keywords": ["llama.cpp", "stable-diffusion.cpp", "model download",
                     "hardware rating", "one-click model"],
        "workflows": ["chat", "editors"],
    },
    2: {
        "title": "Code agent, tools, approvals and permissions",
        "keywords": ["code agent", "approval", "permission", "tool call",
                     "preflight"],
        "workflows": ["chat", "inbox"],
    },
    3: {
        "title": "Conversations, projects and cloud-folder backup",
        "keywords": ["conversation", "project", "cloud-folder backup", "undo"],
        "workflows": ["chat"],
    },
    4: {
        "title": "Phone app, pairing and notifications",
        "keywords": ["Android app", "QR pairing", "phone approval",
                     "notification"],
        "workflows": ["remote", "inbox"],
    },
    5: {
        "title": "Video, audio and Pipelines",
        "keywords": ["video model", "Whisper", "TTS", "Pipelines",
                     "node editor"],
        "workflows": ["editors"],
    },
    6: {
        "title": "Images with managed ComfyUI",
        "keywords": ["ComfyUI", "generate_image", "image model",
                     "text-to-image"],
        "workflows": ["editors", "chat"],
    },
    7: {
        "title": "Knowledge, memory and embeddings",
        "keywords": ["knowledge", "memory", "embedding", "RAG"],
        "workflows": ["chat", "research"],
    },
    8: {
        "title": "Plugins, MCP and the plugin marketplace",
        "keywords": ["plugin", "MCP server", "marketplace", "manifest"],
        "workflows": ["chat", "inbox"],
    },
    9: {
        "title": "Built-in browser and the Alt+K side panel",
        "keywords": ["side panel", "Alt+K", "extension", "browser control"],
        "workflows": ["chat", "research"],
    },
    10: {
        "title": "PC-Phone sync and shared state",
        "keywords": ["PC-Phone", "sync", "pairing", "shared state"],
        "workflows": ["remote", "chat"],
    },
    11: {
        "title": "Task inbox, dispatchers and autonomy",
        "keywords": ["task inbox", "dispatcher", "autonomy", "routine",
                     "watcher"],
        "workflows": ["inbox"],
    },
    12: {
        "title": "Game-engine bridges (Unity, Unreal, Godot)",
        "keywords": ["Unity", "Unreal", "Godot", "bridge", "scene"],
        "workflows": ["engines", "chat"],
    },
    13: {
        "title": "Pro editors: image/video, audio STT/TTS, 3D",
        "keywords": ["image", "video", "audio", "STT", "TTS", "3D", "GLB"],
        "workflows": ["editors"],
    },
    14: {
        "title": "Study",
        "keywords": ["study", "flashcard", "course", "quiz"],
        "workflows": ["chat", "research"],
    },
    15: {
        "title": "Release, CI and in-app updates",
        "keywords": ["release", "CI", "installer", "in-app update",
                     "code signing"],
        "workflows": ["inbox"],
    },
}

# A status tag next to a "Category N" mention (from the roadmap catalog
# contract: researched, spec_ready, in_progress, needs_research).
STATUS_RE = re.compile(
    r"Category\s*(\d{1,2})[^.\n]{0,160}?"
    r"(needs_research|spec_ready|in_progress|researched)",
    re.IGNORECASE,
)

# Terms that turn a mention into technical-spec evidence.
SPEC_RE = re.compile(
    r"\bspec(?:ification)?\b|spec_ready|technical spec|\bschema\b|\bAPI\b|"
    r"benchmark|measurement|quantif(?:y|ied)|memory footprint|latency",
    re.IGNORECASE,
)

# Headings that mark a file as a research report rather than a note.
# Newest YYYYMMDD found in a docs/research file name (set by build_dataset).
NEWEST_RESEARCH = "00000000"


def extract_category_info(path: str) -> Dict[int, Dict]:
    """Extract one file's evidence for every roadmap category.

    Reads the file at `path` (UTF-8) and returns, per category number, a dict:
    mentions (files' hits of the category keywords), spec_hits (keyword hits
    that also sit near a technical-spec term), and status (a status tag found
    next to a "Category N" mention, else None).
    """
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            text = fh.read()
    except OSError:
        return {}

    info: Dict[int, Dict] = {}
    for num, cat in CATEGORIES.items():
        mentions = 0
        spec_hits = 0
        for kw in cat["keywords"]:
            kw_re = re.compile(r"\b" + re.escape(kw) + r"\b", re.IGNORECASE)
            for match in kw_re.finditer(text):
                mentions += 1
                window = text[max(0, match.start() - 120):match.end() + 120]
                if SPEC_RE.search(window):
                    spec_hits += 1
        status = None
        for m in STATUS_RE.finditer(text):
            if int(m.group(1)) == num:
                status = m.group(2).lower()
                break
        if mentions or status:
            info[num] = {"mentions": mentions, "spec_hits": spec_hits,
                         "status": status}
    return info


def build_dataset(root: str = DOCS_DIR) -> List[Dict]:
    """Walk `root` with os and merge every Markdown file's evidence.

    Returns one record per category: title, workflows, research_files (how
    many files under docs/research mention it), spec_files (how many files
    mention it next to a technical-spec term), total mentions and status.
    """
    records: Dict[int, Dict] = {
        num: {"num": num, "title": cat["title"],
              "workflows": list(cat["workflows"]), "research_files": 0,
              "spec_files": 0, "mentions": 0, "status": None,
              "last_research": "", "example_files": []}
        for num, cat in CATEGORIES.items()
    }
    date_re = re.compile(r"(20\d{6})")
    global NEWEST_RESEARCH

    for dirpath, _dirnames, filenames in os.walk(root):
        # Skip generated output and this script's own report.
        for name in filenames:
            if not name.endswith(".md"):
                continue
            path = os.path.join(dirpath, name)
            if os.path.abspath(path) == os.path.abspath(OUTPUT_FILE):
                continue
            info = extract_category_info(path)
            if not info:
                continue
            rel = os.path.relpath(path, root).replace(os.sep, "/")
            in_research = rel.startswith("research/")
            for num, hit in info.items():
                rec = records[num]
                rec["mentions"] += hit["mentions"]
                if hit["spec_hits"]:
                    rec["spec_files"] += 1
                if in_research:
                    rec["research_files"] += 1
                    if len(rec["example_files"]) < 3:
                        rec["example_files"].append(rel)
                    m = date_re.search(name)
                    if m:
                        if m.group(1) > rec["last_research"]:
                            rec["last_research"] = m.group(1)
                        if m.group(1) > NEWEST_RESEARCH:
                            NEWEST_RESEARCH = m.group(1)
                if hit["status"] and not rec["status"]:
                    rec["status"] = hit["status"]
    return [records[n] for n in sorted(records)]


def score_gap(rec: Dict) -> Dict:
    """Score a category's remaining research gap (0-100, higher = research first).

    Signals: spec density (share of research files that carry spec-level
    detail, scaled to 0-35), staleness (no research file newer than the
    newest in the corpus, 0-15), no status tag or needs_research (+15),
    and how many of KesherAI's workflows the category serves (+3 each,
    max +9). A spec_ready tag and a mention in docs subtract.
    Returns the record with score and justification.
    """
    score = 30
    reasons: List[str] = []

    if rec["research_files"] == 0:
        score += 35
        reasons.append("no research file at all")
    else:
        density = rec["spec_files"] / rec["research_files"]
        score += round((1 - density) * 35)
        reasons.append(
            f"only {rec['spec_files']}/{rec['research_files']} research files "
            f"carry spec-level detail ({density:.0%})")

    status = rec["status"]
    if status in (None, "needs_research"):
        score += 15
        reasons.append(
            "status tag: needs_research" if status
            else "no status tag anywhere in docs")
    elif status == "spec_ready":
        score -= 15
        reasons.append("status tag: spec_ready")
    elif status == "researched":
        score += 5
        reasons.append("status tag: researched, spec not confirmed")
    else:
        reasons.append(f"status tag: {status}")

    wf_weight = min(9, 3 * len(rec["workflows"]))
    score += wf_weight
    wf_names = ", ".join(WORKFLOWS[w] for w in rec["workflows"])
    reasons.append(f"serves {len(rec['workflows'])} workflow(s): {wf_names}")

    if not rec["last_research"]:
        score += 15
        reasons.append("never researched")
    elif rec["last_research"] < NEWEST_RESEARCH:
        score += 8
        reasons.append(
            f"newest research file is {rec['last_research']}, older than the "
            f"corpus newest {NEWEST_RESEARCH}")
    else:
        reasons.append(f"newest research file {rec['last_research']}")

    if rec["mentions"] == 0:
        score += 10
        reasons.append("not mentioned in docs at all")

    rec["score"] = max(0, min(100, score))
    rec["justification"] = "; ".join(reasons)
    rec["next_prompt"] = (
        f"Research and write a technical spec for {rec['title']}: "
        f"compare approaches, measure the numbers that matter, and record "
        f"the decisions for {wf_names}."
    )
    return rec


def rank_gaps(dataset: List[Dict]) -> List[Dict]:
    """Score every record and return them ranked by gap score (highest first)."""
    scored = [score_gap(dict(rec)) for rec in dataset]
    return sorted(scored, key=lambda r: (-r["score"], r["num"]))


def format_report(ranked: List[Dict]) -> str:
    """Render the ranked list as Markdown: rank, score, category, justification."""
    lines = [
        "# Remaining research gaps, categories 1-15",
        "",
        "Generated by `docs/research/research_gap_analyzer.py` (re + os over "
        "docs/). Higher score = research it next. Justifications name "
        "KesherAI's workflows: " +
        "; ".join(f"{k} ({v})" for k, v in WORKFLOWS.items()) + ".",
        "",
        "| Rank | Score | Category | Research files | Spec files | Status | "
        "Justification | Next research prompt |",
        "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for i, rec in enumerate(ranked, 1):
        status = rec["status"] or "none"
        lines.append(
            f"| {i} | {rec['score']} | {rec['num']}. {rec['title']} | "
            f"{rec['research_files']} | {rec['spec_files']} | {status} | "
            f"{rec['justification']} | {rec['next_prompt']} |")
    lines.append("")
    return "\n".join(lines)


def rubric_hash() -> str:
    """Hash of the rubric: categories, workflows, foundational set and scoring rules."""
    material = json.dumps(
        [CATEGORIES, WORKFLOWS, list(FOUNDATIONAL), inspect.getsource(score_gap)],
        sort_keys=True, default=str)
    return hashlib.sha256(material.encode("utf-8")).hexdigest()[:12]


def load_history(path: str = HISTORY_FILE) -> List[Dict]:
    """Read the saved snapshots (oldest first); an empty list if none or unreadable."""
    try:
        with open(path, encoding="utf-8") as fh:
            data = json.load(fh)
        return data if isinstance(data, list) else []
    except (OSError, ValueError):
        return []


def make_snapshot(ranked: List[Dict], history: List[Dict]) -> Dict:
    """Build a timestamped snapshot tagged by rubric hash, with the diff to the last one."""
    rhash = rubric_hash()
    scores = {str(r["num"]): r["score"] for r in ranked}
    last = history[-1] if history else None
    prev = last["scores"] if last else {}
    diff = {k: v - prev[k] for k, v in scores.items() if k in prev and v != prev[k]}
    return {
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "rubric_hash": rhash,
        "rubric_changed": bool(last) and last["rubric_hash"] != rhash,
        "scores": scores,
        "diff_from_previous": diff,
    }


def save_snapshot(snapshot: Dict, history: List[Dict], path: str = HISTORY_FILE) -> None:
    """Append the snapshot to the history file."""
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(history + [snapshot], fh, indent=2)
        fh.write("\n")


def validate(ranked: List[Dict], history: List[Dict]) -> List[str]:
    """Check the foundational categories; return one problem line per failing check.

    A check is Not Reported when the category has no status tag and Failed when
    its status is needs_research. When the last saved snapshot has another rubric
    hash, earlier results are expired and every check is re-opened (re-run here).
    """
    problems: List[str] = []
    if history and history[-1]["rubric_hash"] != rubric_hash():
        print(f"Rubric changed ({history[-1]['rubric_hash']} -> {rubric_hash()}): "
              "expired checks re-opened.")
    for rec in ranked:
        if rec["num"] not in FOUNDATIONAL:
            continue
        label = f"category {rec['num']} ({rec['title']})"
        if rec["status"] is None:
            problems.append(f"Not Reported: {label}")
        elif rec["status"] == "needs_research":
            problems.append(f"Failed: {label}")
    return problems


def main(argv: List[str] | None = None) -> int:
    """Run `report` (default) or `validate [--strict]`; return the exit code."""
    parser = argparse.ArgumentParser(prog="kesher-gaps")
    parser.add_argument("command", nargs="?", default="report",
                        choices=["report", "validate"])
    parser.add_argument("--strict", action="store_true",
                        help="validate: exit 1 on Not Reported or Failed foundational checks")
    args = parser.parse_args(argv)
    ranked = rank_gaps(build_dataset())
    history = load_history()
    if args.command == "validate":
        problems = validate(ranked, history)
        for line in problems:
            print(line)
        if not problems:
            print("All foundational checks passed.")
        return 1 if (problems and args.strict) else 0
    report = format_report(ranked)
    print(report)
    with open(OUTPUT_FILE, "w", encoding="utf-8") as fh:
        fh.write(report)
    snapshot = make_snapshot(ranked, history)
    save_snapshot(snapshot, history)
    print(f"Wrote {OUTPUT_FILE} and a snapshot (rubric {snapshot['rubric_hash']}) "
          f"to {HISTORY_FILE}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
