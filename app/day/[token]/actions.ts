"use server";

import { LIMITS, RATE_LIMITED_MESSAGE, allowAll, rateKey, requestIp, rule } from "@/lib/rate-limit-db";
import { isToken, saveChecklistAnswers } from "@/lib/employee-day-send";

export type ChecklistState = { error?: string; saved?: boolean };

export async function saveDayChecklist(_prev: ChecklistState, formData: FormData): Promise<ChecklistState> {
  const token = String(formData.get("token") ?? "");
  if (!isToken(token)) return { error: "This link isn't valid. Call the office." };
  if (!(await allowAll([rule(rateKey("token-link", "ip", await requestIp()), LIMITS.tokenLinkPerIp)]))) {
    return { error: RATE_LIMITED_MESSAGE };
  }
  const answers: { id: string; answer: string | null; done: boolean }[] = [];
  for (const [key, value] of formData.entries()) {
    if (!key.startsWith("answer:") || typeof value !== "string") continue;
    const id = key.slice("answer:".length);
    if (!isToken(id)) continue;
    const done = formData.get(`done:${id}`);
    answers.push({ id, answer: value, done: done === "yes" || done === "on" });
  }
  return saveChecklistAnswers({ token, answers });
}
