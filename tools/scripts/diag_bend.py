import json
D = "window.__dbg"
for i in range(80):
    if await page.evaluate("window.__ready===true"): break
    await page.wait_for_timeout(300)
js = """(() => {
  const d = __DBG__, vm = d.vm, T = d.THREE;
  const out = {};
  for (const wid of ['ak','m4','awp','usp','glock','deagle','knife','he','c4']) {
    d.equip(wid); d.run(70);
    const o = {};
    for (const [tag, arm] of [['R', vm.armR], ['L', vm.armL]]) {
      const w = new T.Vector3(), e = new T.Vector3();
      arm.wrist.getWorldPosition(w); arm.elbow.getWorldPosition(e);
      const fd = e.sub(w).normalize();
      const fy = new T.Vector3(0,1,0); arm.wrist.localToWorld(fy);
      const wo = new T.Vector3(); arm.wrist.getWorldPosition(wo);
      const fyd = fy.sub(wo).normalize();
      o[tag] = +(Math.acos(Math.max(-1,Math.min(1,fyd.dot(fd))))*180/Math.PI).toFixed(1);
    }
    out[wid] = o;
  }
  return out;
})()""".replace("__DBG__", D)
r = await page.evaluate(js)
print(f"{'武器':8s} {'右腕弯折':>9s} {'左腕弯折':>9s}   目标 20-35°")
for k, v in r.items():
    R, L = v['R'], v['L']
    flag = '' if (20<=R<=35 and 20<=L<=35) else '  ⚠'
    print(f"{k:8s} {R:8.1f}° {L:8.1f}°{flag}")
