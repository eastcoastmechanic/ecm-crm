import Image from "next/image";
import { COMPANY_PHONE_DISPLAY } from "@/lib/brand";
import { stripMoney, stripStopForEmployee } from "@/lib/employee-day";
import { isToken } from "@/lib/employee-day-send";
import { dateLabel, loadChecklistItems, loadPacketByToken } from "@/lib/employee-day-store";
import { supabase } from "@/lib/supabase";
import ChecklistForm from "./ChecklistForm";

export const metadata = {
  title: "Your day | East Coast Mechanical",
  robots: { index: false, follow: false },
};

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-navy text-g300">
      <header className="relative border-b border-white/6 bg-navy after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-gradient-to-r after:from-accent after:via-highlight after:to-transparent">
        <div className="mx-auto flex max-w-lg items-center gap-2.5 px-4 py-3">
          <Image src="/logo-mark.png" alt="ECM logo" width={40} height={34} className="shrink-0" />
          <div className="font-display text-base font-bold tracking-wide text-white">East Coast Mechanical</div>
        </div>
      </header>
      <main className="mx-auto flex max-w-lg flex-col gap-5 px-4 py-6">{children}</main>
    </div>
  );
}

export default async function DayChecklistPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!isToken(token)) {
    return (
      <Shell>
        <p>This link isn&apos;t valid. Call the office at {COMPANY_PHONE_DISPLAY}.</p>
      </Shell>
    );
  }
  const packet = await loadPacketByToken(token);
  if (!packet) {
    return (
      <Shell>
        <p>This link isn&apos;t valid. Call the office at {COMPANY_PHONE_DISPLAY}.</p>
      </Shell>
    );
  }
  const [{ data: staff }, items] = await Promise.all([
    supabase.from("staff").select("name").eq("id", packet.staffId).maybeSingle(),
    loadChecklistItems(packet.id),
  ]);
  const name = (staff?.name as string | null)?.trim() || "Your day";
  const byStop = new Map<number, typeof items>();
  for (const item of items) {
    const list = byStop.get(item.stopPosition) ?? [];
    list.push(item);
    byStop.set(item.stopPosition, list);
  }

  return (
    <Shell>
      <div>
        <h1 className="font-display text-2xl font-extrabold tracking-wide text-white">
          {name} · {dateLabel(packet.workDate)}
        </h1>
        <p className="mt-1 text-sm">Tick the work and answer the questions. Prices are not on this page.</p>
      </div>
      {packet.stops.map(stripStopForEmployee).map((stop) => (
        <section key={stop.position} className="flex flex-col gap-3">
          <h2 className="text-lg font-bold text-white">
            {stop.position}. {stop.timeLabel} — {stop.templateName}
          </h2>
          <p className="text-base text-white">{stop.address}</p>
          {stop.mapsUrl && (
            <a href={stop.mapsUrl} className="text-base font-semibold text-highlight">
              Open in Maps
            </a>
          )}
          <p className="text-sm text-g100">
            {stop.customerName}
            {stop.customerPhone ? (
              <>
                {" "}
                · <a href={`tel:${stop.customerPhone.replace(/[^\d+]/g, "")}`} className="text-highlight">{stop.customerPhone}</a>
              </>
            ) : null}
          </p>
          <p className="whitespace-pre-wrap text-sm leading-relaxed">{stop.work}</p>
          <ol className="list-decimal space-y-1 pl-5 text-sm leading-relaxed text-g100">
            {stop.steps.map((step) => (
              <li key={step}>{step.replace(/^\d+\.\s/, "")}</li>
            ))}
          </ol>
          <ChecklistForm
            token={token}
            items={(byStop.get(stop.position) ?? []).map((row) => ({
              ...row,
              label: stripMoney(row.label),
              prompt: stripMoney(row.prompt),
            }))}
          />
        </section>
      ))}
    </Shell>
  );
}
