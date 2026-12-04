import Link from "next/link";
import { supabase } from "@/lib/supabase";
import { getStaffRole } from "@/lib/require-role";
import { etDateKey, etDayRange, formatEtShortDateTime } from "@/lib/tz";
import { listOpenPlannerTasksSafe } from "@/lib/planner-connector";
import { stripMoney, tasksWithoutJobs } from "@/lib/employee-day";
import {
  checklistLink,
  dateLabel,
  loadDayJobs,
  loadEmployees,
  loadPacket,
  MIGRATION_HINT,
} from "@/lib/employee-day-store";
import { buttonSecondaryClass, headingClass, itemSubClass, itemTitleClass, subTextClass } from "../ui";
import DayEditor from "./DayEditor";
import { AddEmployee, StaffRow } from "./StaffForms";
import { AssignButton, BoardJobForm } from "./BoardJobForm";

export const dynamic = "force-dynamic";

const DELIVERY_LABEL = { sms: "Text", teams: "Teams", both: "Text and Teams" } as const;

export default async function EmployeeDayPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string; staff?: string }>;
}) {
  const role = await getStaffRole();
  if (role !== "owner" && role !== "office") return <p className={subTextClass}>Not allowed.</p>;

  const params = await searchParams;
  const workDate = params.date && /^\d{4}-\d{2}-\d{2}$/.test(params.date) ? params.date : etDateKey();
  const { employees, migration } = await loadEmployees();
  const active = employees.filter((employee) => employee.active);
  const staffId = active.some((employee) => employee.id === params.staff) ? (params.staff as string) : (active[0]?.id ?? "");
  const employee = active.find((row) => row.id === staffId) ?? null;

  const range = etDayRange(workDate);
  const [{ assigned, summaries }, packet, planner, events, customers, properties] = await Promise.all([
    staffId ? loadDayJobs(workDate, staffId) : Promise.resolve({ assigned: [], summaries: [] }),
    staffId ? loadPacket(staffId, workDate) : Promise.resolve(null),
    listOpenPlannerTasksSafe(),
    supabase
      .from("field_board_events")
      .select("id, title, body, created_at, job_id")
      .is("job_id", null)
      .gte("created_at", range.start.toISOString())
      .lt("created_at", range.end.toISOString())
      .order("created_at", { ascending: false })
      .limit(15),
    supabase.from("customers").select("id, name").order("name").limit(500),
    supabase.from("properties").select("id, customer_id, address").order("address").limit(800),
  ]);

  const dueTasks = planner.tasks.filter((task) => task.dueDateTime && etDateKey(new Date(task.dueDateTime)) === workDate);
  const dueIds = dueTasks.map((task) => task.id).filter(Boolean);
  const linkedJobs = dueIds.length
    ? await supabase.from("jobs").select("planner_task_id").in("planner_task_id", dueIds)
    : { data: [] as { planner_task_id: string | null }[], error: null };
  const openTasks = linkedJobs.error
    ? []
    : tasksWithoutJobs(
        dueTasks,
        (linkedJobs.data ?? []).map((row) => row.planner_task_id).filter((id): id is string => Boolean(id))
      );
  const gaps = [
    ...openTasks.map((task) => ({
      id: `planner-${task.id}`,
      title: task.title,
      notes: stripMoney([task.title, task.notes].filter(Boolean).join("\n")).slice(0, 2000),
    })),
    ...((events.data ?? []) as { id: string; title: string | null; body: string | null }[]).map((event) => ({
      id: event.id,
      title: event.title || "Field board note",
      notes: stripMoney([event.title, event.body].filter(Boolean).join("\n")).slice(0, 2000),
    })),
  ];
  const customerOptions = (customers.data ?? []).map((row) => ({ id: row.id as string, name: (row.name as string | null)?.trim() || "Unnamed customer" }));
  const propertyOptions = (properties.data ?? []).map((row) => ({
    id: row.id as string,
    customerId: row.customer_id as string,
    address: (row.address as string | null)?.trim() || "No address",
  }));
  const unassigned = summaries.filter((job) => job.assignedStaffId !== staffId);

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className={headingClass}>Employee day</h1>
          <p className={subTextClass}>
            Pick a person and a day. Build the text, read it, then press Send. Nothing goes out on its own, and the text never includes prices.
          </p>
        </div>
        <Link href="/employee-day/templates" className={buttonSecondaryClass}>
          Procedures
        </Link>
      </div>

      {migration && <p className="rounded-lg border border-gold/40 bg-gold/10 p-3 text-sm text-gold">{MIGRATION_HINT}</p>}

      <form className="flex flex-wrap items-end gap-3" method="get">
        <label className="flex flex-col gap-1 text-xs text-g300">
          Day (New York)
          <input type="date" name="date" defaultValue={workDate} className="rounded-lg border border-white/8 bg-white/4 px-3 py-2 text-sm text-white" />
        </label>
        <label className="flex flex-col gap-1 text-xs text-g300">
          Person
          <select name="staff" defaultValue={staffId} className="rounded-lg border border-white/8 bg-white/4 px-3 py-2 text-sm text-white">
            {active.length === 0 && <option value="">No active people</option>}
            {active.map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className={buttonSecondaryClass}>
          Show day
        </button>
      </form>

      {employee && (
        <section className="flex flex-col gap-4">
          <h2 className="font-display text-lg font-bold">
            {employee.name} · {dateLabel(workDate)} · {DELIVERY_LABEL[employee.delivery]}
          </h2>
          <p className={subTextClass}>
            {employee.phone ? `Mobile ${employee.phone}` : "No mobile yet"}
            {employee.teamsUpn ? ` · Teams ${employee.teamsUpn}` : ""}
          </p>

          <div className="flex flex-col gap-2">
            <h3 className={itemTitleClass}>Assigned this day</h3>
            {assigned.length === 0 && <p className={itemSubClass}>Nothing assigned yet.</p>}
            {summaries
              .filter((job) => job.assignedStaffId === staffId)
              .map((job) => (
                <div key={job.id} className="rounded-lg border border-white/8 bg-white/3 p-3">
                  <div className={itemTitleClass}>
                    {job.timeLabel} · {job.customer}
                  </div>
                  <div className={itemSubClass}>
                    {job.address}
                    {job.jobType ? ` · ${job.jobType}` : ""}
                  </div>
                </div>
              ))}
          </div>

          {unassigned.length > 0 && (
            <div className="flex flex-col gap-2">
              <h3 className={itemTitleClass}>Other jobs that day</h3>
              {unassigned.map((job) => (
                <div key={job.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/8 p-3">
                  <div>
                    <div className={itemTitleClass}>
                      {job.timeLabel} · {job.customer}
                    </div>
                    <div className={itemSubClass}>{job.address}</div>
                  </div>
                  <AssignButton jobId={job.id} staffId={staffId} />
                </div>
              ))}
            </div>
          )}

          {gaps.length > 0 && (
            <div className="flex flex-col gap-2">
              <h3 className={itemTitleClass}>On the board, not a job yet</h3>
              {gaps.map((gap) => (
                <details key={gap.id} className="rounded-lg border border-white/8 p-3">
                  <summary className="cursor-pointer text-sm text-white">{gap.title}</summary>
                  <BoardJobForm
                    staffId={staffId}
                    notes={gap.notes}
                    scheduledLocal={`${workDate}T08:00`}
                    customers={customerOptions}
                    properties={propertyOptions}
                  />
                </details>
              ))}
            </div>
          )}
          {planner.error && <p className="text-xs text-g300">{planner.error}</p>}

          <DayEditor
            key={packet?.updatedAt ?? "new"}
            staffId={staffId}
            workDate={workDate}
            packetId={packet?.id ?? null}
            message={packet?.message ?? ""}
            deliveryLabel={DELIVERY_LABEL[employee.delivery]}
            checklistUrl={packet ? checklistLink(packet.token) : null}
          />
          {packet?.sentAt && (
            <p className="text-xs text-g300">
              Last sent {formatEtShortDateTime(packet.sentAt)}
              {packet.sentSmsAt ? " · text" : ""}
              {packet.sentTeamsAt ? " · Teams" : ""}
              {packet.sendError ? ` · ${packet.sendError}` : ""}
            </p>
          )}
        </section>
      )}

      <section className="flex flex-col gap-3">
        <h2 className="font-display text-lg font-bold">People</h2>
        <p className={subTextClass}>
          W-2 techs use the same staff list as job assignment. Mobile is for the text. Teams sign-in is their Microsoft email if it is different from the CRM email. Inactive people stay off the day picker.
        </p>
        {employees.map((row) => (
          <StaffRow key={row.id} employee={row} />
        ))}
        <AddEmployee />
      </section>
    </div>
  );
}
