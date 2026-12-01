"use client";

import Link, { useLinkStatus } from "next/link";
import { ThemeToggle } from "@/components/ThemeToggle";
import { usePathname } from "next/navigation";
import { BarChart3, Bot, Boxes, CircleDollarSign, DatabaseZap, KeyRound, LoaderCircle, LogOut, PackagePlus, ReceiptText, Route, ShieldCheck, ShoppingBag, Users } from "lucide-react";

const workspaceLinks = [
  { href: "/", label: "營運儀表板", icon: BarChart3 },
  { href: "/inventory", label: "即時庫存", icon: Boxes },
  { href: "/movements", label: "庫存異動", icon: Route },
  { href: "/shipments", label: "經銷出貨單", icon: PackagePlus },
  { href: "/billing", label: "請款管理", icon: ReceiptText },
  { href: "/finance", label: "財務管理", icon: CircleDollarSign },
  { href: "/products", label: "商品主檔", icon: ShoppingBag },
  { href: "/channels", label: "通路主檔", icon: PackagePlus },
];

const settingsLinks = [
  { href: "/account", label: "帳號與安全", icon: ShieldCheck },
  { href: "/users", label: "使用者控管", icon: Users, adminOnly: true },
  { href: "/settings/sync", label: "Google Sheet 同步", icon: DatabaseZap, adminOnly: true },
  { href: "/settings/sheet-templates", label: "試算表公版", icon: ReceiptText, adminOnly: true },
  { href: "/settings/mcp", label: "AI Assistants / MCP", icon: Bot },
  { href: "/settings/api-keys", label: "API Key 管理", icon: KeyRound, adminOnly: true },
];

const roleLabels = { ADMIN: "管理員", STAFF: "庫存人員", VIEWER: "檢視者" } as const;

function activeFor(pathname: string, href: string) {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

function pageLabel(pathname: string) {
  const allLinks = [...workspaceLinks, ...settingsLinks];
  return allLinks.find((item) => activeFor(pathname, item.href))?.label ?? "Operations";
}

function initials(name: string) {
  const value = name.trim();
  if (!value) return "N";
  const cjk = value.match(/[\u3400-\u9FFF\uF900-\uFAFF\u3040-\u30FF\uAC00-\uD7AF]/);
  if (cjk) return cjk[0];
  const words = value.split(/\s+/).filter(Boolean);
  if (words.length > 1) return words.slice(0, 2).map((word) => word[0]).join("").toUpperCase();
  return value.slice(0, 2).toUpperCase();
}

function PendingNavigation() {
  const { pending } = useLinkStatus();
  return pending ? <LoaderCircle className="nav-pending" size={15} aria-hidden="true" /> : null;
}

function SidebarLink({ item: { href, label, icon: Icon }, path }: { item: typeof workspaceLinks[number]; path: string }) {
  const active = activeFor(path, href);
  return (
    <Link className={active ? "active" : undefined} href={href} aria-current={active ? "page" : undefined}>
      <Icon size={16} strokeWidth={1.8} />{label}<PendingNavigation />
    </Link>
  );
}

export function AppShell({ user, children }: { user: { name: string; email: string; role: keyof typeof roleLabels }; children: React.ReactNode }) {
  const pathname = usePathname();
  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">跳至主要內容</a>
      <aside className="sidebar">
        <div className="sidebar-header">
          <Link className="brand" href="/" aria-label="Neverland Operations 首頁">
            <span className="brand-mark">N</span>
            <span className="brand-copy"><b>Neverland</b><small>Operations</small></span>
          </Link>
          <ThemeToggle />
        </div>

        <nav className="nav" aria-label="主要導覽">
          <div className="nav-group">
            <span className="nav-group-label">Workspace</span>
            {workspaceLinks.map((item) => <SidebarLink item={item} path={pathname} key={item.href} />)}
          </div>

          <div className="nav-group">
            <span className="nav-group-label">Settings</span>
            {settingsLinks.filter((item) => !item.adminOnly || user.role === "ADMIN").map((item) => <SidebarLink item={item} path={pathname} key={item.href} />)}
          </div>
        </nav>

        <div className="sidebar-user">
          <div className="sidebar-user-card">
            <span className="sidebar-avatar" aria-hidden="true">{initials(user.name)}</span>
            <span className="sidebar-user-meta"><strong>{user.name}</strong><span>{roleLabels[user.role]} · {user.email}</span></span>
            <form action="/api/auth/logout" method="post"><button className="logout" type="submit" title="登出系統" aria-label="登出系統"><LogOut size={15} /></button></form>
          </div>
        </div>
      </aside>

      <div className="workspace">
        <header className="topbar">
          <div className="topbar-breadcrumb"><span>Neverland</span><span>/</span><strong>{pageLabel(pathname)}</strong></div>
          <div className="topbar-meta">Operations / ERP</div>
        </header>
        <main className="main" id="main-content" tabIndex={-1}>{children}</main>
      </div>
    </div>
  );
}
