// Public, open-source Bhagavad Gita data sources — ordered mirrors per file.
// Primary: gita/gita (The Gita Initiative, Unlicense) — 701 entries (700 canonical + 13.1 Arjuna's question).
// Mirror:  praneshp1org/Bhagavad-Gita-JSON-data — a verbatim re-publication of the same dataset.
// Supplemental per-verse fallback: vedicscriptures/bhagavad-gita (per-śloka JSON with many commentaries).

const GH = (repo, branch, file) => [
  `https://raw.githubusercontent.com/${repo}/${branch}/${file}`,
  `https://github.com/${repo}/raw/${branch}/${file}`,
  `https://cdn.jsdelivr.net/gh/${repo}@${branch}/${file}`,
];

const gitaFile = (file) => [
  ...GH("gita/gita", "main", `data/${file}`),
  ...GH("praneshp1org/Bhagavad-Gita-JSON-data", "main", file),
  ...GH("praneshp1org/Bhagavad-Gita-JSON-data", "master", file),
];

export const SOURCES = {
  verses: gitaFile("verse.json"),
  chapters: gitaFile("chapters.json"),
  translations: gitaFile("translation.json"),
  commentaries: gitaFile("commentary.json"),
  authors: gitaFile("authors.json"),
};

export const VEDIC_SCRIPTURES_SLOK = (c, v) => [
  `https://raw.githubusercontent.com/vedicscriptures/bhagavad-gita/main/slok/bhagavadgita_chapter_${c}_slok_${v}.json`,
  `https://vedicscriptures.github.io/bhagavad-gita/${c}/${v}/`,
];

// Verses that holy-bhagavad-gita.org recites together in one recording: its page /chapter/1/verse/4-6/ has the
// audio 001_004-006.mp3, and 001_005.mp3 does not exist (issue #1). Read from the site's 18 chapter pages on
// 2026-12-08: 49 groups covering 110 verses. The other 591 verses each have their own file.
// `npm run data:verify-audio` checks every URL against the site.
export const RECITATION_GROUPS = {
  1: ["4-6", "16-18", "21-22", "29-31", "32-33", "34-35", "36-37", "38-39", "45-46"],
  2: ["42-43"],
  3: ["1-2", "20-21"],
  4: ["29-30"],
  5: ["8-9", "27-28"],
  6: ["12-13", "24-25", "41-42"],
  8: ["1-2", "9-10", "23-26"],
  9: ["7-8", "16-17"],
  10: ["4-5", "12-13", "16-17"],
  11: ["10-11", "26-27", "28-29", "41-42", "52-53"],
  12: ["3-4", "6-7", "13-14", "18-19"],
  13: ["8-12"],
  14: ["3-4", "11-13", "14-15", "22-23", "24-25"],
  15: ["3-4"],
  16: ["1-3", "13-15", "19-20"],
  17: ["5-6", "26-27"],
  18: ["15-16", "51-53"],
};

/** The verses recited in the same recording as c.v: [first, last] (first === last for a verse on its own). */
export function recitationSpan(c, v) {
  for (const g of RECITATION_GROUPS[c] || []) {
    const [a, b] = g.split("-").map(Number);
    if (v >= a && v <= b) return [a, b];
  }
  return [v, v];
}

const pad3 = (n) => String(n).padStart(3, "0");

// Per-verse Sanskrit recitation (Swami Mukundananda's holy-bhagavad-gita.org, same 701-verse numbering).
export const VERSE_AUDIO = (c, v) => {
  const [a, b] = recitationSpan(c, v);
  return [`https://www.holy-bhagavad-gita.org/media/audios/${pad3(c)}_${pad3(a)}${b > a ? `-${pad3(b)}` : ""}.mp3`];
};

// Chapter-length open recitations on archive.org (fallback for continuous chapter mode).
export const ARCHIVE_ITEMS = [
  { id: "bhagavad-gita-chanting", match: (name, c) => new RegExp(`^\\d+_CHAPTER-${c}\\.mp3$`, "i").test(name) },
  {
    id: "Gita_Chanting",
    match: (name, c) => new RegExp(`^${String(c).padStart(2, "0")}_.*Yog`, "i").test(name),
  },
];

export const SOURCE_CREDITS = [
  { name: "The Gita Initiative — gita/gita", url: "https://github.com/gita/gita", license: "Unlicense" },
  { name: "Bhagavad-Gita-JSON-data (mirror)", url: "https://github.com/praneshp1org/Bhagavad-Gita-JSON-data", license: "see repository" },
  { name: "vedicscriptures/bhagavad-gita (supplemental)", url: "https://github.com/vedicscriptures/bhagavad-gita", license: "GPL-3.0" },
  { name: "Holy Bhagavad Gita (Swami Mukundananda) — verse recitations", url: "https://www.holy-bhagavad-gita.org", license: "streamed from source" },
  { name: "Internet Archive — Bhagavad Gita Chanting", url: "https://archive.org/details/bhagavad-gita-chanting", license: "see item" },
];
