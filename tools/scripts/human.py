# humanoid 外观验收：全身四视图 / 跑步 6 帧 / 下蹲 / 头部特写 / 手部特写
import json

async def ev(js):
    return await page.evaluate(js)

async def snap(name, settle=30):
    await ev(f"__dbg.settle({settle})")
    await ev("__dbg.present()")
    await shot(name)

await ev("__dbg.freeze(true)")
await page.wait_for_timeout(300)
print("[tris]", await ev("__dbg.tris()"))
print("[info]", json.dumps(await ev("__dbg.info()"), ensure_ascii=False))

# 站姿四视图（CT / T）
for nm, who in (("ct", "CT1000"), ("t", "T3")):
    await ev(f"__dbg.show(['{who}'])")
    await ev(f"__dbg.pose('{who}', {{}})")
    for tag, ang in (("front", 0), ("side", 90), ("back", 180), ("q34", 35)):
        await ev(f"__dbg.orbit('{who}', {ang}, 4.6, 0.92, 32)")
        await snap(f"stand_{nm}_{tag}", 40)

# 阵容：CT×2 + T×3
await ev("__dbg.show(null)")
for nm in ("CT1000", "CT1074", "T3", "T2", "T1"):
    await ev(f"__dbg.pose('{nm}', {{}})")
await ev("__dbg.cam(0.9, 1.5, -6.2, 0.9, 0.92, 0, 32)")
await snap("lineup", 40)

# 跑步：手动推进 stepPhase 拍 6 帧
for nm, who, ang in (("ct", "CT1000", 60), ("t", "T2", 90)):
    await ev(f"__dbg.show(['{who}'])")
    await ev(f"__dbg.pose('{who}', {{moveBlend:1, speed2D:4.9}})")
    await ev(f"__dbg.orbit('{who}', {ang}, 4.6, 0.92, 32)")
    for k in range(6):
        await ev(f"__dbg.pose('{who}', {{moveBlend:1, speed2D:4.9, stepPhase:{k * 3.14159265 / 3}}})")
        await snap(f"run_{nm}_{k}", 12)

# 下蹲
for nm, who in (("ct", "CT1000"), ("t", "T3")):
    await ev(f"__dbg.show(['{who}'])")
    await ev(f"__dbg.pose('{who}', {{crouch:1}})")
    await ev(f"__dbg.orbit('{who}', 35, 4.2, 0.72, 32)")
    await snap(f"crouch_{nm}", 40)
    await ev(f"__dbg.orbit('{who}', 90, 4.2, 0.72, 32)")
    await snap(f"crouch_{nm}_side", 10)

# 头部特写
for nm, who in (("ct", "CT1000"), ("t0", "T3"), ("t1", "T2"), ("t2", "T1")):
    await ev(f"__dbg.show(['{who}'])")
    await ev(f"__dbg.pose('{who}', {{}})")
    await ev(f"__dbg.focus('{who}', 'head', 1.15, 30, 22, 0.06)")
    await snap(f"head_{nm}", 40)
    await ev(f"__dbg.focus('{who}', 'head', 1.15, 30, 90, 0.06)")
    await snap(f"head_{nm}_side", 10)

# 手部特写
for nm, who in (("ct", "CT1000"), ("t", "T3")):
    await ev(f"__dbg.show(['{who}'])")
    await ev(f"__dbg.pose('{who}', {{}})")
    await ev(f"__dbg.focus('{who}', 'handR', 0.75, 30, 35, -0.05)")
    await snap(f"hand_{nm}_R", 40)
    await ev(f"__dbg.focus('{who}', 'handL', 0.75, 30, -40, -0.05)")
    await snap(f"hand_{nm}_L", 10)

print("[tris]", await ev("__dbg.tris()"))
