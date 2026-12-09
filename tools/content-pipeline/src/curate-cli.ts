#!/usr/bin/env node
import path from "node:path";
import { curateDeliveryCatalog } from "./catalog-curate";

const values = new Map<string, string>();
for (let index = 2; index < process.argv.length; index += 2) {
  values.set(process.argv[index]!, process.argv[index + 1]!);
}
const deliveryRoot = values.get("--delivery");
const curationPath = values.get("--curation");
if (!deliveryRoot || !curationPath) {
  throw new Error("Usage: curate --delivery <dir> --curation <curation.json> [--output <dir>]");
}
const outputRoot = values.get("--output");
const result = await curateDeliveryCatalog({
  deliveryRoot: path.resolve(deliveryRoot),
  curationPath: path.resolve(curationPath),
  ...(outputRoot ? { outputRoot: path.resolve(outputRoot) } : {}),
});
process.stdout.write(`${JSON.stringify(result)}\n`);
