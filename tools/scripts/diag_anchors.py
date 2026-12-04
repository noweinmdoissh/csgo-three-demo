import json
D = "window.__dbg"
for i in range(80):
    if await page.evaluate("window.__ready===true"): break
    await page.wait_for_timeout(300)

js = """(() => {
  const d = __DBG__, vm = d.vm, T = d.THREE;
  const byName = (root, n) => { let f = null; root.traverse((o) => { if (o.name === n) f = o; }); return f; };
  const out = {};
  const ids = ['ak','m4','awp','usp','glock','deagle','knife','he','flash','smoke','c4'];
  for (const id of ids) {
    d.equip(id); d.run(50);
    const m = vm.model;
    const A = m.anchors;
    const g = (v) => v.toArray().map(x=>+x.toFixed(3));
    const o = { anchors: {}, parts: {} };
    for (const k of ['gripR','gripL','muzzle','eject','magwell','stockEnd','sight']) {
      if (A[k]) o.anchors[k] = g(A[k].position);
    }
    // 关键零件的包围盒中心（武器局部坐标 = 锚点所在空间）
    for (const pn of ['mag','bolt','slide','trigger','scope','body','grip','handle','blade','frame']) {
      const node = byName(m.group, id + ':' + pn);
      if (node) {
        const b = new T.Box3().setFromObject(node);
        // 转到 gunPivot 局部（锚点也是这个空间的子节点，但锚点在 root 下，需统一）
        const c = b.getCenter(new T.Vector3());
        o.parts[pn] = { min: g(b.min), max: g(b.max), center: g(c) };
      }
    }
    out[id] = o;
  }
  return out;
})()""".replace("__DBG__", D)

r = await page.evaluate(js)
import sys
for wid, o in r.items():
    print(f"\n=== {wid} ===")
    for k, v in o['anchors'].items(): print(f"  anchor.{k:9s} {v}")
    for k, v in o['parts'].items():
        if k in ('bolt','mag','slide','handle','blade'):
            print(f"  part.{k:10s} center {v['center']}  min {v['min']}  max {v['max']}")
