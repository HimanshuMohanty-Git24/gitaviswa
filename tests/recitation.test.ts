// Recitations: holy-bhagavad-gita.org records some neighbouring verses together (001_004-006.mp3), and a verse in
// such a group has no file of its own (issue #1). The table must fit the 701 numbering and the shipped data must use it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { RECITATION_GROUPS, VERSE_AUDIO, recitationSpan } from "../scripts/lib/sources.mjs";

const COUNTS = [47, 72, 43, 42, 29, 47, 30, 28, 34, 42, 55, 20, 35, 27, 20, 24, 28, 78];
const file = (c: number, v: number) => VERSE_AUDIO(c, v)[0].split("/").pop();

test("groups are ordered, do not overlap and stay inside their chapter", () => {
  let verses = 0;
  for (const [c, groups] of Object.entries(RECITATION_GROUPS) as [string, string[]][]) {
    let after = 0;
    for (const g of groups) {
      const [a, b] = g.split("-").map(Number);
      assert.ok(a > after && b > a && b <= COUNTS[Number(c) - 1], `${c}.${g}`);
      after = b;
      verses += b - a + 1;
    }
  }
  assert.equal(verses, 110);
});

test("a verse in a group plays the group's recording; other verses keep their own", () => {
  assert.deepEqual(recitationSpan(1, 5), [4, 6]);
  assert.equal(file(1, 4), "001_004-006.mp3");
  assert.equal(file(1, 6), "001_004-006.mp3");
  assert.equal(file(1, 7), "001_007.mp3");
  assert.equal(file(13, 10), "013_008-012.mp3");
  assert.equal(file(2, 47), "002_047.mp3");
  assert.equal(file(18, 78), "018_078.mp3");
});

test("the shipped verses use exactly these recordings", () => {
  const { verses } = JSON.parse(readFileSync("public/data/gita-verses.json", "utf8")) as { verses: { ref: string; chapter: number; verse: number; audio: { verse: string[] } }[] };
  assert.equal(verses.length, 701);
  for (const v of verses) assert.deepEqual(v.audio.verse, VERSE_AUDIO(v.chapter, v.verse), v.ref);
  assert.equal(new Set(verses.map((v) => v.audio.verse[0])).size, 640);
});
