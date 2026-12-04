#!/usr/bin/env python3
"""无头 WebGL 截图工具（软件渲染 SwiftShader，慢但能用）。

单张:
  python3 tools/shot.py ""http://127.0.0.1:8765/tools/mapdebug.html"?debug=1" --out shots/a.png
      [--w 1280 --h 720] [--wait 1500] [--wait-for "window.__ready===true"]
      [--eval "js 表达式"] [--eval-file f.js] [--timeout 60]
      [--sheet shots/sheet.png --cols 3]   # 把本次会话所有截图拼成一张联系表

脚本模式（一次浏览器会话里拍多张）:
  python3 tools/shot.py URL --script tools/scripts/foo.py
  脚本是一段 Python 函数体，可用变量: page(Playwright Page)、shot(name, clip=None)、
  ctx(dict: url, w, h)。每张存到 --outdir(默认 shots)/<name>.png。
  脚本里用 await page.evaluate(...) 驱动页面；window.__dbg 调试钩子由页面自己提供。

控制台 error / pageerror 会打印到 stdout（返回码 0 仍会输出），排查先看这些。
"""
import argparse
import asyncio
import os
import sys
import textwrap
import time

CHROME_ARGS = [
    "--no-sandbox",
    "--use-gl=angle",
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
    "--ignore-gpu-blocklist",
    "--disable-dev-shm-usage",
    "--autoplay-policy=no-user-gesture-required",
    "--mute-audio",
]


async def run(args):
    from playwright.async_api import async_playwright

    outdir = os.path.abspath(args.outdir)
    os.makedirs(outdir, exist_ok=True)
    shots = []
    logs = []
    t0 = time.time()

    async with async_playwright() as p:
        browser = await p.chromium.launch(
            headless=True, args=CHROME_ARGS, channel=args.channel or None
        )
        ctx = await browser.new_context(
            viewport={"width": args.w, "height": args.h},
            device_scale_factor=args.dsf,
        )
        page = await ctx.new_page()

        def on_console(msg):
            t = msg.type
            if t in ("error", "warning"):
                logs.append(f"[console.{t}] {msg.text}")

        page.on("console", on_console)
        page.on("pageerror", lambda e: logs.append(f"[pageerror] {e}"))
        page.on("requestfailed", lambda r: logs.append(f"[requestfailed] {r.url} {r.failure}"))

        async def shot(name, clip=None):
            path = name if os.path.isabs(name) else os.path.join(outdir, f"{name}.png")
            await page.screenshot(path=path, clip=clip)
            shots.append(path)
            print(f"[shot] {path}", flush=True)
            return path

        await page.goto(args.url, wait_until="load", timeout=args.timeout * 1000)
        ctxd = {"url": args.url, "w": args.w, "h": args.h}

        if args.script:
            body = open(args.script, encoding="utf-8").read()
            src = "async def __run(page, shot, ctx):\n" + textwrap.indent(body, "    ")
            ns = {}
            exec(compile(src, args.script, "exec"), ns)
            await asyncio.wait_for(ns["__run"](page, shot, ctxd), timeout=args.timeout)
        else:
            if args.wait_for:
                try:
                    await page.wait_for_function(args.wait_for, timeout=args.timeout * 1000)
                except Exception as e:
                    logs.append(f"[wait-for timeout] {args.wait_for}: {e!r}"[:300])
            if args.eval_file:
                await page.evaluate(open(args.eval_file, encoding="utf-8").read())
            if args.eval:
                r = await page.evaluate(args.eval)
                if r is not None:
                    print(f"[eval] {r}")
            await page.wait_for_timeout(args.wait)
            await shot(args.out or "shot")

        await browser.close()

    if args.sheet and shots:
        make_sheet(shots, args.sheet, args.cols)
        print(f"[sheet] {args.sheet}")

    for line in logs[: args.max_logs]:
        print(line)
    print(f"[done] {len(shots)} shot(s), {len(logs)} log line(s), {time.time() - t0:.1f}s")
    return 0


def make_sheet(paths, out, cols=3, cell_w=640, pad=6, label_h=20):
    from PIL import Image, ImageDraw

    ims = []
    for p in paths:
        try:
            im = Image.open(p).convert("RGB")
        except Exception:
            continue
        h = int(im.height * cell_w / im.width)
        ims.append((os.path.basename(p), im.resize((cell_w, h), Image.LANCZOS)))
    if not ims:
        return
    cols = max(1, min(cols, len(ims)))
    rows = (len(ims) + cols - 1) // cols
    cell_h = max(im.height for _, im in ims) + label_h
    W = cols * cell_w + (cols + 1) * pad
    H = rows * cell_h + (rows + 1) * pad
    sheet = Image.new("RGB", (W, H), (24, 24, 28))
    d = ImageDraw.Draw(sheet)
    for i, (name, im) in enumerate(ims):
        x = pad + (i % cols) * (cell_w + pad)
        y = pad + (i // cols) * (cell_h + pad)
        d.text((x + 2, y + 3), name, fill=(220, 220, 220))
        sheet.paste(im, (x, y + label_h))
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    sheet.save(out)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("url")
    ap.add_argument("--out", default=None, help="单张截图路径（默认 shots/shot.png）")
    ap.add_argument("--outdir", default="shots")
    ap.add_argument("--script", default=None)
    ap.add_argument("--w", type=int, default=1280)
    ap.add_argument("--h", type=int, default=720)
    ap.add_argument("--dsf", type=float, default=1.0)
    ap.add_argument("--wait", type=int, default=1500, help="截图前等待毫秒")
    ap.add_argument("--wait-for", default=None, help="等待该 JS 表达式为真")
    ap.add_argument("--eval", default=None)
    ap.add_argument("--eval-file", default=None)
    ap.add_argument("--timeout", type=int, default=90)
    ap.add_argument("--sheet", default=None)
    ap.add_argument("--cols", type=int, default=3)
    ap.add_argument("--channel", default=None, help="chrome | 空(playwright chromium)")
    ap.add_argument("--max-logs", type=int, default=40)
    args = ap.parse_args()
    try:
        return asyncio.run(run(args))
    except Exception as e:  # noqa: BLE001
        print(f"[fatal] {type(e).__name__}: {e}")
        for line in []:
            print(line)
        return 2


if __name__ == "__main__":
    sys.exit(main())
