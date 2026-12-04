import json
D = "window.__dbg"
for i in range(80):
    if await page.evaluate("window.__ready===true"): break
    await page.wait_for_timeout(300)
js = """(() => {
  const d = __DBG__, vm = d.vm, T = d.THREE;
  // 验证思路：给定武器局部的 n/t，算出相机空间的指尖方向 y，
  // 然后在垂直于 y 的平面内找"腕→肘"方向 u，使弯折 = bend，且肘在后下方外侧
  const gq = vm.gunPivot.quaternion;
  const out = {};
  for (const wid of ['knife','ak','usp']) {
    d.equip(wid); d.run(70);
    const F = wid === 'knife' ? vm._frame : vm._frame;
    const n = F.n.clone(), t = F.t.clone();
    const y = new T.Vector3().crossVectors(n, t).normalize();
    const yc = y.clone().applyQuaternion(gq).normalize();
    // 肘应在：后(+z) 下(-y) 外(side*x)
    const want = new T.Vector3(0.5, -0.75, 0.45).normalize();
    // u = want 在垂直于 yc 平面内的分量
    const u = want.clone().addScaledVector(yc, -want.dot(yc));
    const ul = u.length();
    if (ul < 1e-4) { out[wid] = { err: 'degenerate' }; continue; }
    u.multiplyScalar(1/ul);
    const res = {};
    for (const bendDeg of [20, 25, 30, 35]) {
      const b = bendDeg * Math.PI / 180;
      // 腕→肘方向 = cos(b)*yc + sin(b)*u
      const fd = yc.clone().multiplyScalar(Math.cos(b)).addScaledVector(u, Math.sin(b)).normalize();
      // fore = 肘→腕 = -fd
      const fore = fd.clone().negate();
      res[bendDeg] = { fore: fore.toArray().map(v=>+v.toFixed(2)), elbowDir: fd.toArray().map(v=>+v.toFixed(2)) };
    }
    out[wid] = { yCam: yc.toArray().map(v=>+v.toFixed(2)), u: u.toArray().map(v=>+v.toFixed(2)), sols: res };
  }
  return out;
})()""".replace("__DBG__", D)
r = await page.evaluate(js)
print(json.dumps(r, ensure_ascii=False, indent=1))
