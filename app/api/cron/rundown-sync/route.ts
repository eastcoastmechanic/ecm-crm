import { NextResponse } from "next/server";
import { cronAuthorized } from "@/lib/cron-auth";
import { syncRundownPlanner } from "@/lib/rundown-planner";
import { shouldRetryFailedPushes } from "@/lib/rundown-done";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Every 5 minutes. Reads back cards Josh completed on the ECM Daily Rundown plan (one list
// call), writes each completion into the CRM once (job note or /log), and writes any card
// still waiting. Cards whose Planner write failed are retried only on the :40 run, once an
// hour. Two runs at once are safe: every write is conditional or keyed by the item id.
export async function GET(request: Request) {
  if (!cronAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const summary = await syncRundownPlanner({ retryFailed: shouldRetryFailedPushes(new Date()) });
  return NextResponse.json({ ok: true, ...summary });
}
