import { writeFileSync } from "node:fs";
import path from "node:path";
import { zodToJsonSchema } from "zod-to-json-schema";
import { guildBlueprintSchema } from "./blueprint.js";

const outPath = path.resolve(import.meta.dirname, "../../blueprint.schema.json");
const schema = zodToJsonSchema(guildBlueprintSchema, {
  name: "OrderedByBlueprint",
  $refStrategy: "none",
});

writeFileSync(outPath, `${JSON.stringify(schema, null, 2)}\n`, "utf8");
console.log(`Generated JSON Schema at ${outPath}`);
