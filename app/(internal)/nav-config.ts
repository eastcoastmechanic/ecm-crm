export type NavItem = { href: string; label: string; icon?: NavIcon };
export type NavGroup = { label: string; items: NavItem[] };
export type NavEntry = NavItem | NavGroup;
export type NavIcon =
  | "home"
  | "customers"
  | "jobs"
  | "docs"
  | "hub"
  | "catalog"
  | "more";

export function isGroup(entry: NavEntry): entry is NavGroup {
  return "items" in entry;
}

export const navEntries: NavEntry[] = [
  { href: "/dashboard", label: "Dashboard" },
  { href: "/tech-hub", label: "Tech Hub" },
  { href: "/field-board", label: "Field Board" },
  {
    label: "Customers",
    items: [
      { href: "/customers", label: "Customers" },
      { href: "/properties", label: "Properties" },
      { href: "/equipment", label: "Equipment" },
    ],
  },
  {
    label: "Sales",
    items: [
      { href: "/leads", label: "Leads" },
      { href: "/documents", label: "Documents" },
      { href: "/documents/inbox", label: "Estimates to review" },
      { href: "/payments", label: "Payments" },
      { href: "/campaigns", label: "Campaigns" },
      { href: "/catalog", label: "Catalog" },
      { href: "/price-book", label: "Price Book" },
      { href: "/mass-save", label: "MassSave" },
    ],
  },
  {
    label: "Operations",
    items: [
      { href: "/jobs", label: "Jobs" },
      { href: "/dispatch", label: "Dispatch" },
      { href: "/employee-day", label: "Employee Day" },
      { href: "/pm", label: "Maintenance" },
      { href: "/diagnostics", label: "Diagnostics" },
      { href: "/log", label: "Log" },
      { href: "/tasks", label: "Tasks" },
      { href: "/hours", label: "Weekly hours" },
      { href: "/inventory", label: "Inventory" },
      { href: "/procurement", label: "Procurement" },
    ],
  },
  {
    label: "Insights",
    items: [
      { href: "/analytics", label: "Reports" },
      { href: "/conversations", label: "Conversations" },
    ],
  },
];

// Techs get the truck screen and the PM checklists they fill on site.
// Keep in sync with TECH_ALLOWED_PATHS in proxy.ts.
export const TECH_VISIBLE_PATHS = ["/field-board", "/pm"];

export const STAFF_TABS: NavItem[] = [
  { href: "/dashboard", label: "Home", icon: "home" },
  { href: "/customers", label: "Customers", icon: "customers" },
  { href: "/jobs", label: "Jobs", icon: "jobs" },
  { href: "/field-board", label: "Field", icon: "hub" },
];

export const TECH_TABS: NavItem[] = [
  { href: "/field-board", label: "Field", icon: "hub" },
  { href: "/pm", label: "PM", icon: "jobs" },
];

export function flattenNavItems(entries: NavEntry[] = navEntries): NavItem[] {
  return entries.flatMap((entry) => (isGroup(entry) ? entry.items : [entry]));
}

export function isNavActive(href: string, pathname: string) {
  if (href === "/dashboard") return pathname === "/dashboard";
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function pageTitle(pathname: string) {
  if (pathname === "/dashboard") return "Home";
  if (pathname.startsWith("/account")) return "Account";
  if (pathname.startsWith("/field-board")) return "Field Board";
  const match = flattenNavItems()
    .filter((item) => pathname === item.href || pathname.startsWith(`${item.href}/`))
    .sort((a, b) => b.href.length - a.href.length)[0];
  return match?.label ?? "ECM CRM";
}
