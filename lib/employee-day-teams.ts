// Teams delivery for an employee day. Tries a Graph chat to the person, then a
// Graph channel, then an incoming webhook. The first one that accepts the card
// wins. Nothing here reads or logs a webhook URL.

import { GRAPH_BASE, graphConfigured, graphFetch } from "@/lib/graph-auth";
import { employeeDayCard, teamsRoutes, type DayMessageInput, type TeamsRoute } from "@/lib/employee-day";

const WEBHOOK_MS = 5_000;

export function employeeTeamsEnv(employeeUpn: string | null) {
  return {
    graphConfigured: graphConfigured(),
    employeeUpn: employeeUpn?.trim() || null,
    senderUpn: process.env.TEAMS_CHAT_SENDER_UPN?.trim() || null,
    teamId: process.env.TEAMS_EMPLOYEE_TEAM_ID?.trim() || null,
    channelId: process.env.TEAMS_EMPLOYEE_CHANNEL_ID?.trim() || null,
    employeeWebhook: Boolean(process.env.TEAMS_WEBHOOK_EMPLOYEE_DAY?.trim()),
    dispatchWebhook: Boolean(process.env.TEAMS_WEBHOOK_DISPATCH?.trim()),
  };
}

export function employeeTeamsPlan(employeeUpn: string | null): TeamsRoute[] {
  return teamsRoutes(employeeTeamsEnv(employeeUpn));
}

async function graphUserId(upn: string): Promise<string | null> {
  const res = await graphFetch(`/users/${encodeURIComponent(upn)}?$select=id`);
  if (!res.ok) return null;
  const json = (await res.json()) as { id?: string };
  return json.id ?? null;
}

function graphMessage(card: Record<string, unknown>) {
  return {
    body: { contentType: "html", content: `<attachment id="day"></attachment>` },
    attachments: [
      {
        id: "day",
        contentType: "application/vnd.microsoft.card.adaptive",
        content: JSON.stringify(card),
      },
    ],
  };
}

async function postGraphChat(employeeUpn: string, senderUpn: string, card: Record<string, unknown>): Promise<string | null> {
  const [employeeId, senderId] = await Promise.all([graphUserId(employeeUpn), graphUserId(senderUpn)]);
  if (!employeeId || !senderId) return "Couldn't find that Teams sign-in in Microsoft.";
  if (employeeId === senderId) return "The employee and the sender are the same Microsoft account.";
  const chatRes = await graphFetch("/chats", {
    method: "POST",
    body: JSON.stringify({
      chatType: "oneOnOne",
      members: [employeeId, senderId].map((id) => ({
        "@odata.type": "#microsoft.graph.aadUserConversationMember",
        roles: ["owner"],
        "user@odata.bind": `${GRAPH_BASE}/users('${id}')`,
      })),
    }),
  });
  if (!chatRes.ok) return `Teams chat was refused (${chatRes.status}).`;
  const chat = (await chatRes.json()) as { id?: string };
  if (!chat.id) return "Teams didn't return a chat.";
  const msgRes = await graphFetch(`/chats/${chat.id}/messages`, {
    method: "POST",
    body: JSON.stringify(graphMessage(card)),
  });
  if (!msgRes.ok) return `Teams didn't take the chat message (${msgRes.status}).`;
  return null;
}

async function postGraphChannel(teamId: string, channelId: string, card: Record<string, unknown>): Promise<string | null> {
  const res = await graphFetch(`/teams/${teamId}/channels/${channelId}/messages`, {
    method: "POST",
    body: JSON.stringify(graphMessage(card)),
  });
  if (!res.ok) return `Teams channel was refused (${res.status}).`;
  return null;
}

async function postWebhook(
  envKey: "TEAMS_WEBHOOK_EMPLOYEE_DAY" | "TEAMS_WEBHOOK_DISPATCH",
  card: Record<string, unknown>,
  title: string,
  text: string,
  url: string
): Promise<string | null> {
  const webhook = process.env[envKey];
  if (!webhook) return "Teams webhook is not set.";
  try {
    const res = await fetch(webhook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(WEBHOOK_MS),
      body: JSON.stringify({
        title,
        text,
        url,
        type: "message",
        attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", content: card }],
      }),
    });
    if (!res.ok) return `Teams webhook failed (${res.status}).`;
    return null;
  } catch (err) {
    return err instanceof Error && err.name === "TimeoutError" ? "Teams webhook didn't answer in time." : "Teams webhook couldn't be reached.";
  }
}

/**
 * Posts the card. `employeeUpn` is the person's Microsoft sign-in. A miss falls
 * through to the next route. The returned `via` is graph_chat, graph_channel,
 * or webhook.
 */
export async function deliverEmployeeTeams(input: DayMessageInput & { message: string; employeeUpn: string | null }): Promise<
  { ok: true; via: string } | { ok: false; error: string }
> {
  const routes = employeeTeamsPlan(input.employeeUpn);
  if (routes.length === 0) {
    return { ok: false, error: "Teams isn't set up. Add TEAMS_CHAT_SENDER_UPN, a team and channel, or TEAMS_WEBHOOK_EMPLOYEE_DAY." };
  }
  const card = employeeDayCard(input);
  const title = `${input.employeeName} — ${input.dateLabel}`;
  const errors: string[] = [];
  for (const route of routes) {
    try {
      let error: string | null = null;
      switch (route.kind) {
        case "graph_chat":
          error = await postGraphChat(input.employeeUpn ?? "", route.senderUpn, card);
          break;
        case "graph_channel":
          error = await postGraphChannel(route.teamId, route.channelId, card);
          break;
        case "webhook":
          error = await postWebhook(route.envKey, card, title, input.message, input.checklistUrl);
          break;
        default: {
          const neverRoute: never = route;
          return { ok: false, error: `Unknown Teams route ${String(neverRoute)}` };
        }
      }
      if (!error) return { ok: true, via: route.kind };
      errors.push(error);
    } catch {
      errors.push(route.kind === "webhook" ? "Teams webhook couldn't be reached." : "Microsoft didn't answer.");
    }
  }
  return { ok: false, error: errors[errors.length - 1] ?? "Teams didn't take the message." };
}
