// Live gun tuner (press T in the game). Sliders move the gun in real time.
// COPY VALUES puts a ready-to-paste "const GUN_FIX = {...}" on your clipboard.
import { Vector3 } from "@babylonjs/core";

export function tuneNode(node, unitsPerMeter = 1) {
  document.getElementById("gunTuner")?.remove();   // pressing T again closes it
  if (node.__tunerOpen) { node.__tunerOpen = false; return; }
  node.__tunerOpen = true;

  // glTF nodes use a quaternion, which hides .rotation. Switch to plain angles (same pose).
  const e = node.rotationQuaternion ? node.rotationQuaternion.toEulerAngles() : node.rotation.clone();
  node.rotationQuaternion = null;
  node.rotation = new Vector3(e.x, e.y, e.z);

  const startPos = node.position.clone();
  const startScale = node.scaling.x;
  const R = 0.3 * unitsPerMeter;                   // sliders reach 30 cm either side of where the gun starts
  const rad = d => d * Math.PI / 180, deg = r => r * 180 / Math.PI;

  const box = document.createElement("div");
  box.id = "gunTuner";
  box.style.cssText = "position:fixed;left:8px;top:90px;z-index:9999;width:250px;padding:8px;" +
    "background:rgba(0,0,0,.8);color:#fff;font:11px monospace;border-radius:6px;max-height:75vh;overflow:auto";
  document.body.appendChild(box);
  box.addEventListener("keydown", ev => ev.stopPropagation());

  const rows = [
    ["pos X", () => node.position.x, v => node.position.x = v, startPos.x - R, startPos.x + R, R / 300],
    ["pos Y", () => node.position.y, v => node.position.y = v, startPos.y - R, startPos.y + R, R / 300],
    ["pos Z", () => node.position.z, v => node.position.z = v, startPos.z - R, startPos.z + R, R / 300],
    ["rot X", () => deg(node.rotation.x), v => node.rotation.x = rad(v), -180, 180, 1],
    ["rot Y", () => deg(node.rotation.y), v => node.rotation.y = rad(v), -180, 180, 1],
    ["rot Z", () => deg(node.rotation.z), v => node.rotation.z = rad(v), -180, 180, 1],
    ["scale", () => node.scaling.x, v => node.scaling.setAll(v), startScale * 0.3, startScale * 3, startScale / 100],
  ];

  rows.forEach(([name, get, set, min, max, step]) => {
    const lab = document.createElement("div");
    const inp = document.createElement("input");
    inp.type = "range"; inp.min = min; inp.max = max; inp.step = step; inp.value = get();
    inp.style.width = "100%";
    const show = () => lab.textContent = name + ": " + Number(get()).toPrecision(4);
    inp.oninput = () => { set(parseFloat(inp.value)); show(); };
    show();
    box.append(lab, inp);
  });

  const btn = document.createElement("button");
  btn.textContent = "COPY VALUES";
  btn.style.cssText = "margin-top:8px;width:100%;padding:6px";
  btn.onclick = () => {
    const p = node.position, r = node.rotation, f = n => +n.toPrecision(5);
    const out = `const GUN_FIX = { pos: [${f(p.x)}, ${f(p.y)}, ${f(p.z)}], rot: [${f(r.x)}, ${f(r.y)}, ${f(r.z)}], scale: ${f(node.scaling.x)} };`;
    console.log(out);
    navigator.clipboard?.writeText(out);
    btn.textContent = "COPIED ✓";
    setTimeout(() => btn.textContent = "COPY VALUES", 1500);
  };
  const close = document.createElement("button");
  close.textContent = "CLOSE";
  close.style.cssText = "margin-top:4px;width:100%;padding:6px";
  close.onclick = () => { box.remove(); node.__tunerOpen = false; };
  box.append(btn, close);
}