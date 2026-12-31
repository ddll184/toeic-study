#!/usr/bin/env python3
"""
TOEIC Multi-Accent Listening & Bilingual Vocab Audio Generator (with Sprite Timestamps)
---------------------------------------------------------------------------------------
Generates `.mp3` clips + `timestamps.json` in `docs/audio/<folder>/` (default) or a
custom `--out-dir` from Markdown study files:

1. Listening script blocks:
   `<!-- AUDIO_START: clip_name --> ... <!-- AUDIO_END -->`
   Lines tagged with [US_M], [US_F], [UK_M], [UK_F], [AU_M], [AU_F], [CA_M], [CA_F], [ZH]
   Numbered questions (`1. ...`, `2. ...`) are automatically grouped into per-question
   timestamp cues so the web player supports single-question jump & repeat!

2. Commute Vocabulary Audio blocks (EN US -> EN UK -> ZH meaning -> EN phrase):
   `<!-- VOCAB_AUDIO_START: clip_name --> ... <!-- VOCAB_AUDIO_END -->`
   Each line format: `word | zh_meaning | example_phrase`
   Records exact `[start, end]` timestamps per word so the web app supports both
   continuous commute playback (with live card highlighting) and tap-to-play per word!

Usage (macOS & Windows):
  uv run --with edge-tts python scripts/generate_audio.py practice/weeks/week-01/vocab-and-grammar.md
  uv run --with edge-tts python scripts/generate_audio.py practice/weeks/week-01/reading-listening.md

  # Without uv (after `pip install edge-tts`):
  python scripts/generate_audio.py practice/weeks/week-01/vocab-and-grammar.md
"""

import argparse
import asyncio
import importlib.util
import json
import re
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path

EDGE_VOICES = {
    "US_M": "en-US-GuyNeural",
    "US_F": "en-US-JennyNeural",
    "UK_M": "en-GB-RyanNeural",
    "UK_F": "en-GB-SoniaNeural",
    "AU_M": "en-AU-WilliamNeural",
    "AU_F": "en-AU-NatashaNeural",
    "CA_M": "en-CA-LiamNeural",
    "CA_F": "en-CA-ClaraNeural",
    "ZH": "zh-CN-XiaoxiaoNeural",
}

MAC_SAY_CANDIDATES = {
    "US_M": ["Alex", "Samantha", "Daniel"],
    "US_F": ["Samantha", "Ava", "Victoria"],
    "UK_M": ["Daniel", "Oliver", "Arthur"],
    "UK_F": ["Serena", "Kate", "Martha", "Daniel"],
    "AU_M": ["Lee", "Karen", "Daniel"],
    "AU_F": ["Karen", "Matilda", "Samantha"],
    "CA_M": ["Alex", "Samantha", "Daniel"],
    "CA_F": ["Samantha", "Karen"],
    "ZH": ["Tingting", "Meijia"],
}


@dataclass
class Segment:
    voice_tag: str
    text: str
    pause_ms: int
    group_id: str
    group_label: str


@dataclass
class AudioBlock:
    clip_name: str
    kind: str  # "vocab" | "listening"
    segments: list[Segment]


