#!/usr/bin/env python3
"""
TOEIC Multi-Accent Audio Generator
----------------------------------
Parses `<!-- AUDIO_START: clip_name --> ... <!-- AUDIO_END -->` blocks from any
Markdown practice file and generates local audio clips in `audio_cache/`.

Supports:
  1. `edge-tts` (recommended if installed: `pip install edge-tts`, realistic US/UK/AU/CA neural voices)
  2. macOS built-in `say` (zero dependencies, works offline out of the box)

Usage:
  python3 scripts/generate_audio.py practice/weeks/week-01/reading-listening.md
  python3 scripts/generate_audio.py practice/weeks/week-01/reading-listening.md --engine say
  python3 scripts/generate_audio.py practice/weeks/week-01/reading-listening.md --rate 170
"""

import argparse
import asyncio
import importlib.util
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

# Voice mappings for TOEIC's four official accent regions (US, UK, AU, CA)
EDGE_VOICES = {
    "US_M": "en-US-GuyNeural",
    "US_F": "en-US-JennyNeural",
    "UK_M": "en-GB-RyanNeural",
    "UK_F": "en-GB-SoniaNeural",
    "AU_M": "en-AU-WilliamNeural",
    "AU_F": "en-AU-NatashaNeural",
    "CA_M": "en-CA-LiamNeural",
    "CA_F": "en-CA-ClaraNeural",
}

MAC_SAY_CANDIDATES = {
    "US_M": ["Alex", "Daniel", "Fred", "Samantha"],
    "US_F": ["Samantha", "Victoria", "Ava", "Alex"],
    "UK_M": ["Daniel", "Oliver", "Arthur", "Alex"],
    "UK_F": ["Serena", "Kate", "Martha", "Samantha"],
    "AU_M": ["Lee", "Gordon", "Daniel", "Alex"],
    "AU_F": ["Karen", "Matilda", "Samantha"],
    "CA_M": ["Alex", "Daniel", "Samantha"],
    "CA_F": ["Samantha", "Victoria", "Karen"],
}


def parse_audio_blocks(md_path: Path) -> list[tuple[str, list[tuple[str, str]]]]:
    """Extract named audio blocks and (voice_tag, text) lines from a Markdown file."""
    content = md_path.read_text(encoding="utf-8")
    block_pattern = re.compile(
        r"<!--\s*AUDIO_START:\s*([A-Za-z0-9_\-]+)\s*-->(.*?)<!--\s*AUDIO_END\s*-->",
        re.DOTALL,
    )
    line_pattern = re.compile(r"^(?:\d+\.\s*)?\[([A-Z]{2}_[MF])\]\s*(.+)$")

    blocks: list[tuple[str, list[tuple[str, str]]]] = []
    for match in block_pattern.finditer(content):
        clip_name = match.group(1).strip()
        body = match.group(2)
        utterances: list[tuple[str, str]] = []
        for raw_line in body.splitlines():
            line = raw_line.strip()
            if not line:
                continue
            m = line_pattern.match(line)
            if m:
                utterances.append((m.group(1), m.group(2).strip()))
            else:
                utterances.append(("US_F", line))
        if utterances:
            blocks.append((clip_name, utterances))
    return blocks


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
    for candidate in MAC_SAY_CANDIDATES.get(tag, ["Samantha", "Alex"]):
        if candidate in installed:
            return candidate
    return None


