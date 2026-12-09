import { describe, expect, it } from "vitest";
import { supportsJojoDatasetAi, supportsJojoDatasetSearch } from "../src";

describe("Dataset capabilities", () => {
  it("resolves AI capability from explicit capabilities, legacy aiEnabled, or starter fallback", () => {
    expect(supportsJojoDatasetAi({ aiEnabled: true })).toBe(true);
    expect(supportsJojoDatasetAi({ aiEnabled: false })).toBe(false);
    expect(supportsJojoDatasetAi({})).toBe(false);

    expect(supportsJojoDatasetAi({ datasetId: "xqn", type: "magazine", capabilities: { ai: true } })).toBe(true);
    expect(supportsJojoDatasetAi({ datasetId: "rmrb", type: "newspaper", aiEnabled: true, capabilities: { ai: false } })).toBe(false);
    expect(supportsJojoDatasetAi({ datasetId: "rmrb", type: "newspaper" })).toBe(true);
    expect(supportsJojoDatasetAi({ datasetId: "ckxx", type: "newspaper" })).toBe(false);
  });

  it("resolves search capability dynamically for periodicals and books", () => {
    expect(supportsJojoDatasetSearch({ datasetId: "xqn", type: "magazine", capabilities: { search: true } })).toBe(true);
    expect(supportsJojoDatasetSearch({ datasetId: "jcrb", type: "newspaper", capabilities: { text: true } })).toBe(true);
    expect(supportsJojoDatasetSearch({ datasetId: "rmrb", type: "newspaper" })).toBe(true);
    expect(supportsJojoDatasetSearch({ datasetId: "ckxx", type: "newspaper" })).toBe(false);
    expect(supportsJojoDatasetSearch({ datasetId: "ckxx", type: "newspaper", capabilities: { search: false } })).toBe(false);
    expect(supportsJojoDatasetSearch({ datasetId: "mao", type: "book-series" })).toBe(true);
    expect(supportsJojoDatasetSearch({ datasetId: "pdf-book", type: "book", capabilities: { search: false } })).toBe(false);
  });
});
