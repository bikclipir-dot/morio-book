function splitLongSentence(sentence: string, maxChars: number): string[] {
  const pieces: string[] = [];
  let current = "";
  for (const word of sentence.split(/\s+/)) {
    if (word.length > maxChars) {
      if (current) {
        pieces.push(current);
        current = "";
      }
      for (let index = 0; index < word.length; index += maxChars) {
        pieces.push(word.slice(index, index + maxChars));
      }
      continue;
    }
    if (current && current.length + 1 + word.length > maxChars) {
      pieces.push(current);
      current = word;
    } else {
      current = current ? `${current} ${word}` : word;
    }
  }
  if (current) pieces.push(current);
  return pieces;
}

/**
 * Splits text into speakable chunks of at most `maxChars` characters, keeping
 * sentences together where possible so prosody stays natural.
 */
export function splitSpeechText(text: string, maxChars: number): string[] {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return [];

  const chunks: string[] = [];
  let current = "";
  const flush = () => {
    if (!current) return;
    chunks.push(current);
    current = "";
  };

  for (const sentence of normalized.match(/[^.!?؟…]+[.!?؟…]*/gu) ?? [normalized]) {
    const trimmed = sentence.trim();
    if (!trimmed) continue;
    if (trimmed.length > maxChars) {
      flush();
      chunks.push(...splitLongSentence(trimmed, maxChars));
      continue;
    }
    if (current && current.length + 1 + trimmed.length > maxChars) flush();
    current = current ? `${current} ${trimmed}` : trimmed;
  }
  flush();

  return chunks.filter((chunk) => /[\p{L}\p{N}]/u.test(chunk));
}
