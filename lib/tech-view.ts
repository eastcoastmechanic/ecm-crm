/**
 * What a tech may read about a job in words: a short description and notes typed in the app.
 * Bots copy whole calls, texts and emails onto jobs and the Field Board. Those are for the
 * owner and office only.
 */

export const FIELD_BOARD_LINE = "[Field Board ";

/** Notes typed in the app by staff. Bots can't use this source: the Field Board API stamps a bot's own name. */
export const STAFF_NOTE_SOURCE = "crm-field";

const MONEY = /\$|\b\d+\.\d\d\b|\b(prices?|priced|pricing|costs?|quoted?|estimates?|deposits?|paid|unpaid|owe[sd]?|invoices?|bills?|billed|balance|ballpark|rebates?|payments?|contract price)\b/i;
const CONVERSATION = /["“”]|\b(said|says|told|asked|spoke|texted|texts?|called|calls|emailed|emails?|voicemails?|vm|quo|replied|reply|replies|on call|phone call|court)\b|\d\s?[ap]m et\b/i;

/** "[12/02 Docs] ..." and "[Imported 11/5 ...]": a bot's filing remarks, not a description. */
const FILING = /^\s*\[(imported\b|\d+\/\d+)/i;

/**
 * jobs.notes starts as the typed description, then the Field Board adds "[Field Board ...]"
 * entries with whole conversations under it. A tech gets the part before those, without any
 * line that names money or repeats a conversation. When in doubt a line is left out.
 */
export function techJobDescription(notes: string | null | undefined): string | null {
  if (!notes) return null;
  const lines: string[] = [];
  for (const line of notes.split(/\r?\n/)) {
    if (line.trimStart().startsWith(FIELD_BOARD_LINE)) break;
    if (!FILING.test(line) && !MONEY.test(line) && !CONVERSATION.test(line)) lines.push(line);
  }
  return lines.join("\n").trim() || null;
}
