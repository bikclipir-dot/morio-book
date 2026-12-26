import { defineEventHandler, getRequestIP, readBody, setResponseStatus } from "h3";
import { synthesizeSpeech } from "../tts-service";

export default defineEventHandler(async (event) => {
  const body = await readBody<unknown>(event).catch(() => undefined);
  const clientKey = getRequestIP(event, { xForwardedFor: true }) ?? "unknown";
  const result = await synthesizeSpeech(body, { clientKey });

  setResponseStatus(event, result.ok ? 200 : result.status);
  if (!result.ok) {
    return { ok: false, error: result.error, tokenStatus: result.tokenStatus };
  }

  return {
    ok: true,
    audioUrl: result.audioUrl,
    audioBase64: result.audio ? Buffer.from(result.audio).toString("base64") : null,
    contentType: result.contentType,
    engine: result.engine,
    model: result.model ?? null,
    cached: result.cached,
    tokenStatus: result.tokenStatus,
  };
});
