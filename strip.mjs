import { NodeIO } from "@gltf-transform/core";
import { prune } from "@gltf-transform/functions";
import fs from "fs";

const dir = "public/animations/";
const io = new NodeIO();

for (const f of fs.readdirSync(dir).filter(f => f.endsWith(".glb"))) {
  const doc = await io.read(dir + f);
  const root = doc.getRoot();
  root.listMeshes().forEach(m => m.dispose());
  root.listSkins().forEach(s => s.dispose());
  root.listMaterials().forEach(m => m.dispose());
  root.listTextures().forEach(t => t.dispose());
  await doc.transform(prune());
  await io.write(dir + f, doc);
  console.log(f, (fs.statSync(dir + f).size / 1048576).toFixed(2) + " MB");
}