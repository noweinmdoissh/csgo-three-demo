import json
D = "window.__dbg"
for i in range(80):
    if await page.evaluate("window.__ready===true"): break
    await page.wait_for_timeout(300)

js = """(() => {
  const d = __DBG__, vm = d.vm, T = d.THREE;
  const size = (o) => { const b = new T.Box3().setFromObject(o); const s = b.getSize(new T.Vector3());
                        return { w: +s.x.toFixed(3), h: +s.y.toFixed(3), d: +s.z.toFixed(3) }; };
  const out = { hands: {}, weapons: {}, grips: {} };

  d.equip('ak'); d.run(60);
  const byName = (root, n) => { let f = null; root.traverse((o) => { if (o.name === n) f = o; }); return f; };
  const palm = byName(vm.armR.wrist, 'palm');
  const plate = byName(vm.armR.wrist, 'plate');
  if (palm) out.hands.palm = size(palm);
  if (plate) out.hands.plate = size(plate);
  out.hands.wristTotal = size(vm.armR.wrist);
  const um = byName(vm.armR.upper, 'upperMesh');
  const fm = byName(vm.armR.fore, 'foreMesh');
  if (um) out.hands.upperArm = size(um);
  if (fm) out.hands.forearm = size(fm);

  for (const id of ['ak','m4','awp','usp','glock','deagle','knife','he','flash','smoke','c4']) {
    const m = vm._ensureModel(id);
    const b = new T.Box3().setFromObject(m.group);
    const s = b.getSize(new T.Vector3());
    out.weapons[id] = { len: +Math.max(s.x, s.z).toFixed(3), h: +s.y.toFixed(3), w: +Math.min(s.x, s.z).toFixed(3) };
  }
  for (const id of ['ak','m4','awp']) {
    const m = vm._ensureModel(id);
    const g = byName(m.group, id + ':grip');
    if (g) out.grips[id] = size(g);
  }
  return out;
})()""".replace("__DBG__", D)

r = await page.evaluate(js)
print(json.dumps(r, ensure_ascii=False, indent=1))
