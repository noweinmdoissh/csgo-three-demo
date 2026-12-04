import json
D = "window.__dbg"
for i in range(80):
    if await page.evaluate("window.__ready===true"): break
    await page.wait_for_timeout(300)
for wid in ["ak", "usp"]:
    await page.evaluate(f"{D}.equip('{wid}'); {D}.run(70)")
    await shot(f"fp_{wid}")
r = await page.evaluate(f"""(() => {{
  const d = {D}; d.equip('ak'); d.run(70);
  const vm = d.vm, T = d.THREE;
  // root 空间（相机空间）里的关节位置 —— root 挂在相机下，所以这就是相机空间
  const loc = (o) => {{ const v = new T.Vector3(); o.getWorldPosition(v); return v.toArray().map((x) => +x.toFixed(3)); }};
  const out = {{}};
  for (const [k, arm] of [['R', vm.armR], ['L', vm.armL]]) {{
    out[k] = {{ shoulder: loc(arm.shoulder), elbow: loc(arm.elbow), wrist: loc(arm.wrist) }};
  }}
  const g = new T.Vector3(); vm.model.anchors.gripR.getWorldPosition(g);
  out.gripR = g.toArray().map((x) => +x.toFixed(3));
  out.pose = vm.pose.pos;
  return out;
}})()""")
print(json.dumps(r, indent=1))