def parse_audio_blocks(md_path: Path) -> list[AudioBlock]:
    """Extract AUDIO_START and VOCAB_AUDIO_START blocks with logical grouping metadata."""
    content = md_path.read_text(encoding="utf-8")
    blocks: list[AudioBlock] = []

    # 1. Listening script blocks
    audio_pattern = re.compile(
        r"<!--\s*AUDIO_START:\s*([A-Za-z0-9_\-]+)\s*-->(.*?)<!--\s*AUDIO_END\s*-->",
        re.DOTALL,
    )
    numbered_line_re = re.compile(r"^(\d+)\.\s*\[([A-Z]{2}(?:_[MF])?)\]\s*(.+)$")
    plain_tag_re = re.compile(r"^\[([A-Z]{2}(?:_[MF])?)\]\s*(.+)$")

    for match in audio_pattern.finditer(content):
        clip_name = match.group(1).strip()
        body = match.group(2)
        segments: list[Segment] = []
        current_group_id = "q1"
        current_group_label = "Question 1"
        auto_idx = 0

        for raw_line in body.splitlines():
            line = raw_line.strip()
            if not line:
                continue
            m_num = numbered_line_re.match(line)
            if m_num:
                qnum = m_num.group(1)
                current_group_id = f"q{qnum}"
                current_group_label = f"Question {qnum}"
                segments.append(
                    Segment(
                        voice_tag=m_num.group(2),
                        text=m_num.group(3).strip(),
                        pause_ms=850,
                        group_id=current_group_id,
                        group_label=current_group_label,
                    )
                )
                continue
            m_plain = plain_tag_re.match(line)
            if m_plain:
                if not segments:
                    auto_idx += 1
                    current_group_id = f"q{auto_idx}"
                    current_group_label = f"Line {auto_idx}"
                segments.append(
                    Segment(
                        voice_tag=m_plain.group(1),
                        text=m_plain.group(2).strip(),
                        pause_ms=850,
                        group_id=current_group_id,
                        group_label=current_group_label,
                    )
                )
            else:
                if not segments:
                    auto_idx += 1
                    current_group_id = f"q{auto_idx}"
                    current_group_label = f"Line {auto_idx}"
                segments.append(
                    Segment(
                        voice_tag="US_F",
                        text=line,
                        pause_ms=850,
                        group_id=current_group_id,
                        group_label=current_group_label,
                    )
                )

        # Give slightly longer pause after the last line of each question group
        for i in range(len(segments) - 1):
            if segments[i].group_id != segments[i + 1].group_id:
                segments[i].pause_ms = 1400
        if segments:
            blocks.append(AudioBlock(clip_name=clip_name, kind="listening", segments=segments))

    # 2. Commute vocabulary blocks: `word | zh_meaning | example_phrase`
    vocab_pattern = re.compile(
        r"<!--\s*VOCAB_AUDIO_START:\s*([A-Za-z0-9_\-]+)\s*-->(.*?)<!--\s*VOCAB_AUDIO_END\s*-->",
        re.DOTALL,
    )
    for match in vocab_pattern.finditer(content):
        clip_name = match.group(1).strip()
        body = match.group(2)
        segments = []
        for raw_line in body.splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "|" not in line:
                continue
            parts = [p.strip() for p in line.split("|")]
            word = parts[0]
            zh_meaning = parts[1] if len(parts) > 1 else ""
            phrase = parts[2] if len(parts) > 2 else ""
            gid = re.sub(r"[^a-z0-9]+", "-", word.lower()).strip("-")

            segments.append(Segment("US_F", word, 600, gid, word))
            segments.append(Segment("UK_M", word, 550, gid, word))
            if zh_meaning:
                segments.append(Segment("ZH", zh_meaning, 450, gid, word))
            if phrase:
                segments.append(Segment("US_F", phrase, 1150, gid, word))
            else:
                segments.append(Segment("US_F", word, 1050, gid, word))

        if segments:
            blocks.append(AudioBlock(clip_name=clip_name, kind="vocab", segments=segments))

    return blocks


def probe_duration(audio_path: Path) -> float:
    """Return exact audio duration in seconds via ffprobe (or MP3 size fallback)."""
    if shutil.which("ffprobe"):
        out = subprocess.check_output(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "csv=p=0",
                str(audio_path),
            ],
            text=True,
        ).strip()
        if out:
            return float(out)
    # Fallback approximation for 48kbps edge-tts MP3 (6000 bytes/sec)
    return audio_path.stat().st_size / 6000.0


def build_group_cues(
    segments: list[Segment],
    chunk_durations: list[float],
    include_padding: bool,
) -> tuple[list[dict], float]:
    """Compute exact [start, end] cues per logical group (word or question)."""
    cues: list[dict] = []
    cursor = 0.0
    current: dict | None = None

    for seg, dur in zip(segments, chunk_durations):
        pad = (seg.pause_ms / 1000.0) if include_padding else 0.0
        seg_start = cursor
        seg_audio_end = cursor + dur
        seg_slot_end = cursor + dur + pad

        if current is None or current["id"] != seg.group_id:
            if current is not None:
                cues.append(current)
            current = {
                "id": seg.group_id,
                "label": seg.group_label,
                "start": round(seg_start, 3),
                "end": round(seg_audio_end + min(0.25, pad), 3),
            }
        else:
            current["end"] = round(seg_audio_end + min(0.25, pad), 3)

        cursor = seg_slot_end

    if current is not None:
        cues.append(current)

    return cues, round(cursor, 3)


