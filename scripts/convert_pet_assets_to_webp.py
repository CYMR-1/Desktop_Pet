#!/usr/bin/env python
"""将宠物贴图（PNG / GIF）转换为 WebP，静态图与动图统一输出 `.webp`。

项目约定（见 AGENTS.md）：界面用图一律使用 WebP；GIF 动图转换为动态 WebP，
由 `<img>` 直接播放，避免 GIF 的大体积与逐帧解码开销。Tauri 打包必需的
应用/托盘图标（`src-tauri/icons/*.png|ico`）属于例外，不参与本脚本。

用法（Windows 使用项目虚拟环境）::

    .venv\\Scripts\\python.exe scripts\\convert_pet_assets_to_webp.py \
        src/assets/pets/hutao/idle.png src/assets/pets/hutao/idle.webp

    .venv\\Scripts\\python.exe scripts\\convert_pet_assets_to_webp.py \
        src/assets/pets/aemeath/walk.gif src/assets/pets/aemeath/walk.webp \
        --quality 85

可选参数：
    --quality   有损质量（0-100，默认 90）
    --lossless  静态图使用无损 WebP（体积更大，适合线条极细的素材）
    --alpha-quality 透明通道质量（0-100，默认 100）
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from PIL import Image, ImageSequence


def load_animation(path: Path) -> tuple[list[Image.Image], list[int]]:
    """读取动图全部帧（RGBA）与每帧时长（毫秒）"""
    frames: list[Image.Image] = []
    durations: list[int] = []
    with Image.open(path) as source:
        fallback = int(source.info.get("duration") or 60)
        for frame in ImageSequence.Iterator(source):
            frames.append(frame.convert("RGBA"))
            durations.append(max(10, int(frame.info.get("duration") or fallback)))
    return frames, durations


def convert(source: Path, target: Path, quality: int, lossless: bool, alpha_quality: int) -> dict:
    """执行转换并返回体积统计"""
    target.parent.mkdir(parents=True, exist_ok=True)
    with Image.open(source) as image:
        is_animation = bool(getattr(image, "is_animated", False)) and image.n_frames > 1

    if is_animation:
        frames, durations = load_animation(source)
        frames[0].save(
            target,
            format="WEBP",
            save_all=True,
            append_images=frames[1:],
            duration=durations,
            loop=0,
            quality=quality,
            method=6,
            alpha_quality=alpha_quality,
            lossless=lossless,
        )
        frame_count = len(frames)
    else:
        with Image.open(source) as image:
            image.convert("RGBA").save(
                target,
                format="WEBP",
                quality=quality,
                method=6,
                alpha_quality=alpha_quality,
                lossless=lossless,
            )
        frame_count = 1

    source_bytes = source.stat().st_size
    target_bytes = target.stat().st_size
    return {
        "source": str(source),
        "target": str(target),
        "frames": frame_count,
        "sourceBytes": source_bytes,
        "targetBytes": target_bytes,
        "savedPercent": round(100.0 * (1 - target_bytes / source_bytes), 1),
    }


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="将宠物 PNG / GIF 转换为 WebP")
    parser.add_argument("source", type=Path, help="输入文件（.png / .gif）")
    parser.add_argument("target", type=Path, help="输出 .webp 路径")
    parser.add_argument("--quality", type=int, default=90, help="有损质量 0-100（默认 90）")
    parser.add_argument("--lossless", action="store_true", help="使用无损 WebP（仅建议静态图）")
    parser.add_argument("--alpha-quality", type=int, default=100, help="透明通道质量 0-100")
    args = parser.parse_args(argv)

    if not args.source.is_file():
        print(f"输入文件不存在：{args.source}", file=sys.stderr)
        return 1
    if args.target.suffix.lower() != ".webp":
        print("输出文件必须以 .webp 结尾", file=sys.stderr)
        return 1

    result = convert(
        args.source,
        args.target,
        max(1, min(100, args.quality)),
        args.lossless,
        max(0, min(100, args.alpha_quality)),
    )
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))