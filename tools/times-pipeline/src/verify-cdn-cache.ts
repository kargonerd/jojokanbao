import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { TimesTimelineIndex } from "@jojo/content";
import { parseArgs, requiredArg } from "./args.js";
import { readJoxJson } from "./delivery-writer.js";

function resolveJoxObject(parentObject: string, childObject: string): string {
  if (childObject.startsWith("/")) {
    throw new Error("Jox object paths must be relative");
  }
  const base = new URL(parentObject.replaceAll("\\", "/"), "https://jox.invalid/");
  const resolved = new URL(childObject.replaceAll("\\", "/"), base);
  const key = decodeURIComponent(resolved.pathname.replace(/^\/+/u, ""));
  if (key.startsWith("../") || key.includes("/../")) {
    throw new Error("Jox object path escapes the delivery root");
  }
  return key;
}

export const DEFAULT_CDN_BASE = "https://blacknews.jojokanbao.cn";
export const DEFAULT_MAX_CACHE_SECONDS = 60;
export const DEFAULT_MAX_AGE_HEADER_SECONDS = 600;
export const VERIFY_USER_AGENT = "JOJO-Verify/1.0";
const TIMELINE_INDEX_OBJECT = "content/timeline/index.jox";

export interface MutableCdnCheckEntry {
  object: string;
  url: string;
  status: "ok" | "violation" | "unreachable";
  httpStatus?: number;
  cacheControl?: string | null;
  age?: string | null;
  eoCacheStatus?: string | null;
  violation?: string;
  error?: string;
}

export interface VerifyCdnCacheResult {
  cdnBase: string;
  targets: MutableCdnCheckEntry[];
  violations: MutableCdnCheckEntry[];
  warnings: MutableCdnCheckEntry[];
}

export function mutableCachePolicyViolation(
  headers: Pick<Headers, "get">,
  options: { maxCacheSeconds?: number; maxAgeHeaderSeconds?: number } = {},
): string | null {
  const maxCacheSeconds = options.maxCacheSeconds ?? DEFAULT_MAX_CACHE_SECONDS;
  const maxAgeHeaderSeconds = options.maxAgeHeaderSeconds ?? DEFAULT_MAX_AGE_HEADER_SECONDS;
  const cacheControl = headers.get("cache-control")?.trim() ?? "";
  if (!cacheControl) {
    return "missing Cache-Control header";
  }

  const normalized = cacheControl.toLowerCase();
  const lifetimes = [...normalized.matchAll(/(?:^|[\s,])(s-maxage|max-age)\s*=\s*(\d+)/gu)]
    .map((match) => ({ directive: match[1]!, seconds: Number(match[2]) }));

  for (const { directive, seconds } of lifetimes) {
    if (!Number.isFinite(seconds) || seconds > maxCacheSeconds) {
      return `Cache-Control "${cacheControl}" has ${directive}=${seconds} (> ${maxCacheSeconds}s)`;
    }
  }

  const hasRevalidateDirective = /(?:^|[\s,])no-(?:cache|store)(?:$|[\s,])/u.test(normalized);
  if (lifetimes.length === 0 && !hasRevalidateDirective) {
    return `Cache-Control "${cacheControl}" lacks max-age/s-maxage or no-cache/no-store`;
  }

  const rawAge = headers.get("age")?.trim();
  if (rawAge && /^\d+$/u.test(rawAge)) {
    const ageSeconds = Number(rawAge);
    if (ageSeconds > maxAgeHeaderSeconds) {
      return `Age header ${ageSeconds}s exceeds ${maxAgeHeaderSeconds}s`;
    }
  }

  return null;
}

