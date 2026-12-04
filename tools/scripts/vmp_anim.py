D = "window.__dbg"
for i in range(80):
    if await page.evaluate("window.__ready===true"): break
    await page.wait_for_timeout(300)
# AK 换弹：8 个阶段各截一帧
await page.evaluate(f"{D}.equip('ak'); {D}.run(70)")
dur = await page.evaluate(f"{D}.player.active.def.reloadTime")
await page.evaluate(f"{D}.player.active.mag = 5; {D}.player.active.reserve = 30; {D}.player.active.reloadT = {D}.player.active.reloadDur = {dur}; {D}.run(1)")
for i, u in enumerate([0.05, 0.14, 0.22, 0.34, 0.5, 0.6, 0.78, 0.92]):
    n = max(1, int(round((u * dur - (await page.evaluate(f"{D}.vm.clipT"))) * 60)))
    await page.evaluate(f"{D}.run({n})")
    await shot(f"ak_reload_{i}")
# 拉机柄特写
await page.evaluate(f"{D}.equip('ak'); {D}.run(70)")
dur = await page.evaluate(f"{D}.player.active.def.reloadTime")
await page.evaluate(f"{D}.player.active.mag = 5; {D}.player.active.reserve = 30; {D}.player.active.reloadT = {D}.player.active.reloadDur = {dur}; {D}.run(1)")
await page.evaluate(f"{D}.run({int(0.79 * dur * 60)})")
await page.evaluate(f"{D}.ext(0.45, 0.05, -0.3, 0.1, -0.08, -0.42, 24)"); await page.wait_for_timeout(120); await shot("ak_rack_close")
# 手枪换弹
await page.evaluate(f"{D}.equip('usp'); {D}.run(70)")
dur = await page.evaluate(f"{D}.player.active.def.reloadTime")
await page.evaluate(f"{D}.player.active.mag = 3; {D}.player.active.reserve = 30; {D}.player.active.reloadT = {D}.player.active.reloadDur = {dur}; {D}.run(1)")
for i, u in enumerate([0.1, 0.2, 0.4, 0.58, 0.68, 0.82]):
    n = max(1, int(round((u * dur - (await page.evaluate(f"{D}.vm.clipT"))) * 60)))
    await page.evaluate(f"{D}.run({n})")
    await shot(f"usp_reload_{i}")
# 开火后坐 / 检视
await page.evaluate(f"{D}.equip('ak'); {D}.run(70)")
await page.evaluate(f"{D}.fireOnce(); {D}.run(2)"); await shot("ak_fire")
await page.evaluate(f"{D}.run(40); {D}.vm.inspect(); {D}.run(60)"); await shot("ak_inspect")
