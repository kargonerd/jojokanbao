#!/usr/bin/env node
import path from "node:path";
import { mergeDeliveryMetadata } from "./merge-delivery";

const values = new Map<string, string>();
const removeDatasetIds: string[] = [];
for (let index = 2; index < process.argv.length; index += 2) {
  const name = process.argv[index]!;
  const value = process.argv[index + 1]!;
  if (name === "--remove-dataset") removeDatasetIds.push(value);
  else values.set(name, value);
}
const localRoot = values.get("--local");
const remoteRoot = values.get("--remote");
const outputRoot = values.get("--output");
const curationPath = values.get("--curation");
if (!localRoot || !remoteRoot || !outputRoot) {
  throw new Error("Usage: merge-delivery --local <delivery> --remote <metadata> --output <metadata> [--curation <curation.json>]");
}
const result = await mergeDeliveryMetadata({
  localRoot: path.resolve(localRoot),
  remoteRoot: path.resolve(remoteRoot),
  outputRoot: path.resolve(outputRoot),
  removeDatasetIds,
  ...(curationPath ? { curationPath: path.resolve(curationPath) } : {}),
});
process.stdout.write(`${JSON.stringify(result)}\n`);
