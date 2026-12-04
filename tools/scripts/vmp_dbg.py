import json
D = "window.__dbg"
for i in range(80):
    if await page.evaluate("window.__ready===true"): break
    await page.wait_for_timeout(300)
# 手枪换弹中段：左手掌心 / 指尖 / 弹匣井在武器局部空间的坐标
await page.evaluate(f"{D}.equip('usp'); {D}.run(70)")
dur = await page.evaluate(f"{D}.player.active.def.reloadTime")
await page.evaluate(f"{D}.player.active.mag = 3; {D}.player.active.reserve = 30; {D}.player.active.reloadT = {D}.player.active.reloadDur = {dur}; {D}.run({int(0.3*dur*60)})")
r = await page.evaluate(f"""(() => {{
  const vm = {D}.vm, T = {D}.THREE;
  const g = (o, p) => {{ const v = new T.Vector3(); o.localToWorld(v.set(p[0], p[1], p[2])); vm.gunPivot.worldToLocal(v); return v.toArray().map(x => +x.toFixed(3)); }};
  const A = vm.model.anchors;
  const mag = vm.model.parts.mag;
  return {{
    clip: vm.clipName, clipT: +vm.clipT.toFixed(3), clipDur: +vm.clipDur.toFixed(3),
    C: {{ lMag: +vm._clipOut.lMag.toFixed(3), lBelt: +vm._clipOut.lBelt.toFixed(3), lRack: +vm._clipOut.lRack.toFixed(3), magOff: vm._clipOut.magOff.map(x=>+x.toFixed(3)), magVis: vm._clipOut.magVis }},
    anchors: {{ gripR: A.gripR.position.toArray().map(x=>+x.toFixed(3)), gripL: A.gripL.position.toArray().map(x=>+x.toFixed(3)), magwell: A.magwell.position.toArray().map(x=>+x.toFixed(3)) }},
    magPos: mag.position.toArray().map(x=>+x.toFixed(3)),
    L: {{ palm: g(vm.armL.wrist,[0,0.05,0]), wrist: g(vm.armL.wrist,[0,0,0]), tip: g(vm.armL.fingers.middle.j3,[0,0.02,0]) }},
  }};
}})()""")
print(json.dumps(r, indent=1))
