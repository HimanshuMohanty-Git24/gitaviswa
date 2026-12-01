// What kind of question is this? Used to tell the companion how to open its answer — explain a study question,
// acknowledge only a feeling the person actually expressed. No imports, so it runs under `node --test`.

export type AskIntent = "study" | "personal" | "grief" | "general";

// The person's own bereavement ("my father's death", "I lost my mum", "papa guzar gaye") — not a question about death in the text.
const KIN = "father|mother|dad|daddy|mom|mum|mummy|papa|maa|ma|parents?|son|daughter|child|baby|husband|wife|partner|fianc[eé]e?|brother|sister|friend|grand(?:father|mother|ma|pa)|nani|nana|dadi|dada|uncle|aunt|dog|cat|pet";
const BEREAVED = new RegExp(
  `\\b(my|our) (late )?(${KIN})('s)? (death|passing|funeral)\\b|\\b(my|our) (late )?(${KIN}) (has |had |just |recently )?(died|passed|is gone|was killed)\\b|\\b(lost|losing) (my|our) (${KIN})\\b|\\b(death|passing|loss) of (my|our) (${KIN})\\b|\\bi'?m (grieving|mourning)\\b|\\b(guzar gay[ei]|nahi rah[ei]|chal bas[ei])\\b`,
  "i",
);

const FEELINGS = "anxious|worried|scared|afraid|sad|angry|upset|lost|lonely|hurt|stressed|overwhelmed|depressed|confused|guilty|ashamed|hopeless|tired|exhausted|grieving|heartbroken|frustrated|jealous|restless|stuck|happy|grateful|calm|peaceful|excited";
const EXPRESSED = new RegExp(`\\b(i feel|i felt|i'?m feeling|i am feeling|i'?ve been feeling|makes me feel|i'?m (so |very |really |quite )?(${FEELINGS})|i am (so |very |really |quite )?(${FEELINGS})|i (lost|miss) (my|a) )|\\bmujhe\\b|\\bmain (bahut )?(pareshan|udaas|dukhi)\\b`, "i");
const STUDY = /^\s*(explain|what (does|do|is|are|was|were)|who (is|was|are)|define|meaning of|compare|difference between|summari[sz]e|translate|how does|how do .* (verse|chapter|gita|krishna|arjuna)|why does|which verse|tell me about|list)\b|\b(bg\s*)?\d{1,2}\.\d{1,2}\b|\bchapter \d{1,2}\b/i;

export function askIntent(question: string): AskIntent {
  const q = question.replace(/[’`]/g, "'");
  if (BEREAVED.test(q)) return "grief";
  if (EXPRESSED.test(q)) return "personal";
  if (STUDY.test(q)) return "study";
  return "general";
}

/** A short instruction appended to the retrieved context; visible, bounded, and never about the person's inner state. */
export function intentNote(intent: AskIntent): string {
  if (intent === "study") return "This is a study question. Begin by explaining it directly. Do not describe or guess the asker's feelings.";
  if (intent === "grief")
    return "The person is grieving someone they lost. Be gentle and short: an opening of 2–3 sentences and at most three bullets in each section. In “What the Gita says”, use verses that console, such as [BG 2.20] and [BG 2.22] if they are in the context. Never quote a line telling the listener not to grieve (Krishna says it to Arjuna often in chapter 2, e.g. [BG 2.11], [BG 2.13], [BG 2.27], [BG 2.30]); if a consoling verse ends that way, quote only the consoling part. Never tell them what to believe about the one they lost.";
  if (intent === "personal") return "The person has shared something personal. Acknowledge only what they actually said, tentatively, then offer the Gita's perspective as something to consider, not a verdict.";
  return "Answer the question as asked. Do not describe or guess the asker's feelings unless they stated them.";
}

/** Short, referential questions ("why?", "what about that?") lean on what was just discussed. */
export const isFollowUp = (question: string) => {
  const q = question.trim().toLowerCase();
  return q.split(/\s+/).length <= 7 || /\b(this|that|it|these|those|the verse|the above|you said|earlier)\b/.test(q) || /^(why|how|and|but|so|what about)\b/.test(q);
};
