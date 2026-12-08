#!/usr/bin/env node
// Check that every per-verse recitation URL in public/data/gita-verses.json is an audio file on the source site.
// A missing file makes Listen fall back to the device's voice (issue #1), so run this after changing VERSE_AUDIO.
//   node scripts/verify-recitations.mjs [--concurrency 8]
import fs from "node:fs/promises";

const i = process.argv.indexOf("--concurrency");
const concurrency = i > 0 ? Number(process.argv[i + 1]) || 8 : 8;
const { verses } = JSON.parse(await fs.readFile("public/data/gita-verses.json", "utf8"));
const urls = [...new Set(verses.map((v) => v.audio.verse[0]))];

async function check(url) {
  let last = "";
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(30_000) });
      const type = res.headers.get("content-type") || "";
      if (res.ok && type.startsWith("audio/")) return null;
      last = `HTTP ${res.status} ${type}`;
      if (res.status === 404) break;
    } catch (e) {
      last = e.message;
    }
  }
  return last;
}

let k = 0;
const failed = [];
await Promise.all(
  Array.from({ length: concurrency }, async () => {
    while (k < urls.length) {
      const url = urls[k++];
      const why = await check(url);
      if (why) failed.push(`${url}  ${why}`);
    }
  }),
);
console.log(`${urls.length - failed.length}/${urls.length} recitation files found for ${verses.length} verses`);
if (failed.length) {
  console.log(failed.sort().join("\n"));
  process.exitCode = 1;
}
