import json
D = "window.__dbg"
for i in range(80):
    if await page.evaluate("window.__ready===true"): break
    await page.wait_for_timeout(300)
bad = []
for wid in ["ak", "m4", "awp", "usp", "glock", "deagle", "knife", "he", "flash", "smoke", "c4"]:
    r = await page.evaluate(f"""(() => {{
      const d = {D}; d.equip('{wid}'); d.run(70);
      const vm = d.vm, T = d.THREE;
      const out = {{ id: '{wid}', kind: vm.kind, nan: false, issues: [] }};
      for (const arm of [vm.armR, vm.armL]) arm.root.traverse((o) => {{
        const q = o.quaternion, p = o.position;
        if (![q.x,q.y,q.z,q.w,p.x,p.y,p.z].every(Number.isFinite)) {{ out.nan = true; out.issues.push('NaN@' + o.name); }}
      }});
      // 握把/护木实体（武器局部空间）：右手握把 + 左手托的护木
      const A = vm.model.anchors;
      const gR = A.gripR.position, gL = A.gripL.position;
      const kind = vm.kind;
      const solids = [];
      if (kind === 'rifle' || kind === 'sniper') {{
        // 握把：x∈±0.015，y 从 gR.y-0.06 到 gR.y+0.05，z 从 gR.z-0.05 到 gR.z+0.04
        solids.push(new T.Box3(new T.Vector3(-0.015, gR.y - 0.06, gR.z - 0.05), new T.Vector3(0.015, gR.y + 0.05, gR.z + 0.04)));
        // 护木：x∈±0.021，y∈[gL.y-0.02, gL.y+0.04]，z∈[gL.z-0.2, gL.z+0.1]
        solids.push(new T.Box3(new T.Vector3(-0.021, gL.y - 0.02, gL.z - 0.2), new T.Vector3(0.021, gL.y + 0.04, gL.z + 0.1)));
      }} else if (kind === 'pistol') {{
        solids.push(new T.Box3(new T.Vector3(-0.015, gR.y - 0.05, gR.z - 0.03), new T.Vector3(0.015, gR.y + 0.06, gR.z + 0.04)));
      }}
      const pts = [];
      for (const [arm, tag] of [[vm.armR, 'R'], [vm.armL, 'L']]) for (const n of ['index','middle','ring','pinky']) {{
        const v = new T.Vector3(); arm.fingers[n].j3.localToWorld(v.set(0, 0.02, 0));
        vm.gunPivot.worldToLocal(v); pts.push([tag + ':' + n, v]);
      }}
      out.inside = pts.filter(([, v]) => solids.some((b) => b.containsPoint(v))).map(([t]) => t);
      return out;
    }})()""")
    print(json.dumps(r))
    if r["nan"] or r["inside"]: bad.append(r["id"])
    await shot(f"fp_{wid}")
print("BAD:", bad)
