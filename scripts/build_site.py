#!/usr/bin/env python3
"""
TOEIC Study Web App Data Builder (Zero External Dependencies)
-------------------------------------------------------------
Compiles the repository's Markdown study materials, progress trackers, mistakes,
notes, and `docs/audio/*/timestamps.json` into `docs/data/study-data.json`.

Works identically on macOS and Windows with standard Python 3.10+.

Usage:
  python scripts/build_site.py
"""

from __future__ import annotations

import csv
import datetime
import json
import re
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DOCS_DIR = REPO_ROOT / "docs"
DATA_OUT = DOCS_DIR / "data" / "study-data.json"


def strip_md(text: str) -> str:
    text = re.sub(r"\*\*(.+?)\*\*", r"\1", text)
    text = re.sub(r"`([^`]+)`", r"\1", text)
    return text.strip()


def parse_dashboard() -> dict:
    path = REPO_ROOT / "progress" / "dashboard.md"
    text = path.read_text(encoding="utf-8") if path.exists() else ""

    metrics: dict[str, str] = {}
    for line in text.splitlines():
        m = re.match(r"^\|\s*\*\*(.+?)\*\*\s*\|\s*(.+?)\s*\|\s*(.+?)\s*\|$", line.strip())
        if m:
            metrics[m.group(1).strip()] = strip_md(m.group(2).strip())

    milestones = []
    for line in text.splitlines():
        m = re.match(r"^- \[([ xX])\]\s*(.+)$", line.strip())
        if m:
            milestones.append({"done": m.group(1).lower() == "x", "text": strip_md(m.group(2))})

    scores = []
    csv_path = REPO_ROOT / "progress" / "score-history.csv"
    if csv_path.exists():
        with csv_path.open("r", encoding="utf-8", newline="") as f:
            for row in csv.DictReader(f):
                scores.append(row)

    updated_m = re.search(r"最后更新：([0-9\-]+)", text)
    return {
        "lastUpdated": updated_m.group(1) if updated_m else datetime.date.today().isoformat(),
        "metrics": metrics,
        "milestones": milestones,
        "scores": scores,
    }


def parse_answer_blocks(text: str) -> dict[str, dict]:
    answers: dict[str, dict] = {}
    pattern = re.compile(r"<!--\s*ANSWERS_JSON:\s*([A-Za-z0-9_\-]+)\s*(.*?)-->", re.DOTALL)
    for m in pattern.finditer(text):
        key = m.group(1).strip()
        raw = m.group(2).strip()
        try:
            answers[key] = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise ValueError(f"Invalid ANSWERS_JSON block '{key}': {exc}") from exc
    return answers


def parse_plan(plan_path: Path) -> dict:
    text = plan_path.read_text(encoding="utf-8")
    title_m = re.search(r"^#\s+(.+)$", text, re.MULTILINE)
    title = title_m.group(1).strip() if title_m else plan_path.parent.name

    days = []
    day_splits = re.split(r"^###\s+", text, flags=re.MULTILINE)
    for chunk in day_splits[1:]:
        lines = chunk.splitlines()
        heading = lines[0].strip()
        tasks = []
        for line in lines[1:]:
            m = re.match(r"^- \[([ xX])\]\s*(.+)$", line.strip())
            if m:
                tasks.append({"done": m.group(1).lower() == "x", "text": strip_md(m.group(2))})
        if tasks:
            days.append({"heading": heading, "tasks": tasks})
    return {"title": title, "days": days}


