import assert from "node:assert/strict";
import { test } from "node:test";
import { translateRequest } from "./translate.post.ts";

test("translates categorized page paragraphs with one Google request", async () => {
  const originalFetch = globalThis.fetch;
  let requestCount = 0;
  let submittedText = "";
  globalThis.fetch = async (_input, init) => {
    requestCount += 1;
    assert.equal(init?.method, "POST");
    submittedText = new URLSearchParams(init?.body as URLSearchParams).get("q") ?? "";
    const translated = submittedText
      .replace("First passage", "بخش نخست")
      .replace("Second passage", "بخش دوم");
    return new Response(JSON.stringify([[[translated]], null, "en"]), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const result = await translateRequest({
      sourceLang: "en",
      targetLang: "fa",
      blocks: [
        { id: "paragraph-0", category: "paragraph", text: "First passage" },
        { id: "paragraph-1", category: "paragraph", text: "Second passage" },
      ],
    });

    assert.equal(requestCount, 1);
    assert.match(submittedText, /MORIO[A-Z0-9]+BLOCKSTART0XQ/);
    assert.match(submittedText, /MORIO[A-Z0-9]+BLOCKSTART1XQ/);
    assert.deepEqual(result.blocks.map(({ id, text }) => ({ id, text })), [
      { id: "paragraph-0", text: "بخش نخست" },
      { id: "paragraph-1", text: "بخش دوم" },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("recovers ordered paragraphs if Google strips marker tokens", async () => {
  const originalFetch = globalThis.fetch;
  let requestCount = 0;
  globalThis.fetch = async (_input, init) => {
    requestCount += 1;
    const submittedText = new URLSearchParams(init?.body as URLSearchParams).get("q") ?? "";
    const translated = submittedText
      .replace(/MORIO[A-Z0-9]+BLOCKSTART\d+XQ\n/g, "")
      .replace(/\nMORIO[A-Z0-9]+BLOCKEND\d+XQ/g, "")
      .replace("First passage", "بخش نخست")
      .replace("Second passage", "بخش دوم");
    return new Response(JSON.stringify([[[translated]], null, "en"]), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const result = await translateRequest({
      sourceLang: "en",
      targetLang: "fa",
      blocks: [
        { id: "paragraph-0", category: "paragraph", text: "First passage" },
        { id: "paragraph-1", category: "paragraph", text: "Second passage" },
      ],
    });

    assert.equal(requestCount, 1);
    assert.deepEqual(result.blocks.map(({ id, text }) => ({ id, text })), [
      { id: "paragraph-0", text: "بخش نخست" },
      { id: "paragraph-1", text: "بخش دوم" },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("normalizes Persian presentation forms before sending the source text", async () => {
  const originalFetch = globalThis.fetch;
  let submittedText = "";
  globalThis.fetch = async (_input, init) => {
    submittedText = new URLSearchParams(init?.body as URLSearchParams).get("q") ?? "";
    return new Response(JSON.stringify([[[submittedText]], null, "fa"]), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    await translateRequest({
      sourceLang: "fa",
      targetLang: "en",
      blocks: [{ id: "persian-source", category: "selection", text: "ﺳﺎﻣﺎﻧﻪ ﺑﯿﻤﻪ ﺯﺍﺋﺮ" }],
    });

    assert.match(submittedText, /سامانه بیمه زائر/);
    assert.doesNotMatch(submittedText, /[\uFB50-\uFDFF\uFE70-\uFEFF]/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("rejects duplicate block ids before contacting Google", async () => {
  const originalFetch = globalThis.fetch;
  let requestCount = 0;
  globalThis.fetch = async () => {
    requestCount += 1;
    return new Response("[]", { status: 200 });
  };

  try {
    await assert.rejects(translateRequest({
      sourceLang: "en",
      targetLang: "fa",
      blocks: [
        { id: "duplicate", category: "paragraph", text: "First" },
        { id: "duplicate", category: "paragraph", text: "Second" },
      ],
    }));
    assert.equal(requestCount, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