async function latestUpdatedNewspaperDateObject(deliveryRoot: string): Promise<string | undefined> {
  const newspapersDir = path.join(deliveryRoot, "content", "newspapers");
  let sources: string[];
  try {
    sources = (await readdir(newspapersDir)).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }

  for (const source of sources) {
    const datesDir = path.join(newspapersDir, source, "dates");
    let years: string[];
    try {
      years = (await readdir(datesDir)).sort().reverse();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    for (const year of years) {
      const yearDir = path.join(datesDir, year);
      const months = (await readdir(yearDir)).sort().reverse();
      for (const month of months) {
        const monthDir = path.join(yearDir, month);
        const files = (await readdir(monthDir))
          .filter((name) => name.endsWith(".jox"))
          .sort()
          .reverse();
        const latest = files[0];
        if (latest) {
          return `content/newspapers/${source}/dates/${year}/${month}/${latest}`;
        }
      }
    }
  }
  return undefined;
}

export async function collectMutableCdnTargets(deliveryRoot: string): Promise<string[]> {
  const resolvedRoot = path.resolve(deliveryRoot);
  const indexBytes = new Uint8Array(await readFile(path.join(resolvedRoot, ...TIMELINE_INDEX_OBJECT.split("/"))));
  const index = readJoxJson<TimesTimelineIndex>(indexBytes, TIMELINE_INDEX_OBJECT);

  const targets = new Set<string>([TIMELINE_INDEX_OBJECT]);
  const latestDay = index.dates[0];
  if (latestDay) {
    targets.add(resolveJoxObject(TIMELINE_INDEX_OBJECT, latestDay.object));
    const firstPage = latestDay.pages?.[0];
    if (firstPage) {
      targets.add(resolveJoxObject(TIMELINE_INDEX_OBJECT, firstPage.object));
    }
  }

  const newspaperDate = await latestUpdatedNewspaperDateObject(resolvedRoot);
  if (newspaperDate) {
    targets.add(newspaperDate);
  }

  return [...targets];
}

function normalizeCdnBase(value: string): URL {
  const parsed = new URL(value);
  if (parsed.protocol !== "https:") {
    throw new Error(`CDN base must use HTTPS: ${value}`);
  }
  if (!parsed.pathname.endsWith("/")) {
    parsed.pathname += "/";
  }
  return parsed;
}

async function probeTarget(input: {
  baseUrl: URL;
  object: string;
  maxCacheSeconds: number;
  maxAgeHeaderSeconds: number;
  timeoutMs: number;
  fetchImpl: typeof fetch;
}): Promise<MutableCdnCheckEntry> {
  const url = new URL(input.object.replace(/^\/+/u, ""), input.baseUrl).href;
  let lastHttpStatus: number | undefined;
  let lastError: string | undefined;

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const response = await input.fetchImpl(url, {
        method: "HEAD",
        headers: { "User-Agent": VERIFY_USER_AGENT },
        redirect: "error",
        signal: AbortSignal.timeout(input.timeoutMs),
      });

      if (response.status === 200) {
        const cacheControl = response.headers.get("cache-control");
        const age = response.headers.get("age");
        const eoCacheStatus = response.headers.get("eo-cache-status");
        const violation = mutableCachePolicyViolation(response.headers, {
          maxCacheSeconds: input.maxCacheSeconds,
          maxAgeHeaderSeconds: input.maxAgeHeaderSeconds,
        });
        if (violation) {
          return {
            object: input.object,
            url,
            status: "violation",
            httpStatus: response.status,
            cacheControl,
            age,
            eoCacheStatus,
            violation,
          };
        }
        return {
          object: input.object,
          url,
          status: "ok",
          httpStatus: response.status,
          cacheControl,
          age,
          eoCacheStatus,
        };
      }

      lastHttpStatus = response.status;
      lastError = `HTTP ${response.status}`;
      if (response.status < 500) break;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
  }

  return {
    object: input.object,
    url,
    status: "unreachable",
    ...(lastHttpStatus !== undefined ? { httpStatus: lastHttpStatus } : {}),
    ...(lastError !== undefined ? { error: lastError } : {}),
  };
}

export async function verifyDeliveryCdnCache(input: {
  deliveryRoot: string;
  cdnBase?: string;
  maxCacheSeconds?: number;
  maxAgeHeaderSeconds?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<VerifyCdnCacheResult> {
  const baseUrl = normalizeCdnBase(input.cdnBase ?? DEFAULT_CDN_BASE);
  const maxCacheSeconds = input.maxCacheSeconds ?? DEFAULT_MAX_CACHE_SECONDS;
  const maxAgeHeaderSeconds = input.maxAgeHeaderSeconds ?? DEFAULT_MAX_AGE_HEADER_SECONDS;
  const timeoutMs = input.timeoutMs ?? 15_000;
  const fetchImpl = input.fetchImpl ?? fetch;

  const objects = await collectMutableCdnTargets(input.deliveryRoot);
  const targets: MutableCdnCheckEntry[] = [];
  for (const object of objects) {
    targets.push(await probeTarget({
      baseUrl,
      object,
      maxCacheSeconds,
      maxAgeHeaderSeconds,
      timeoutMs,
      fetchImpl,
    }));
  }

  const violations = targets.filter((entry) => entry.status === "violation");
  const warnings = targets.filter((entry) => entry.status === "unreachable");
  return {
    cdnBase: baseUrl.href,
    targets,
    violations,
    warnings,
  };
}

function parsePositiveInt(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!/^\d+$/u.test(value)) throw new Error(`--${name} must be a non-negative integer`);
  return Number(value);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const deliveryRoot = requiredArg(args, "delivery-output");
  const cdnBase = args.get("cdn") || DEFAULT_CDN_BASE;
  const maxCacheSeconds = parsePositiveInt(args.get("max-cache-seconds"), DEFAULT_MAX_CACHE_SECONDS, "max-cache-seconds");
  const maxAgeHeaderSeconds = parsePositiveInt(args.get("max-age-seconds"), DEFAULT_MAX_AGE_HEADER_SECONDS, "max-age-seconds");

  const result = await verifyDeliveryCdnCache({
    deliveryRoot,
    cdnBase,
    maxCacheSeconds,
    maxAgeHeaderSeconds,
  });

  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  for (const warning of result.warnings) {
    process.stderr.write(`::warning::CDN cache check skipped for ${warning.object}: ${warning.error ?? `HTTP ${warning.httpStatus}`}\n`);
  }
  if (result.violations.length > 0) {
    for (const violation of result.violations) {
      process.stderr.write(`CDN mutable cache violation for ${violation.object}: ${violation.violation}\n`);
    }
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