def parse_vocab_and_grammar(vg_path: Path, audio_ts: dict) -> dict:
    text = vg_path.read_text(encoding="utf-8")
    answers = parse_answer_blocks(text)

    # Parse vocab batches (### Day X ... followed by markdown table & VOCAB_AUDIO_START)
    batches = []
    sections = re.split(r"^###\s+", text, flags=re.MULTILINE)
    for sec in sections[1:]:
        lines = sec.splitlines()
        heading = lines[0].strip()
        if not re.search(r"Day\s*\d+|Batch\s*\d+", heading, re.IGNORECASE):
            continue

        clip_m = re.search(r"<!--\s*VOCAB_AUDIO_START:\s*([A-Za-z0-9_\-]+)\s*-->", sec)
        clip_name = clip_m.group(1).strip() if clip_m else None
        clip_meta = audio_ts.get(clip_name, {}) if clip_name else {}
        cue_map = {c["id"]: c for c in clip_meta.get("cues", [])}

        words = []
        for line in lines[1:]:
            line_s = line.strip()
            if not line_s.startswith("|"):
                continue
            cols = [c.strip() for c in line_s.strip("|").split("|")]
            if len(cols) < 6 or not cols[0].isdigit():
                continue
            num = int(cols[0])
            word = strip_md(cols[1])
            ipa = strip_md(cols[2])
            stress_raw = cols[3].strip()
            meaning = strip_md(cols[4])
            note = cols[5].strip()
            gid = re.sub(r"[^a-z0-9]+", "-", word.lower()).strip("-")
            cue = cue_map.get(gid)
            words.append(
                {
                    "num": num,
                    "id": gid,
                    "word": word,
                    "ipa": ipa,
                    "stress": stress_raw,
                    "meaning": meaning,
                    "note": note,
                    "hasJpTrap": ("⚠️" in note or "日语" in note or "カタカナ" in note),
                    "cue": cue,
                }
            )

        if words:
            batches.append(
                {
                    "id": clip_name or f"batch-{len(batches)+1}",
                    "title": heading,
                    "audio": f"audio/{vg_path.parent.name}/{clip_meta['file']}" if clip_meta.get("file") else None,
                    "duration": clip_meta.get("duration"),
                    "words": words,
                }
            )

    # Parse Part 5 questions
    part5 = []
    p5_answers = answers.get("part5", {})
    p5_sec_m = re.search(r"##\s*三、Part 5.*$", text, re.DOTALL)
    if p5_sec_m:
        p5_text = p5_sec_m.group(0)
        q_pattern = re.compile(r"^(\d+)\.\s+(.+?)\n\s+-\s+(.+)$", re.MULTILINE)
        for qm in q_pattern.finditer(p5_text):
            qnum = qm.group(1)
            stem = qm.group(2).strip()
            opts_line = qm.group(3).strip()
            opts = re.findall(r"\(([A-D])\)\s*([^\(\n]+)", opts_line)
            ans_info = p5_answers.get(qnum, {})
            part5.append(
                {
                    "num": int(qnum),
                    "stem": stem,
                    "options": [{"key": k, "text": v.strip()} for k, v in opts],
                    "answer": ans_info.get("answer"),
                    "explain": ans_info.get("explain", ""),
                }
            )

    return {"vocabBatches": batches, "part5": part5}


