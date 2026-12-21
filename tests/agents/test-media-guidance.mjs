import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const media = readFileSync("src/agents/multimodal-specialist.md", "utf8");
const description = media.split("\n")[2];
assert.ok(Buffer.byteLength(description.split('"')[1]) <= 250);
for (const word of ["vision", "audio", "image", "video generation", "analysis", "transcription", "multimodal RAG", "Claude", "GPT", "Gemini", "Nano Banana", "Kling", "Veo"]) {
  assert.ok(description.toLowerCase().includes(word.toLowerCase()), word);
}
const stale = media.match(/GPT Image 2(?!\.)|Gemini 2\.5|lip-sync|best overall|Wan 2\.6|LTX-2/gi) ?? [];
for (const file of ["guide.md", "rules/_sections.md"]) {
  const text = readFileSync("src/skills/python-backend/references/distributed-systems/" + file, "utf8");
  if (/geo-routing/i.test(text)) stale.push(file);
}
assert.deepEqual(stale, []);
console.log("PASS: media routing terms, model guidance and edge references");
