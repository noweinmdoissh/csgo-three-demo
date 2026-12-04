D = "window.__dbg"
for i in range(80):
    if await page.evaluate("window.__ready===true"): break
    await page.wait_for_timeout(300)
for wid in ["ak", "m4", "awp", "usp", "glock", "deagle", "knife", "he"]:
    await page.evaluate(f"{D}.equip('{wid}'); {D}.run(70)")
    await shot(f"fp_{wid}")
await page.evaluate(f"{D}.equip('ak'); {D}.run(70)")
for name, args in [("akL", "(-0.7, -0.1, -0.5, 0.1, -0.1, -0.6, 30)"), ("akT", "(0.1, 0.5, -0.42, 0.1, -0.1, -0.42, 28)"), ("akF", "(0.1, -0.3, -1.1, 0.1, -0.1, -0.5, 30)")]:
    await page.evaluate(f"{D}.ext{args}"); await page.wait_for_timeout(120); await shot("ext_" + name)
