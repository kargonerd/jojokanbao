const RESTRICTED_STATUSES = new Set(["403", "429", "567"]);

/** True when the CDN security layer rejected the request (not a missing document). */
export function isAccessRestrictedError(error: string | null | undefined): boolean {
  const status = /\bHTTP\s+(\d{3})\b/.exec(error ?? "")?.[1];
  return status ? RESTRICTED_STATUSES.has(status) : false;
}

export const ACCESS_RESTRICTED_COPY = {
  title: "访问已被限制",
  description: "检测到当前网络存在异常访问行为，已限制访问",
} as const;
