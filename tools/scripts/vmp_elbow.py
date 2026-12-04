import json
D = "window.__dbg"
for i in range(80):
    if await page.evaluate("window.__ready===true"): break
    await page.wait_for_timeout(300)
await page.evaluate(f"{D}.equip('ak'); {D}.run(70); {D}.ext(-0.42, -0.06, -0.62, 0.02, -0.16, -0.6, 20)")
r = await page.evaluate(f"""(() => {{
  const d = {D}, vm = d.vm, T = d.THREE, cam = vm.camera;
  cam.updateMatrixWorld(true);
  const cs = (o) => {{ const v = new T.Vector3(); o.getWorldPosition(v); v.applyMatrix4(cam.matrixWorldInverse); return [v.x, v.y, v.z].map(x => +x.toFixed(3)); }};
  // ext 相机在 root 空间的位置
  const c = window.__c;
  const cp = new T.Vector3(); c.getWorldPosition(cp); vm.root.worldToLocal(cp);
  return {{
    camPos: cp.toArray().map(x => +x.toFixed(3)),
    R: {{ shoulder: cs(vm.armR.shoulder), elbow: cs(vm.armR.elbow), wrist: cs(vm.armR.wrist) }},
    L: {{ shoulder: cs(vm.armL.shoulder), elbow: cs(vm.armL.elbow), wrist: cs(vm.armL.wrist) }},
    foreL: vm._frame2.fore.toArray().map(x => +x.toFixed(3)),
    foreR: vm._frame.fore.toArray().map(x => +x.toFixed(3)),
    backL: vm._frame2.back.toArray().map(x => +x.toFixed(3)),
    BACK: {{ L: [-0.5, -0.72, 0.48] }},
  }};
}})()""")
print(json.dumps(r, indent=1))
