import assert from "node:assert/strict";
import test from "node:test";
import { VERIFY_USER_AGENT, catalogCacheIsSafe, corsAllowsOrigin, verifyReleaseCdn } from "./verify-release-cdn.mjs";

test("accepts only short-lived catalog cache policies", () => {
  assert.equal(catalogCacheIsSafe("public, max-age=60"), true);
  assert.equal(catalogCacheIsSafe("no-cache"), true);
  assert.equal(catalogCacheIsSafe("public, max-age=864000"), false);
  assert.equal(catalogCacheIsSafe("max-age=60, s-maxage=864000"), false);
  assert.equal(catalogCacheIsSafe(undefined), false);
});

test("validates the Reader Web CORS origin", () => {
  assert.equal(corsAllowsOrigin("https://reader.jojokanbao.cn", "https://reader.jojokanbao.cn"), true);
  assert.equal(corsAllowsOrigin("*", "https://reader.jojokanbao.cn"), true);
  assert.equal(corsAllowsOrigin("https://example.com", "https://reader.jojokanbao.cn"), false);
});

test("sends dedicated verification User-Agent when checking CDN catalogs", async () => {
  let receivedHeaders;
  const fetchImpl = async (_url, init) => {
    receivedHeaders = init.headers;
    return new Response(JSON.stringify({
      version: "0.0.16",
      artifacts: [{ id: "win", url: "https://blacknews.jojokanbao.cn/releases/app.exe" }],
    }), {
      status: 200,
      headers: {
        "access-control-allow-origin": "*",
        "cache-control": "public, max-age=60",
      },
    });
  };
  await verifyReleaseCdn({
    catalogUrl: "https://blacknews.jojokanbao.cn/releases/desktop/stable/catalog.json",
    version: "0.0.16",
    origin: "https://reader.jojokanbao.cn",
    fetchImpl,
  });
  assert.equal(receivedHeaders["User-Agent"], VERIFY_USER_AGENT);
});
