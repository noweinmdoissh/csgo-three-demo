import json
for i in range(80):
    if await page.evaluate("window.__ready===true"): break
    await page.wait_for_timeout(300)
for wid in ["ak", "m4", "awp", "usp", "deagle", "knife", "he", "c4"]:
    info = await page.evaluate(f"window.__dbg.side('{wid}')")
    await page.wait_for_timeout(120)
    await shot(f"side_{wid}")
    print(wid, json.dumps(info))
