D = "window.__dbg"
for i in range(80):
    if await page.evaluate("window.__ready===true"): break
    await page.wait_for_timeout(300)
# 图1/2/3：AK 侧视 + 左前臂特写 + 右手握把特写
await page.evaluate(f"{D}.equip('ak'); {D}.run(70)")
for name, args in [
    ("ak_side", "(-0.7, -0.1, -0.5, 0.1, -0.1, -0.55, 30)"),
    ("ak_lfore", "(-0.42, -0.06, -0.62, 0.02, -0.16, -0.6, 20)"),
    ("ak_rgrip", "(0.5, -0.14, -0.4, 0.1, -0.15, -0.4, 18)"),
]:
    await page.evaluate(f"{D}.ext{args}"); await page.wait_for_timeout(150); await shot("odd_" + name)
# 图4/5：手枪 / 刀 第一人称
for wid in ["usp", "knife"]:
    await page.evaluate(f"{D}.equip('{wid}'); {D}.run(70)")
    await shot(f"odd_fp_{wid}")
