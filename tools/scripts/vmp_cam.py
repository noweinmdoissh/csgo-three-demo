import json, math
D = "window.__dbg"
for i in range(80):
    if await page.evaluate("window.__ready===true"): break
    await page.wait_for_timeout(300)
tan27 = math.tan(math.radians(27))
for wid in ["ak", "m4", "awp", "usp", "glock", "deagle", "knife", "he", "c4"]:
    r = await page.evaluate(f"""(() => {{
      const d = {D}; d.equip('{wid}'); d.run(70);
      const vm = d.vm, T = d.THREE, cam = vm.camera;
      cam.updateMatrixWorld(true);
      const cs = (o) => {{ const v = new T.Vector3(); o.getWorldPosition(v); v.applyMatrix4(cam.matrixWorldInverse); return [v.x, v.y, v.z]; }};
      const o = {{}};
      for (const [k, arm] of [['R', vm.armR], ['L', vm.armL]]) {{
        const w = cs(arm.wrist), e = cs(arm.elbow);
        // 腕/肘在该深度是否在画面内（竖直方向）
        const wIn = w[1] > w[2]*Math.tan(27*Math.PI/180), eIn = e[1] > e[2]*Math.tan(27*Math.PI/180);
        o[k] = {{ wrist: w.map(x=>+x.toFixed(3)), elbow: e.map(x=>+x.toFixed(3)),
                  wristInView: wIn, elbowInView: eIn,
                  wristMargin: +(w[1] - w[2]*Math.tan(27*Math.PI/180)).toFixed(3),
                  elbowMargin: +(e[1] - e[2]*Math.tan(27*Math.PI/180)).toFixed(3) }};
      }}
      return o;
    }})()""")
    R, L = r["R"], r["L"]
    def f(a): return f"腕{a['wrist']} 入画={a['wristInView']} 余{a['wristMargin']:+.3f} | 肘{a['elbow']} 入画={a['elbowInView']} 余{a['elbowMargin']:+.3f}"
    print(f"{wid:7s} R: {f(R)}")
    print(f"        L: {f(L)}")
