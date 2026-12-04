import Link from "next/link";
import { getStaffRole } from "@/lib/require-role";
import { loadTemplates, MIGRATION_HINT } from "@/lib/employee-day-store";
import { buttonSecondaryClass, headingClass, subTextClass } from "../../ui";
import TemplateForm from "./TemplateForm";
import NewProcedure from "./NewProcedure";

export const dynamic = "force-dynamic";

export default async function ProceduresPage() {
  const role = await getStaffRole();
  if (role !== "owner" && role !== "office") return <p className={subTextClass}>Not allowed.</p>;
  const { templates, migration } = await loadTemplates();

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className={headingClass}>Procedures</h1>
          <p className={subTextClass}>
            These are the steps and the questions for a day text. A job uses the procedure whose keywords show up in the notes, otherwise the one for its job type. Edit them to match how you do the work. Prices do not belong here.
          </p>
        </div>
        <Link href="/employee-day" className={buttonSecondaryClass}>
          Back to the day
        </Link>
      </div>
      {migration && <p className="rounded-lg border border-gold/40 bg-gold/10 p-3 text-sm text-gold">{MIGRATION_HINT}</p>}
      {templates.map((template) => (
        <section key={template.slug} className="flex flex-col gap-2">
          <h2 className="font-display text-lg font-bold">{template.name}</h2>
          <TemplateForm template={template} />
        </section>
      ))}
      <NewProcedure />
    </div>
  );
}
