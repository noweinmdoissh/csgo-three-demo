import json
D = "window.__dbg"
for i in range(80):
    if await page.evaluate("window.__ready===true"): break
    await page.wait_for_timeout(300)
js = """(() => {
  const d = __DBG__, vm = d.vm, T = d.THREE;
  d.equip('ak'); d.run(70);
  const F = vm._frame, side = 1;
  const y = new T.Vector3().crossVectors(F.n, F.t).normalize();
  const u = new T.Vector3(side*0.35, -0.6, 0.72);
  u.addScaledVector(y, -u.dot(y));
  const ul = u.length();
  u.multiplyScalar(1/ul);
  const fl = 0.38, bend = F.bend;
  const cz = Math.cos(bend)*y.z, sz = Math.sin(bend)*u.z;
  const want = Math.atan2(0.05/fl - y.z, u.z);
  return {
    n: F.n.toArray().map(v=>+v.toFixed(3)), t: F.t.toArray().map(v=>+v.toFixed(3)),
    y: y.toArray().map(v=>+v.toFixed(3)),
    u: u.toArray().map(v=>+v.toFixed(3)), ul: +ul.toFixed(3),
    bend: +bend.toFixed(3), cz: +cz.toFixed(4), sz: +sz.toFixed(4), sum: +(cz+sz).toFixed(4),
    want: +want.toFixed(4), wantDeg: +(want*180/Math.PI).toFixed(1),
    elbowZ: +(fl*(cz+sz)).toFixed(4),
  };
})()""".replace("__DBG__", D)
print(json.dumps(await page.evaluate(js), indent=1))
