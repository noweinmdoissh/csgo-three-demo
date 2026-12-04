import json
D = "window.__dbg"
for i in range(80):
    if await page.evaluate("window.__ready===true"): break
    await page.wait_for_timeout(300)
await page.evaluate(f"{D}.equip('ak'); {D}.run(70)")
r = await page.evaluate(f"""(() => {{
  const d = {D}, vm = d.vm, T = d.THREE;
  const g = (o, p) => {{ const v = new T.Vector3(); o.localToWorld(v.set(p[0],p[1],p[2])); vm.gunPivot.worldToLocal(v); return v.toArray().map(x=>+x.toFixed(3)); }};
  const gL = vm.model.anchors.gripL.position;
  const arm = vm.armL, out = {{ gripL: gL.toArray().map(x=>+x.toFixed(3)), fingers: {{}} }};
  // 护木实体（武器局部）：x∈±0.021, y∈[gL.y-0.02, gL.y+0.04], z∈[gL.z-0.2, gL.z+0.1]
  out.box = {{ x: [-0.021, 0.021], y: [+(gL.y-0.02).toFixed(3), +(gL.y+0.04).toFixed(3)], z: [+(gL.z-0.2).toFixed(3), +(gL.z+0.1).toFixed(3)] }};
  for (const n of ['index','middle','ring','pinky']) {{
    const f = arm.fingers[n];
    out.fingers[n] = {{ base: g(f.base,[0,0,0]), j1: g(f.j1,[0,0.036,0]), j2: g(f.j2,[0,0.025,0]), tip: g(f.j3,[0,0.02,0]),
                        rot: [f.j1.rotation.x, f.j2.rotation.x, f.j3.rotation.x].map(x=>+x.toFixed(2)) }};
  }}
  out.palm = g(arm.wrist,[0,0.05,0]);
  const z = new T.Vector3(0,0,1); arm.wrist.localToWorld(z); vm.gunPivot.worldToLocal(z);
  const y = new T.Vector3(0,1,0); arm.wrist.localToWorld(y); vm.gunPivot.worldToLocal(y);
  out.palmN = z.toArray().map(x=>+x.toFixed(2)); out.fingerY = y.toArray().map(x=>+x.toFixed(2));
  return out;
}})()""")
print(json.dumps(r, indent=1))
