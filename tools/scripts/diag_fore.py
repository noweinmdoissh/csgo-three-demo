import json
D = "window.__dbg"
for i in range(80):
    if await page.evaluate("window.__ready===true"): break
    await page.wait_for_timeout(300)
js = """(() => {
  const d = __DBG__, vm = d.vm, T = d.THREE, cam = vm.camera;
  cam.updateMatrixWorld(true);
  const out = {};
  for (const wid of ['ak','usp','knife','he']) {
    d.equip(wid); d.run(70);
    const o = {};
    for (const [tag, arm] of [['R', vm.armR], ['L', vm.armL]]) {
      const cs = (nd) => { const v = new T.Vector3(); nd.getWorldPosition(v); v.applyMatrix4(cam.matrixWorldInverse); return v; };
      const w = cs(arm.wrist), e = cs(arm.elbow);
      const fd = e.clone().sub(w).normalize();
      const tan27 = Math.tan(27*Math.PI/180);
      const inView = (p) => p.y > p.z*tan27 && Math.abs(p.x) < Math.abs(p.z)*tan27*16/9;
      o[tag] = { wrist: w.toArray().map(x=>+x.toFixed(3)), elbow: e.toArray().map(x=>+x.toFixed(3)),
                 foreDir: fd.toArray().map(x=>+x.toFixed(2)),
                 wristIn: inView(w), elbowIn: inView(e) };
    }
    out[wid] = o;
  }
  return out;
})()""".replace("__DBG__", D)
r = await page.evaluate(js)
for k, v in r.items():
    print(f"\n{k}:")
    for t in ('R','L'):
        a = v[t]
        print(f"  {t}: 腕{a['wrist']} 入画={a['wristIn']}  肘{a['elbow']} 入画={a['elbowIn']}  腕→肘{a['foreDir']}")
