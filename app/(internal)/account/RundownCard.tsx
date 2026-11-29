"use client";

import { useActionState, useState, useTransition } from "react";
import SubmitButton from "../SubmitButton";
import { buttonClass, buttonSecondaryClass, errorClass, inputClass, itemSubClass, subTextClass } from "../ui";
import { createRundownPlanner, setQuoSending, syncRundownNow, type RundownActionState } from "./rundown-actions";

export type RundownOverview = {
  tableMissing: boolean;
  planReady: boolean;
  groupMade: boolean;
  lastPullAt: string | null;
  lastError: string | null;
  latestRun: { bot: string; run_date: string; received_at: string; item_count: number } | null;
  /** Open items per Planner column (bucket id), so text drafts count under Texts to approve. */
  openBySection: Record<string, number>;
  waitingToPush: number;
  pushErrors: number;
  /** Sending approved text cards through Quo (SQL 0089). */
  quo: {
    columnsReady: boolean;
    enabledAt: string | null;
    /** Whether the settings exist. Never their values. */
    apiKeySet: boolean;
    fromSet: boolean;
    sentToday: number;
    /** Refused or failed for good today (New York day). */
    refusedToday: number;
  };
};

function QuoSending({ quo, planReady }: { quo: RundownOverview["quo"]; planReady: boolean }) {
  const [state, setState] = useState<RundownActionState>(null);
  const [saving, startSave] = useTransition();
  const on = Boolean(quo.enabledAt);
  const toggle = (enabled: boolean) =>
    startSave(async () => {
      setState(await setQuoSending(enabled));
    });

  return (
    <div className="flex flex-col gap-2 border-t border-white/10 pt-3">
      <div className="text-white">Send approved texts through Quo</div>
      <p className={subTextClass}>
        When on, completing a card in &quot;Texts to approve&quot; texts the wording between the lines on the card (your
        edit wins) from your Quo number, to the phone on the customer&apos;s CRM record. Only customers with text consent
        who haven&apos;t opted out. Each card sends once. Cards completed before you turn this on are never sent.
      </p>
      {!quo.columnsReady ? (
        <p className={itemSubClass}>Run SQL 0089 first, then this switch turns on.</p>
      ) : (
        <>
          <div className={itemSubClass}>
            {on ? `On since ${when(quo.enabledAt)}.` : "Off. Completing a text card sends nothing."} QUO_API_KEY{" "}
            {quo.apiKeySet ? "set" : "not set"} · QUO_FROM_NUMBER{" "}
            {quo.fromSet ? "set" : "not set (used only if the Quo workspace has exactly one number)"}.
          </div>
          <div className={itemSubClass}>
            Today: {quo.sentToday} sent via Quo, {quo.refusedToday} not sent.
          </div>
          <button
            type="button"
            disabled={saving || !planReady}
            className={`${on ? buttonSecondaryClass : buttonClass} w-fit`}
            onClick={() => toggle(!on)}
          >
            {saving ? "Saving…" : on ? "Turn off Quo sending" : "Turn on Quo sending"}
          </button>
        </>
      )}
      {state?.error && (
        <p role="alert" className={errorClass}>
          {state.error}
        </p>
      )}
      {state?.message && <p className={itemSubClass}>{state.message}</p>}
    </div>
  );
}

// Board order, left to right (same as RUNDOWN_BUCKETS in lib/rundown-rules.ts).
const SECTION_NAMES: Record<string, string> = {
  waiting: "Waiting on me",
  texts: "Texts to approve",
  money: "Money / admin",
  next: "Next actions",
  conflict: "Conflicts",
  happened: "What happened",
};

const when = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString("en-US", {
        timeZone: "America/New_York",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : "never";

export default function RundownCard({ overview, defaultSignIn }: { overview: RundownOverview; defaultSignIn: string }) {
  const [state, action] = useActionState<RundownActionState, FormData>(createRundownPlanner, null);
  const [syncState, setSyncState] = useState<RundownActionState>(null);
  const [syncing, startSync] = useTransition();

  if (overview.tableMissing) {
    return <p className={subTextClass}>Run SQL 0087 first, then this card turns on.</p>;
  }

  return (
    <div className="flex flex-col gap-4">
      <p className={subTextClass}>
        Grok&apos;s nightly rundown as a Planner board only you can see (a private Microsoft 365 group with you as the
        only member, separate from the Jobs plan techs use). Grok posts it with its bot key; cards update in place,
        nothing piles up twice, and a card you complete stays complete.
      </p>

      {!overview.planReady ? (
        <form action={action} className="flex flex-col gap-2">
          <label className={itemSubClass} htmlFor="rundown-sign-in">
            Your Microsoft sign-in (the owner account to add as the only member)
          </label>
          <input
            id="rundown-sign-in"
            name="sign_in"
            type="email"
            className={inputClass}
            defaultValue={state?.signIn ?? defaultSignIn}
            disabled={overview.groupMade}
            placeholder="you@yourcompany.com"
          />
          <SubmitButton className={`${buttonClass} w-fit`} pendingText="Setting up… (up to a minute)">
            {overview.groupMade ? "Finish Daily Rundown planner" : "Create Daily Rundown planner"}
          </SubmitButton>
        </form>
      ) : (
        <p className="text-white">ECM Daily Rundown planner is set up.</p>
      )}
      {state?.error && (
        <p role="alert" className={errorClass}>
          {state.error}
        </p>
      )}
      {state?.message && <p className={itemSubClass}>{state.message}</p>}

      <div className="flex flex-col gap-1">
        <div className={itemSubClass}>
          Latest run:{" "}
          {overview.latestRun
            ? `${overview.latestRun.run_date} from ${overview.latestRun.bot}, ${overview.latestRun.item_count} items, received ${when(overview.latestRun.received_at)}`
            : "none yet"}
        </div>
        <div className={itemSubClass}>
          Open:{" "}
          {Object.keys(SECTION_NAMES)
            .map((s) => `${SECTION_NAMES[s]} ${overview.openBySection[s] ?? 0}`)
            .join(" · ")}
        </div>
        {overview.planReady && (
          <div className={itemSubClass}>
            Last read from Planner: {when(overview.lastPullAt)}. Waiting to write: {overview.waitingToPush}
            {overview.pushErrors > 0 ? `, ${overview.pushErrors} with errors (retried hourly)` : ""}.
          </div>
        )}
        {overview.lastError && <p className={errorClass}>{overview.lastError}</p>}
      </div>

      {overview.planReady && (
        <button
          type="button"
          disabled={syncing}
          className={`${buttonSecondaryClass} w-fit`}
          onClick={() =>
            startSync(async () => {
              setSyncState(await syncRundownNow());
            })
          }
        >
          {syncing ? "Syncing…" : "Sync with Planner now"}
        </button>
      )}
      {syncState?.error && <p className={errorClass}>{syncState.error}</p>}
      {syncState?.message && <p className={itemSubClass}>{syncState.message}</p>}

      <QuoSending quo={overview.quo} planReady={overview.planReady} />
    </div>
  );
}
