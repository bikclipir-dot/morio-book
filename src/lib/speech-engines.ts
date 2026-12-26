export type CloudEnginePriority = "fish" | "edge" | "google";

export const DEFAULT_CLOUD_ENGINE_ORDER: CloudEnginePriority[] = ["fish", "edge", "google"];

export function isCloudEnginePriority(value: unknown): value is CloudEnginePriority {
  return value === "fish" || value === "edge" || value === "google";
}

/** Keeps the requested engines first, in order, then appends any missing defaults. */
export function normalizeCloudEngineOrder(order: unknown): CloudEnginePriority[] {
  const normalized: CloudEnginePriority[] = [];
  if (Array.isArray(order)) {
    for (const entry of order) {
      if (isCloudEnginePriority(entry) && !normalized.includes(entry)) normalized.push(entry);
    }
  }
  for (const engine of DEFAULT_CLOUD_ENGINE_ORDER) {
    if (!normalized.includes(engine)) normalized.push(engine);
  }
  return normalized;
}