def parse_reading_listening(rl_path: Path, audio_ts: dict) -> dict:
    text = rl_path.read_text(encoding="utf-8")
    answers = parse_answer_blocks(text)

    # 1. Listening blocks (AUDIO_START)
    listening_clips = []
    audio_pattern = re.compile(
        r"<!--\s*AUDIO_START:\s*([A-Za-z0-9_\-]+)\s*-->(.*?)<!--\s*AUDIO_END\s*-->",
        re.DOTALL,
    )
    numbered_re = re.compile(r"^(\d+)\.\s*\[([A-Z]{2}(?:_[MF])?)\]\s*(.+)$")
    plain_re = re.compile(r"^\[([A-Z]{2}(?:_[MF])?)\]\s*(.+)$")
    part2_answers = answers.get("part2", {})

    for m in audio_pattern.finditer(text):
        clip_name = m.group(1).strip()
        body = m.group(2)
        clip_meta = audio_ts.get(clip_name, {})
        cue_map = {c["id"]: c for c in clip_meta.get("cues", [])}
        is_part2 = "part2" in clip_name.lower()

        items = []
        current_item = None
        for raw_line in body.splitlines():
            line = raw_line.strip()
            if not line:
                continue
            mn = numbered_re.match(line)
            if mn:
                if current_item:
                    items.append(current_item)
                qnum = mn.group(1)
                ans_info = part2_answers.get(qnum, {}) if is_part2 else {}
                current_item = {
                    "id": f"q{qnum}",
                    "num": int(qnum),
                    "accent": mn.group(2),
                    "prompt": mn.group(3).strip(),
                    "lines": [{"accent": mn.group(2), "text": mn.group(3).strip()}],
                    "choices": [],
                    "answer": ans_info.get("answer"),
                    "explain": ans_info.get("explain", ""),
                    "cue": cue_map.get(f"q{qnum}"),
                }
                continue
            mp = plain_re.match(line)
            if mp and current_item:
                txt = mp.group(2).strip()
                current_item["lines"].append({"accent": mp.group(1), "text": txt})
                cm = re.match(r"^([A-C])\.\s*(.+)$", txt)
                if cm:
                    current_item["choices"].append({"key": cm.group(1), "text": cm.group(2).strip()})
        if current_item:
            items.append(current_item)

        listening_clips.append(
            {
                "id": clip_name,
                "title": "Part 2 应答快反（10 题）" if is_part2 else "Part 1 照片描述（5 句）",
                "type": "part2" if is_part2 else "part1",
                "audio": f"audio/{rl_path.parent.name}/{clip_meta['file']}" if clip_meta.get("file") else None,
                "duration": clip_meta.get("duration"),
                "items": items,
            }
        )

    # 2. Reading Part 7 passages
    passages = []
    part7_answers = answers.get("part7", {})
    p7_splits = re.split(r"^###\s+", text, flags=re.MULTILINE)
    for sec in p7_splits[1:]:
        lines = sec.splitlines()
        heading = lines[0].strip()
        if not heading.lower().startswith("passage"):
            continue
        # Extract blockquote lines as passage body
        quote_lines = []
        rest_lines = []
        in_quote = False
        for line in lines[1:]:
            if line.strip().startswith(">"):
                in_quote = True
                quote_lines.append(re.sub(r"^>\s?", "", line.strip()))
            else:
                if in_quote:
                    rest_lines.append(line)
        body_text = "\n".join(quote_lines).strip()
        rest_text = "\n".join(rest_lines)

        # Parse multi-line questions
        questions = []
        q_blocks = re.split(r"(?m)^(?=\d+\.\s+)", rest_text)
        for qb in q_blocks:
            qb = qb.strip()
            qm = re.match(r"^(\d+)\.\s+(.+)$", qb.splitlines()[0]) if qb else None
            if not qm:
                continue
            qnum = qm.group(1)
            stem = qm.group(2).strip()
            opts = []
            for ol in qb.splitlines()[1:]:
                om = re.match(r"^\s*-\s*\(([A-D])\)\s*(.+)$", ol)
                if om:
                    opts.append({"key": om.group(1), "text": om.group(2).strip()})
            ans_info = part7_answers.get(qnum, {})
            if opts:
                questions.append(
                    {
                        "num": int(qnum),
                        "stem": stem,
                        "options": opts,
                        "answer": ans_info.get("answer"),
                        "explain": ans_info.get("explain", ""),
                    }
                )
        passages.append({"title": heading, "body": body_text, "questions": questions})

    return {"listening": listening_clips, "part7": passages}


def parse_mistakes() -> list[dict]:
    path = REPO_ROOT / "notes" / "mistakes" / "mistake-notebook.md"
    if not path.exists():
        return []
    text = path.read_text(encoding="utf-8")
    # Remove HTML comments
    text = re.sub(r"<!--.*?-->", "", text, flags=re.DOTALL)
    active_m = re.search(r"##\s*待复习错题.*?(?=##\s*已清零|$)", text, re.DOTALL)
    section = active_m.group(0) if active_m else text

    mistakes = []
    for chunk in re.split(r"^###\s+", section, flags=re.MULTILINE)[1:]:
        lines = chunk.splitlines()
        header = lines[0].strip()
        id_m = re.search(r"\[(M-\d+)\]", header)
        tags = re.findall(r"`(#[a-z0-9\-]+)`", header)
        body_lines = [l.strip() for l in lines[1:] if l.strip()]
        mistakes.append(
            {
                "id": id_m.group(1) if id_m else f"M-{len(mistakes)+1:03d}",
                "header": strip_md(re.sub(r"`#[a-z0-9\-]+`", "", header)),
                "tags": tags,
                "lines": [strip_md(re.sub(r"^-\s*", "", l)) for l in body_lines],
            }
        )
    return mistakes


