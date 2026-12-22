import { writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { guildBlueprintSchema } from "./blueprint.js";

const outPath = path.resolve(import.meta.dirname, "../../blueprint.schema.json");
const schema = z.toJSONSchema(guildBlueprintSchema, {
  target: "draft-7",
  unrepresentable: "any",
  reused: "inline",
});

writeFileSync(outPath, `${JSON.stringify(schema, null, 2)}\n`, "utf8");
console.log(`Generated JSON Schema at ${outPath}`);
