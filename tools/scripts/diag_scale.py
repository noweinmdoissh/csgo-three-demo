import json
D = "window.__dbg"
for i in range(80):
    if await page.evaluate("window.__ready===true"): break
    await page.wait_for_timeout(300)

js = """(() => {
  const d = __DBG__, vm = d.vm, T = d.THREE;
  const byName = (root, n) => { let f = null; root.traverse((o) => { if (o.name === n) f = o; }); return f; };
  const size = (o) => { const b = new T.Box3().setFromObject(o); const s = b.getSize(new T.Vector3()); return { w:+s.x.toFixed(3), h:+s.y.toFixed(3), d:+s.z.toFixed(3) }; };
  const out = {};
  d.equip('ak'); d.run(60);
  // 单根手指的实际长度（从 base 到 tip）
  const f = vm.armR.fingers.middle;
  const p0 = new T.Vector3(), p1 = new T.Vector3();
  f.base.getWorldPosition(p0); f.j3.localToWorld(p1.set(0, 0.021, 0));
  out.fingerMiddleLen = +p0.distanceTo(p1).toFixed(3);
  const i0 = new T.Vector3(), i1 = new T.Vector3();
  vm.armR.fingers.index.base.getWorldPosition(i0); vm.armR.fingers.index.j3.localToWorld(i1.set(0, 0.018, 0));
  out.fingerIndexLen = +i0.distanceTo(i1).toFixed(3);
  // 手掌尺寸
  out.palm = size(byName(vm.armR.wrist, 'palm'));
  // ARM 常量
  out.armConst = { upper: 0.4, fore: 0.38, palm: 0.05 };
  // 整只手（腕节点）包围盒
  out.wristAll = size(vm.armR.wrist);
  // AK 长度 vs 手掌长度
  d.equip('ak'); d.run(60);
  const akb = new T.Box3().setFromObject(vm.model.group); const aks = akb.getSize(new T.Vector3());
  out.akLen = +Math.max(aks.x, aks.z).toFixed(3);
  out.ratio_akLen_to_palmLen = +(out.akLen / out.palm.h).toFixed(2);
  return out;
})()""".replace("__DBG__", D)

r = await page.evaluate(js)
print(json.dumps(r, ensure_ascii=False, indent=1))
