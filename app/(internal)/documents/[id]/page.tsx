import { notFound, redirect } from "next/navigation";
import { headers } from "next/headers";
import { supabase } from "@/lib/supabase";
import { signStoredPhotos } from "@/lib/photo-urls";
import type { AssessmentItem } from "@/lib/assessment-report-pdf";
import SendDocumentForm from "./SendDocumentForm";
import PaymentLinkButton from "./PaymentLinkButton";
import AssessmentDetail from "./AssessmentDetail";
import WarrantyDetail from "./WarrantyDetail";
import MassSaveRebateDetail from "./MassSaveRebateDetail";
import ContractDetail from "./ContractDetail";
import LineItemsEditor from "./LineItemsEditor";
import EditCustomerForm from "../../customers/[id]/EditCustomerForm";
import DocumentDeleteButton from "../DocumentDeleteButton";
import { headingClass, subTextClass, buttonSecondaryClass } from "../../ui";
import { selectedTier, TIER_LABEL } from "@/lib/estimate-tier";
import { etDateKey, formatEtDate, formatEtShortDateTime } from "@/lib/tz";
import RecordPaymentForm from "./RecordPaymentForm";
import PauseRemindersForm from "./PauseRemindersForm";
import { paymentMethodLabel, isPaymentSource } from "@/lib/payment-source";

type LineItem = {
  category: string;
  description: string;
  price_book_item_name: string | null;
  qty: number;
  unit: string;
  good: number | null;
  better: number | null;
  best: number | null;
  notes: string | null;
  cost?: number | null;
};

const typeLabel: Record<string, string> = {
  estimate: "Estimate",
  invoice: "Invoice",
  proposal: "Proposal",
};

function formatPrice(value: number | null) {
  if (value === null) return "—";
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value);
}

/**
 * Profit on the Better tier only (Better is the operative sell price
 * everywhere else in the CRM — totals, portal, PDFs). Items with no cost on
 * file are excluded from the cost sum but flagged via `incomplete`, so the
 * number reads as "profit on what we know" rather than silently pretending
 * unpriced items cost nothing.
 */
function computeProfit(items: LineItem[]) {
  let revenue = 0;
  let cost = 0;
  let incomplete = false;
  for (const item of items) {
    const sell = item.better ?? 0;
    revenue += sell * item.qty;
    if (item.cost === null || item.cost === undefined) {
      incomplete = incomplete || sell > 0;
      continue;
    }
    cost += item.cost * item.qty;
  }
  const profit = revenue - cost;
  const margin = revenue > 0 ? (profit / revenue) * 100 : 0;
  return { revenue, cost, profit, margin, incomplete };
}

// Owner-only — never rendered for other roles, and reads nothing that the
// customer-facing PDF (lib/pdf.tsx) or portal (/portal/documents) touch.
function ProfitCard({ items }: { items: LineItem[] }) {
  const { revenue, cost, profit, margin, incomplete } = computeProfit(items);
  return (
    <div className="rounded-xl border border-gold/30 bg-gold/5 p-4">
      <div className="text-[10px] font-bold uppercase tracking-wide text-gold">
        Profit — internal only, not visible to the customer
      </div>
      <div className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div>
          <div className="text-[10px] uppercase tracking-wide text-g300">Revenue (Better)</div>
          <div className="font-display text-lg font-extrabold">{formatPrice(revenue)}</div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-wide text-g300">Cost</div>
          <div className="font-display text-lg font-extrabold">{formatPrice(cost)}</div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-wide text-g300">Profit</div>
          <div className="font-display text-lg font-extrabold text-gold">{formatPrice(profit)}</div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-wide text-g300">Margin</div>
          <div className="font-display text-lg font-extrabold text-gold">{margin.toFixed(1)}%</div>
        </div>
      </div>
      {incomplete && (
        <p className="mt-2 text-xs text-g300">
          One or more line items have no cost on file — add it in the Cost column below (or on the
          price book item) for a complete number. Unpriced items count as $0 cost here, so this
          understates true cost until filled in.
        </p>
      )}
    </div>
  );
}

