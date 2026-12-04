D = "window.__dbg"
for wid in ["usp", "glock", "deagle"]:
    await page.evaluate(f"{D}.equip('{wid}'); {D}.run(70)")
    await shot(f"fp_{wid}")
# 开火瞬间
await page.evaluate(f"{D}.equip('usp'); {D}.run(70); {D}.fireOnce(); {D}.run(1)")
await shot("fp_fire")
