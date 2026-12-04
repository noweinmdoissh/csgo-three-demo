D = "window.__dbg"
for i in range(80):
    if await page.evaluate("window.__ready===true"): break
    await page.wait_for_timeout(300)
for wid, us in [("ak", [0.72, 0.76, 0.8, 0.84, 0.9, 0.96]), ("usp", [0.76, 0.8, 0.84, 0.88, 0.93])]:
    await page.evaluate(f"{D}.equip('{wid}'); {D}.run(70)")
    dur = await page.evaluate(f"{D}.player.active.def.reloadTime")
    await page.evaluate(f"{D}.player.active.mag = 3; {D}.player.active.reserve = 30; {D}.player.active.reloadT = {D}.player.active.reloadDur = {dur}; {D}.run(1)")
    for i, u in enumerate(us):
        n = max(1, int(round((u * dur - (await page.evaluate(f"{D}.vm.clipT"))) * 60)))
        await page.evaluate(f"{D}.run({n})")
        await shot(f"{wid}_rack_{i}")
