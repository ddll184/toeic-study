#!/usr/bin/env python3
"""
TOEIC Multi-Accent Listening & Bilingual Vocab Audio Generator
--------------------------------------------------------------
Generates local `.mp3` clips in `audio_cache/` from Markdown study files:

1. Listening script blocks:
   `<!-- AUDIO_START: clip_name --> ... <!-- AUDIO_END -->`
   Lines tagged with [US_M], [US_F], [UK_M], [UK_F], [AU_M], [AU_F], [CA_M], [CA_F], [ZH]

2. Commute Vocabulary Audio blocks (EN US -> EN UK -> ZH meaning -> EN phrase):
   `<!-- VOCAB_AUDIO_START: clip_name --> ... <!-- VOCAB_AUDIO_END -->`
   Each line format: `word | zh_meaning | example_phrase`

Supports:
  - `edge-tts` (optional neural voices: `pip install edge-tts`)
  - macOS built-in `say` + `ffmpeg` (zero Python dependencies, works offline)

Usage (macOS & Windows):
  uv run --with edge-tts python scripts/generate_audio.py practice/weeks/week-01/vocab-and-grammar.md
  uv run --with edge-tts python scripts/generate_audio.py practice/weeks/week-01/reading-listening.md

  # Without uv (after `pip install edge-tts`):
  python scripts/generate_audio.py practice/weeks/week-01/vocab-and-grammar.md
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

# Only natural-sounding macOS voices (avoid robotic novelty voices like Fred/Ralph)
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


def parse_audio_blocks(md_path: Path) -> list[tuple[str, list[tuple[str, str, int]]]]:
    """
    Extract both AUDIO_START and VOCAB_AUDIO_START blocks from Markdown.
    Returns list of (clip_name, [(voice_tag, text, pause_ms), ...]).
    """
    content = md_path.read_text(encoding="utf-8")
    blocks: list[tuple[str, list[tuple[str, str, int]]]] = []

    # 1. Standard listening script blocks
    audio_pattern = re.compile(
        r"<!--\s*AUDIO_START:\s*([A-Za-z0-9_\-]+)\s*-->(.*?)<!--\s*AUDIO_END\s*-->",
        re.DOTALL,
    )
    line_pattern = re.compile(r"^(?:\d+\.\s*)?\[([A-Z]{2}(?:_[MF])?)\]\s*(.+)$")

    for match in audio_pattern.finditer(content):
        clip_name = match.group(1).strip()
        body = match.group(2)
        utterances: list[tuple[str, str, int]] = []
        for raw_line in body.splitlines():
            line = raw_line.strip()
            if not line:
                continue
            m = line_pattern.match(line)
            if m:
                utterances.append((m.group(1), m.group(2).strip(), 900))
            else:
                utterances.append(("US_F", line, 900))
        if utterances:
            blocks.append((clip_name, utterances))

    # 2. Commute vocabulary drill blocks: `word | zh_meaning | example_phrase`
    vocab_pattern = re.compile(
        r"<!--\s*VOCAB_AUDIO_START:\s*([A-Za-z0-9_\-]+)\s*-->(.*?)<!--\s*VOCAB_AUDIO_END\s*-->",
        re.DOTALL,
    )
    for match in vocab_pattern.finditer(content):
        clip_name = match.group(1).strip()
        body = match.group(2)
        utterances = []
        for raw_line in body.splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "|" not in line:
                continue
            parts = [p.strip() for p in line.split("|")]
            word = parts[0]
            zh_meaning = parts[1] if len(parts) > 1 else ""
            phrase = parts[2] if len(parts) > 2 else ""
            # US pronunciation -> UK pronunciation -> ZH meaning -> US phrase
            utterances.append(("US_F", word, 650))
            utterances.append(("UK_M", word, 600))
            if zh_meaning:
                utterances.append(("ZH", zh_meaning, 500))
            if phrase:
                utterances.append(("US_F", phrase, 1200))
            else:
                utterances.append(("US_F", word, 1100))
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
    for candidate in MAC_SAY_CANDIDATES.get(tag, ["Samantha", "Daniel"]):
        if candidate in installed:
            return candidate
    return None


def generate_with_mac_say(
    clip_name: str,
    utterances: list[tuple[str, str, int]],
    out_dir: Path,
    rate: int,
) -> Path:
    installed = get_installed_mac_voices()
    has_ffmpeg = shutil.which("ffmpeg") is not None

    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        part_files: list[Path] = []
        for idx, (tag, text, pause_ms) in enumerate(utterances, start=1):
            voice = pick_mac_voice(tag, installed)
            part_file = tmp_path / f"{idx:04d}.aiff"
            # Slightly slower for Chinese meaning clarity if needed
            seg_rate = max(145, rate) if tag == "ZH" else rate
            cmd = ["say", "-r", str(seg_rate), "-o", str(part_file)]
            if voice:
                cmd.extend(["-v", voice])
            cmd.append(f"{text} [[slnc {pause_ms}]]")
            subprocess.run(cmd, check=True)
            if not part_file.exists() or part_file.stat().st_size <= 4096:
                raise RuntimeError(
                    f"macOS `say` produced an empty audio file for voice={voice!r}. "
                    "Ensure the voice is installed and speechsynthesisd is accessible."
                )
            part_files.append(part_file)

        if has_ffmpeg:
            out_file = out_dir / f"{clip_name}.mp3"
            # Re-encode each AIFF to consistent 24kHz mono wav/mp3 via concat filter so sample-rate
            # differences between English and Chinese macOS voices merge seamlessly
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
                    "4",
                    str(out_file),
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=True,
            )
            return out_file

        clip_subdir = out_dir / clip_name
        clip_subdir.mkdir(parents=True, exist_ok=True)
        for idx, src in enumerate(part_files, start=1):
            dst = clip_subdir / f"{idx:03d}.m4a"
            subprocess.run(
                ["afconvert", "-f", "m4af", "-d", "aac", str(src), str(dst)],
                check=True,
            )
        return clip_subdir


async def generate_with_edge_tts(
    clip_name: str,
    utterances: list[tuple[str, str, int]],
    out_dir: Path,
    rate_pct: str,
) -> Path:
    import edge_tts  # type: ignore

    out_file = out_dir / f"{clip_name}.mp3"
    sem = asyncio.Semaphore(4)

    async def fetch_chunk(idx: int, tag: str, text: str, tmp_path: Path) -> Path:
        voice = EDGE_VOICES.get(tag, EDGE_VOICES["US_F"])
        seg_rate = "+0%" if tag == "ZH" else rate_pct
        chunk = tmp_path / f"{idx:04d}.mp3"
        async with sem:
            for attempt in range(3):
                try:
                    communicate = edge_tts.Communicate(text, voice=voice, rate=seg_rate)
                    await communicate.save(str(chunk))
                    if chunk.exists() and chunk.stat().st_size > 256:
                        return chunk
                except Exception:
                    if attempt == 2:
                        raise
                    await asyncio.sleep(1.0 * (attempt + 1))
        raise RuntimeError(f"edge-tts failed to generate audio for segment {idx}: {text!r}")

    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        tasks = [
            fetch_chunk(idx, tag, text, tmp_path)
            for idx, (tag, text, _pause_ms) in enumerate(utterances, start=1)
        ]
        chunks = list(await asyncio.gather(*tasks))

        if shutil.which("ffmpeg"):
            inputs: list[str] = []
            filter_parts: list[str] = []
            for i, (p, (_tag, _text, pause_ms)) in enumerate(zip(chunks, utterances)):
                pad_sec = pause_ms / 1000.0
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
        else:
            with out_file.open("wb") as merged:
                for p in chunks:
                    merged.write(p.read_bytes())
    return out_file


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate TOEIC listening & vocab audio from Markdown.")
    parser.add_argument("markdown_file", type=Path, help="Markdown file with AUDIO_START or VOCAB_AUDIO_START blocks.")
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
        help="Speech rate for macOS `say` in words per minute (default: 155, friendly for Stage 1).",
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
    out_dir = repo_root / "audio_cache" / md_path.parent.name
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
    for clip_name, utterances in blocks:
        if engine == "edge-tts":
            out_path = asyncio.run(generate_with_edge_tts(clip_name, utterances, out_dir, args.edge_rate))
        else:
            out_path = generate_with_mac_say(clip_name, utterances, out_dir, args.rate)
        print(f"  Generated: {out_path} ({len(utterances)} segments)")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