def get_installed_mac_voices() -> set[str]:
    try:
        out = subprocess.check_output(["say", "-v", "?"], text=True)
    except (FileNotFoundError, subprocess.CalledProcessError):
        return set()
    voices = set()
    for line in out.splitlines():
        parts = line.split()
        if parts:
            voices.add(parts[0])
    return voices


def pick_mac_voice(tag: str, installed: set[str]) -> str | None:
    for candidate in MAC_SAY_CANDIDATES.get(tag, ["Samantha", "Daniel"]):
        if candidate in installed:
            return candidate
    return None


def generate_with_mac_say(
    block: AudioBlock,
    out_dir: Path,
    rate: int,
) -> tuple[Path, dict]:
    installed = get_installed_mac_voices()
    has_ffmpeg = shutil.which("ffmpeg") is not None

    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        part_files: list[Path] = []
        durations: list[float] = []
        for idx, seg in enumerate(block.segments, start=1):
            voice = pick_mac_voice(seg.voice_tag, installed)
            part_file = tmp_path / f"{idx:04d}.aiff"
            seg_rate = max(145, rate) if seg.voice_tag == "ZH" else rate
            cmd = ["say", "-r", str(seg_rate), "-o", str(part_file)]
            if voice:
                cmd.extend(["-v", voice])
            cmd.append(f"{seg.text} [[slnc {seg.pause_ms}]]")
            subprocess.run(cmd, check=True)
            if not part_file.exists() or part_file.stat().st_size <= 4096:
                raise RuntimeError(
                    f"macOS `say` produced an empty audio file for voice={voice!r}. "
                    "Ensure the voice is installed and speechsynthesisd is accessible."
                )
            part_files.append(part_file)
            durations.append(probe_duration(part_file))

        out_file = out_dir / f"{block.clip_name}.mp3"
        if has_ffmpeg:
            inputs: list[str] = []
            filter_parts: list[str] = []
            for i, p in enumerate(part_files):
                inputs.extend(["-i", str(p)])
                filter_parts.append(f"[{i}:a]aresample=24000,aformat=channel_layouts=mono[a{i}]")
            concat_inputs = "".join(f"[a{i}]" for i in range(len(part_files)))
            filter_complex = ";".join(filter_parts) + f";{concat_inputs}concat=n={len(part_files)}:v=0:a=1[out]"
            subprocess.run(
                [
                    "ffmpeg",
                    "-y",
                    *inputs,
                    "-filter_complex",
                    filter_complex,
                    "-map",
                    "[out]",
                    "-c:a",
                    "libmp3lame",
                    "-q:a",
                    "3",
                    str(out_file),
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=True,
            )
            cues, total_dur = build_group_cues(block.segments, durations, include_padding=False)
            meta = {"file": out_file.name, "kind": block.kind, "duration": total_dur, "cues": cues}
            return out_file, meta

        raise RuntimeError("ffmpeg is required when using --engine say to merge into MP3.")


async def generate_with_edge_tts(
    block: AudioBlock,
    out_dir: Path,
    rate_pct: str,
) -> tuple[Path, dict]:
    import edge_tts  # type: ignore

    out_file = out_dir / f"{block.clip_name}.mp3"
    sem = asyncio.Semaphore(4)

    async def fetch_chunk(idx: int, seg: Segment, tmp_path: Path) -> Path:
        voice = EDGE_VOICES.get(seg.voice_tag, EDGE_VOICES["US_F"])
        seg_rate = "+0%" if seg.voice_tag == "ZH" else rate_pct
        chunk = tmp_path / f"{idx:04d}.mp3"
        async with sem:
            for attempt in range(3):
                try:
                    communicate = edge_tts.Communicate(seg.text, voice=voice, rate=seg_rate)
                    await communicate.save(str(chunk))
                    if chunk.exists() and chunk.stat().st_size > 256:
                        return chunk
                except Exception:
                    if attempt == 2:
                        raise
                    await asyncio.sleep(1.0 * (attempt + 1))
        raise RuntimeError(f"edge-tts failed to generate audio for segment {idx}: {seg.text!r}")

    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        tasks = [fetch_chunk(idx, seg, tmp_path) for idx, seg in enumerate(block.segments, start=1)]
        chunks = list(await asyncio.gather(*tasks))
        durations = [probe_duration(p) for p in chunks]

        has_ffmpeg = shutil.which("ffmpeg") is not None
        if has_ffmpeg:
            inputs: list[str] = []
            filter_parts: list[str] = []
            for i, (p, seg) in enumerate(zip(chunks, block.segments)):
                pad_sec = seg.pause_ms / 1000.0
                inputs.extend(["-i", str(p)])
                filter_parts.append(
                    f"[{i}:a]aresample=24000,aformat=channel_layouts=mono,apad=pad_dur={pad_sec:.2f}[a{i}]"
                )
            concat_inputs = "".join(f"[a{i}]" for i in range(len(chunks)))
            filter_complex = ";".join(filter_parts) + f";{concat_inputs}concat=n={len(chunks)}:v=0:a=1[out]"
            subprocess.run(
                [
                    "ffmpeg",
                    "-y",
                    *inputs,
                    "-filter_complex",
                    filter_complex,
                    "-map",
                    "[out]",
                    "-c:a",
                    "libmp3lame",
                    "-q:a",
                    "3",
                    str(out_file),
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=True,
            )
            cues, total_dur = build_group_cues(block.segments, durations, include_padding=True)
        else:
            with out_file.open("wb") as merged:
                for p in chunks:
                    merged.write(p.read_bytes())
            cues, total_dur = build_group_cues(block.segments, durations, include_padding=False)

    meta = {"file": out_file.name, "kind": block.kind, "duration": total_dur, "cues": cues}
    return out_file, meta


def save_timestamps(out_dir: Path, new_entries: dict[str, dict]) -> Path:
    ts_path = out_dir / "timestamps.json"
    existing: dict[str, dict] = {}
    if ts_path.exists():
        try:
            existing = json.loads(ts_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            existing = {}
    existing.update(new_entries)
    ts_path.write_text(json.dumps(existing, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return ts_path


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate TOEIC listening & vocab audio + timestamps.")
    parser.add_argument("markdown_file", type=Path, help="Markdown file with AUDIO_START or VOCAB_AUDIO_START blocks.")
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=None,
        help="Base output directory (default: <repo>/docs/audio, creates <out-dir>/<parent_folder>/).",
    )
    parser.add_argument(
        "--engine",
        choices=["edge-tts", "say"],
        default="edge-tts",
        help="TTS engine (default: edge-tts neural voices for both macOS & Windows).",
    )
    parser.add_argument(
        "--rate",
        type=int,
        default=155,
        help="Speech rate for macOS `say` in words per minute (default: 155).",
    )
    parser.add_argument(
        "--edge-rate",
        default="-8%",
        help="Speech rate adjustment for edge-tts (default: -8%%).",
    )
    args = parser.parse_args()

    md_path: Path = args.markdown_file
    if not md_path.exists():
        print(f"Error: file not found: {md_path}", file=sys.stderr)
        return 1

    blocks = parse_audio_blocks(md_path)
    if not blocks:
        print(f"No AUDIO_START or VOCAB_AUDIO_START blocks found in {md_path}", file=sys.stderr)
        return 1

    repo_root = Path(__file__).resolve().parent.parent
    base_out = args.out_dir if args.out_dir is not None else (repo_root / "docs" / "audio")
    out_dir = base_out / md_path.parent.name
    out_dir.mkdir(parents=True, exist_ok=True)

    has_edge = importlib.util.find_spec("edge_tts") is not None
    engine = args.engine

    if engine == "edge-tts" and not has_edge:
        print(
            "Error: `edge-tts` is not installed in the current Python environment.\n"
            "Run with uv (recommended on macOS & Windows):\n"
            f"  uv run --with edge-tts python scripts/generate_audio.py {md_path}\n"
            "Or install via pip:\n"
            "  pip install edge-tts",
            file=sys.stderr,
        )
        return 1

    if engine == "say" and shutil.which("say") is None:
        print("Error: macOS `say` is only available on macOS. Use `--engine edge-tts` instead.", file=sys.stderr)
        return 1

    print(f"Using TTS engine: {engine} | Output directory: {out_dir}")
    ts_updates: dict[str, dict] = {}
    for block in blocks:
        if engine == "edge-tts":
            out_path, meta = asyncio.run(generate_with_edge_tts(block, out_dir, args.edge_rate))
        else:
            out_path, meta = generate_with_mac_say(block, out_dir, args.rate)
        ts_updates[block.clip_name] = meta
        print(
            f"  Generated: {out_path.name} ({len(block.segments)} segments, "
            f"{len(meta['cues'])} cues, {meta['duration']}s)"
        )

    ts_path = save_timestamps(out_dir, ts_updates)
    print(f"  Updated timestamps: {ts_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
