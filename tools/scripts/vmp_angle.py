import json, math
D = "window.__dbg"
for i in range(80):
    if await page.evaluate("window.__ready===true"): break
    await page.wait_for_timeout(300)
for wid in ["ak", "m4", "awp", "usp", "glock", "deagle", "knife", "he", "c4"]:
    r = await page.evaluate(f"""(() => {{
      const d = {D}; d.equip('{wid}'); d.run(70);
      const vm = d.vm, T = d.THREE, cam = vm.camera;
      cam.updateMatrixWorld(true);
      // 世界 → 视图模型相机 NDC（root 是相机的子节点，世界坐标已含相机变换）
      const ndc = (o) => {{
        const v = new T.Vector3(); o.getWorldPosition(v);
        v.applyMatrix4(cam.matrixWorldInverse).applyMatrix4(cam.projectionMatrix);
        return [+(v.x * 0.5 + 0.5).toFixed(3), +(-v.y * 0.5 + 0.5).toFixed(3)];
      }};
      const o = {{ id: '{wid}' }};
      for (const [k, arm] of [['R', vm.armR], ['L', vm.armL]]) {{
        const e = ndc(arm.elbow), w = ndc(arm.wrist);
        // 屏幕上的角度：肘 → 腕，0° = 水平向右，90° = 垂直向上
        const ang = Math.atan2(-(w[1] - e[1]), (w[0] - e[0]) * (16 / 9)) * 180 / Math.PI;
        o[k] = {{ elbow: e, wrist: w, angleDeg: +ang.toFixed(1),
                  onScreenLen: +Math.hypot((w[0]-e[0])*(16/9), w[1]-e[1]).toFixed(3) }};
      }}
      return o;
    }})()""")
    R, L = r["R"], r["L"]
    print(f'{wid:7s} R: 肘{R["elbow"]} 腕{R["wrist"]} 角度{R["angleDeg"]:6.1f}° 可见长{R["onScreenLen"]:.2f} | '
          f'L: 肘{L["elbow"]} 腕{L["wrist"]} 角度{L["angleDeg"]:6.1f}° 可见长{L["onScreenLen"]:.2f}')