export default async function DocumentPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const canSeeProfit = (await headers()).get("x-staff-role") === "owner";

  const { data: doc, error } = await supabase
    .from("documents")
    // Full customer record, not just the display fields: the header lets you
    // edit the customer inline (e.g. adding a missing email so the document
    // can actually be sent) without leaving the document.
    .select(
      "*, customers(id, name, email, phone, billing_address, notes, sms_consent), properties(address)"
    )
    .eq("id", id)
    .single();

  if (error || !doc) notFound();

  if (doc.type === "pm_report") {
    const checklistId = (doc.line_items as { checklist_id?: string } | null)?.checklist_id;
    if (checklistId) redirect(`/pm/${checklistId}/report`);
    notFound();
  }

  if (doc.type === "assessment") {
    // Assessment photos live in a private bucket and hang off each item, so
    // they're signed here — AssessmentDetail is a client component and can't
    // reach storage itself.
    const lineItems = doc.line_items as { items: AssessmentItem[]; overall_summary: string };
    const signedDoc = {
      ...doc,
      line_items: {
        ...lineItems,
        items: await Promise.all(
          (lineItems?.items ?? []).map(async (item) => ({
            ...item,
            photos: await signStoredPhotos(item.photos ?? []),
          }))
        ),
      },
    };
    return <AssessmentDetail doc={signedDoc} hasEmail={!!doc.customers?.email} />;
  }

  if (doc.type === "warranty") {
    return <WarrantyDetail doc={doc} hasEmail={!!doc.customers?.email} />;
  }

  if (doc.type === "mass_save_rebate") {
    return <MassSaveRebateDetail doc={doc} />;
  }

  if (doc.type === "contract") {
    const { data: contractJobs } = await supabase.from("jobs").select("id").eq("document_id", doc.id).limit(1);
    return <ContractDetail doc={doc} hasEmail={!!doc.customers?.email} hasJob={(contractJobs?.length ?? 0) > 0} />;
  }

  const rawLineData = doc.line_items as {
    items?: LineItem[];
    brand?: { good: string | null; better: string | null; best: string | null };
    mass_save_eligible?: boolean;
    mass_save_note?: string | null;
    totals?: { good: number; better: number; best: number };
    option_label?: string | null;
    pricing_mode?: "tiered" | "flat";
  } | null;

  // Some older rows predate the totals/items shape (created before this
  // schema was finalized) — fall back rather than crash the page.
  const lineData = {
    items: rawLineData?.items ?? [],
    brand: rawLineData?.brand ?? { good: null, better: null, best: null },
    mass_save_eligible: rawLineData?.mass_save_eligible ?? false,
    mass_save_note: rawLineData?.mass_save_note ?? null,
    totals: rawLineData?.totals ?? { good: 0, better: 0, best: 0 },
    option_label: rawLineData?.option_label ?? null,
    pricing_mode: rawLineData?.pricing_mode ?? "tiered",
  };
  const isFlat = lineData.pricing_mode === "flat";
  const chosen = selectedTier(lineData.pricing_mode, doc.selected_tier);

  return (
    <div className="flex flex-col gap-8">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className={headingClass}>
            {doc.doc_number} — {typeLabel[doc.type]}
          </h1>
          {lineData.option_label && (
            <span className="mt-1 inline-block rounded-full border border-accent/30 bg-accent/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-accent">
              {lineData.option_label}
            </span>
          )}
          <p className={subTextClass}>
            {doc.customers?.id ? (
              <a href={`/customers/${doc.customers.id}`} className="underline hover:text-white">
                {doc.customers.name}
              </a>
            ) : (
              doc.customers?.name
            )}
            {doc.properties?.address ? ` · ${doc.properties.address}` : ""}
            {" · "}
            {formatEtDate(doc.created_at)}
          </p>
          {doc.customers?.id && <EditCustomerForm customer={doc.customers} />}
        </div>
        <div className="flex flex-shrink-0 flex-wrap items-center justify-end gap-2">
          {doc.type === "estimate" && doc.status === "approved" && (
            <a href={`/documents/contract/new?from=${doc.id}`} className={buttonSecondaryClass}>
              Create Contract
            </a>
          )}
          <a
            href={`/documents/${doc.id}/pdf`}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonSecondaryClass}
          >
            Download PDF
          </a>
          {doc.type === "invoice" && doc.status !== "paid" && <PaymentLinkButton id={doc.id} />}
          <DocumentDeleteButton id={doc.id} label={typeLabel[doc.type] ?? "Document"} />
          {doc.customers?.email ? (
            <SendDocumentForm id={doc.id} label="Send to Customer" />
          ) : (
            <span className={subTextClass}>
              No customer email on file — use Edit to add one
            </span>
          )}
        </div>
      </div>
      {doc.status === "sent" && doc.sent_at && (
        <p className={subTextClass}>Sent {formatEtShortDateTime(doc.sent_at)}</p>
      )}
      {doc.type === "invoice" && doc.status === "paid" && (
        <p className={subTextClass}>
          Paid{doc.paid_at ? ` ${formatEtDate(doc.paid_at)}` : ""}
          {isPaymentSource(doc.payment_source ?? "") ? ` by ${paymentMethodLabel(doc.payment_source)}` : ""}
          {doc.payment_reference ? ` · ${doc.payment_reference}` : ""}
        </p>
      )}
      {doc.type === "invoice" && (
        <RecordPaymentForm
          id={doc.id}
          total={doc.total}
          todayKey={etDateKey()}
          paid={doc.status === "paid"}
          receiptSent={!!doc.receipt_sent_at}
        />
      )}
      {doc.type === "invoice" && (
        <PauseRemindersForm
          id={doc.id}
          paused={doc.reminders_paused === true || !!doc.reminders_paused_at}
          paid={doc.status === "paid"}
        />
      )}

      {lineData.mass_save_eligible && (
        <div className="rounded-xl border border-green/30 bg-green-l/10 p-4">
          <div className="text-xs font-bold uppercase tracking-wide text-green">
            MassSave Eligible
          </div>
          <p className="mt-1 text-sm text-white">{lineData.mass_save_note}</p>
        </div>
      )}

      {isFlat ? (
        <div className="rounded-xl border border-blue bg-blue/20 p-4 text-center sm:w-64">
          <div className="text-[10px] font-bold uppercase tracking-wide text-g300">Total</div>
          <div className="mt-1 font-display text-xl font-extrabold">
            {formatPrice(lineData.totals.better)}
          </div>
          <div className="mt-1 text-xs text-g300">{lineData.brand?.better || "—"}</div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {(["good", "better", "best"] as const).map((tier) => (
            <div
              key={tier}
              className={`rounded-xl border p-4 text-center ${
                tier === chosen
                  ? "border-green bg-green-l/10"
                  : tier === "better"
                  ? "border-blue bg-blue/20"
                  : tier === "best"
                    ? "border-accent/40 bg-accent/10"
                    : "border-white/8 bg-white/3"
              }`}
            >
              <div className="text-[10px] font-bold uppercase tracking-wide text-g300">
                {tier === chosen ? `${TIER_LABEL[tier]}: customer picked` : tier === "better" ? "Better ★" : tier}
              </div>
              <div className="mt-1 font-display text-xl font-extrabold">
                {formatPrice(lineData.totals[tier])}
              </div>
              <div className="mt-1 text-xs text-g300">{lineData.brand?.[tier] || "—"}</div>
            </div>
          ))}
        </div>
      )}

      {canSeeProfit && <ProfitCard items={lineData.items} />}

      <LineItemsEditor
        documentId={doc.id}
        status={doc.status}
        items={lineData.items}
        pricingMode={lineData.pricing_mode}
        docType={doc.type}
        selectedTier={chosen}
        canSeeProfit={canSeeProfit}
      />

      <details className="rounded-xl border border-white/8 bg-white/3 p-4">
        <summary className="cursor-pointer text-xs font-bold uppercase tracking-wide text-g300">
          Original request
        </summary>
        <p className="mt-2 text-sm text-white whitespace-pre-wrap">{doc.raw_request}</p>
      </details>
    </div>
  );
}
