export type CloudEnginePriority = "fish" | "freeapi" | "google";

export const DEFAULT_CLOUD_ENGINE_ORDER: CloudEnginePriority[] = ["fish", "freeapi", "google"];

export function isCloudEnginePriority(value: unknown): value is CloudEnginePriority {
  return value === "fish" || value === "freeapi" || value === "google";
}

/** Older builds saved the removed "edge" engine; those users move to the free FreeApi voice. */
function normalizeEngine(value: unknown): CloudEnginePriority | null {
  if (value === "edge") return "freeapi";
  return isCloudEnginePriority(value) ? value : null;
}

/** Keeps the requested engines first, in order, then appends any missing defaults. */
export function normalizeCloudEngineOrder(order: unknown): CloudEnginePriority[] {
  const normalized: CloudEnginePriority[] = [];
  if (Array.isArray(order)) {
    for (const entry of order) {
      const engine = normalizeEngine(entry);
      if (engine && !normalized.includes(engine)) normalized.push(engine);
    }
  }
  for (const engine of DEFAULT_CLOUD_ENGINE_ORDER) {
    if (!normalized.includes(engine)) normalized.push(engine);
  }
  return normalized;
}