def generate_with_mac_say(
    clip_name: str,
    utterances: list[tuple[str, str]],
    out_dir: Path,
    rate: int,
) -> Path:
    installed = get_installed_mac_voices()
    has_ffmpeg = shutil.which("ffmpeg") is not None

    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        part_files: list[Path] = []
        for idx, (tag, text) in enumerate(utterances, start=1):
            voice = pick_mac_voice(tag, installed)
            part_file = tmp_path / f"{idx:03d}.aiff"
            cmd = ["say", "-r", str(rate), "-o", str(part_file)]
            if voice:
                cmd.extend(["-v", voice])
            # Add a slight natural pause after each line
            cmd.append(f"{text} [[slnc 900]]")
            subprocess.run(cmd, check=True)
            part_files.append(part_file)

        if has_ffmpeg:
            out_file = out_dir / f"{clip_name}.mp3"
            concat_list = tmp_path / "list.txt"
            concat_list.write_text(
                "\n".join(f"file '{p.as_posix()}'" for p in part_files),
                encoding="utf-8",
            )
            subprocess.run(
                [
                    "ffmpeg",
                    "-y",
                    "-f",
                    "concat",
                    "-safe",
                    "0",
                    "-i",
                    str(concat_list),
                    "-c:a",
                    "libmp3lame",
                    "-q:a",
                    "4",
                    str(out_file),
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=True,
            )
            return out_file

        # Fallback without ffmpeg: save per-utterance or merged via afconvert/single say
        if len(part_files) == 1:
            out_file = out_dir / f"{clip_name}.m4a"
            subprocess.run(
                ["afconvert", "-f", "m4af", "-d", "aac", str(part_files[0]), str(out_file)],
                check=True,
            )
            return out_file

        clip_subdir = out_dir / clip_name
        clip_subdir.mkdir(parents=True, exist_ok=True)
        for idx, src in enumerate(part_files, start=1):
            dst = clip_subdir / f"{idx:02d}.m4a"
            subprocess.run(
                ["afconvert", "-f", "m4af", "-d", "aac", str(src), str(dst)],
                check=True,
            )
        return clip_subdir


async def generate_with_edge_tts(
    clip_name: str,
    utterances: list[tuple[str, str]],
    out_dir: Path,
    rate_pct: str,
) -> Path:
    import edge_tts  # type: ignore

    out_file = out_dir / f"{clip_name}.mp3"
    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        chunks: list[Path] = []
        for idx, (tag, text) in enumerate(utterances, start=1):
            voice = EDGE_VOICES.get(tag, EDGE_VOICES["US_F"])
            chunk = tmp_path / f"{idx:03d}.mp3"
            communicate = edge_tts.Communicate(text, voice=voice, rate=rate_pct)
            await communicate.save(str(chunk))
            chunks.append(chunk)

        # MP3 frames can be cleanly concatenated or muxed with ffmpeg if present
        if shutil.which("ffmpeg"):
            concat_list = tmp_path / "list.txt"
            concat_list.write_text(
                "\n".join(f"file '{p.as_posix()}'" for p in chunks),
                encoding="utf-8",
            )
            subprocess.run(
                [
                    "ffmpeg",
                    "-y",
                    "-f",
                    "concat",
                    "-safe",
                    "0",
                    "-i",
                    str(concat_list),
                    "-c",
                    "copy",
                    str(out_file),
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=True,
            )
        else:
            with out_file.open("wb") as merged:
                for p in chunks:
                    merged.write(p.read_bytes())
    return out_file


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate TOEIC listening audio from Markdown scripts.")
    parser.add_argument("markdown_file", type=Path, help="Path to Markdown file containing AUDIO_START/END blocks.")
    parser.add_argument(
        "--engine",
        choices=["auto", "edge-tts", "say"],
        default="auto",
        help="TTS engine to use (default: auto, prefers edge-tts if installed, else macOS say).",
    )
    parser.add_argument(
        "--rate",
        type=int,
        default=165,
        help="Speech rate for macOS `say` in words per minute (default: 165, close to TOEIC pace).",
    )
    parser.add_argument(
        "--edge-rate",
        default="-5%",
        help="Speech rate adjustment for edge-tts, e.g. '-5%%' or '+0%%' (default: -5%%).",
    )
    args = parser.parse_args()

    md_path: Path = args.markdown_file
    if not md_path.exists():
        print(f"Error: file not found: {md_path}", file=sys.stderr)
        return 1

    blocks = parse_audio_blocks(md_path)
    if not blocks:
        print(f"No <!-- AUDIO_START: ... --> blocks found in {md_path}", file=sys.stderr)
        return 1

    repo_root = Path(__file__).resolve().parent.parent
    out_dir = repo_root / "audio_cache" / md_path.parent.name
    out_dir.mkdir(parents=True, exist_ok=True)

    has_edge = importlib.util.find_spec("edge_tts") is not None
    engine = args.engine
    if engine == "auto":
        engine = "edge-tts" if has_edge else "say"

    if engine == "say" and shutil.which("say") is None:
        print(
            "Error: macOS `say` not found and `edge-tts` is not installed.\n"
            "Install edge-tts via: pip install edge-tts",
            file=sys.stderr,
        )
        return 1

    print(f"Using TTS engine: {engine} | Output directory: {out_dir}")
    for clip_name, utterances in blocks:
        if engine == "edge-tts":
            out_path = asyncio.run(generate_with_edge_tts(clip_name, utterances, out_dir, args.edge_rate))
        else:
            out_path = generate_with_mac_say(clip_name, utterances, out_dir, args.rate)
        print(f"  Generated: {out_path} ({len(utterances)} lines)")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