def parse_jp_traps() -> dict:
    path = REPO_ROOT / "notes" / "vocabulary" / "jp-en-traps.md"
    if not path.exists():
        return {"semantic": [], "pronunciation": []}
    text = path.read_text(encoding="utf-8")

    def extract_table(sec_pattern: str) -> list[dict]:
        m = re.search(sec_pattern, text, re.DOTALL)
        if not m:
            return []
        rows = []
        for line in m.group(0).splitlines():
            s = line.strip()
            if not s.startswith("|") or "---" in s or "英文单词" in s:
                continue
            cols = [strip_md(c) for c in s.strip("|").split("|")]
            if len(cols) >= 4:
                rows.append({"word": cols[0], "jp": cols[1], "real": cols[2], "tip": cols[3]})
        return rows

    return {
        "semantic": extract_table(r"##\s*一、语义陷阱.*?(?=##\s*二、|$)"),
        "pronunciation": extract_table(r"##\s*二、听力陷阱.*?(?=##\s*三、|$)"),
    }


def parse_cheatsheet() -> list[dict]:
    path = REPO_ROOT / "notes" / "grammar" / "part5-cheatsheet.md"
    if not path.exists():
        return []
    text = path.read_text(encoding="utf-8")
    rules = []
    for chunk in re.split(r"^##\s+", text, flags=re.MULTILINE)[1:]:
        lines = chunk.splitlines()
        title = lines[0].strip()
        body = "\n".join(lines[1:]).strip()
        rules.append({"title": title, "body": body})
    return rules


def build_weeks() -> list[dict]:
    weeks_dir = REPO_ROOT / "practice" / "weeks"
    if not weeks_dir.exists():
        return []
    weeks = []
    for wdir in sorted(p for p in weeks_dir.iterdir() if p.is_dir() and p.name.startswith("week-")):
        ts_file = DOCS_DIR / "audio" / wdir.name / "timestamps.json"
        audio_ts = json.loads(ts_file.read_text(encoding="utf-8")) if ts_file.exists() else {}

        plan_data = parse_plan(wdir / "plan.md") if (wdir / "plan.md").exists() else {"title": wdir.name, "days": []}
        vg_data = (
            parse_vocab_and_grammar(wdir / "vocab-and-grammar.md", audio_ts)
            if (wdir / "vocab-and-grammar.md").exists()
            else {"vocabBatches": [], "part5": []}
        )
        rl_data = (
            parse_reading_listening(wdir / "reading-listening.md", audio_ts)
            if (wdir / "reading-listening.md").exists()
            else {"listening": [], "part7": []}
        )

        weeks.append(
            {
                "id": wdir.name,
                "title": plan_data["title"],
                "days": plan_data["days"],
                "vocabBatches": vg_data["vocabBatches"],
                "part5": vg_data["part5"],
                "listening": rl_data["listening"],
                "part7": rl_data["part7"],
            }
        )
    return weeks


def main() -> int:
    data = {
        "generatedAt": datetime.datetime.now().isoformat(timespec="seconds"),
        "dashboard": parse_dashboard(),
        "weeks": build_weeks(),
        "mistakes": parse_mistakes(),
        "jpTraps": parse_jp_traps(),
        "cheatsheet": parse_cheatsheet(),
    }

    DATA_OUT.parent.mkdir(parents=True, exist_ok=True)
    DATA_OUT.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    w_count = len(data["weeks"])
    v_count = sum(len(b["words"]) for w in data["weeks"] for b in w["vocabBatches"])
    l_count = sum(len(c["items"]) for w in data["weeks"] for c in w["listening"])
    q_count = sum(len(w["part5"]) + sum(len(p["questions"]) for p in w["part7"]) for w in data["weeks"])
    print(
        f"Built {DATA_OUT.relative_to(REPO_ROOT)}: "
        f"{w_count} week(s), {v_count} vocab words, {l_count} listening items, "
        f"{q_count} reading/grammar questions, {len(data['mistakes'])} mistakes."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
