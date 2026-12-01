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
    --loop      循环次数（0 = 无限循环，默认 0；单次播放后停在末帧用 1）
    --fps       强制按该帧率重排每帧时长（源素材缺少帧时长时使用，如 30）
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


def convert(
    source: Path,
    target: Path,
    quality: int,
    lossless: bool,
    alpha_quality: int,
    loop: int = 0,
    fps: int = 0,
) -> dict:
    """执行转换并返回体积统计"""
    target.parent.mkdir(parents=True, exist_ok=True)
    with Image.open(source) as image:
        is_animation = bool(getattr(image, "is_animated", False)) and image.n_frames > 1

    if is_animation:
        frames, durations = load_animation(source)
        if fps > 0:
            # 源素材若缺少每帧时长（WebP 的 ANMF 里 duration=0），浏览器会按 100ms/帧兜底播放，
            # 明显慢于原始 30fps 动画；这里按指定帧率统一重排，避免动作被拉长。
            durations = [max(10, round(1000 / fps))] * len(frames)
        frames[0].save(
            target,
            format="WEBP",
            save_all=True,
            append_images=frames[1:],
            duration=durations,
            loop=loop,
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
    parser.add_argument(
        "--loop",
        type=int,
        default=0,
        help="循环次数：0 = 无限循环（默认），1 = 只播一次并停在末帧（单次片段用）",
    )
    parser.add_argument(
        "--fps",
        type=int,
        default=0,
        help="强制按该帧率重排每帧时长（源素材缺帧时长时使用，例如 30）",
    )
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
        max(0, min(65535, args.loop)),
        max(0, min(120, args.fps)),
    )
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))