"use client";

/*
 * Layout and class recipes adapted from Aceraa's AppSidebar, itself from nao's Sidebar, SidebarMenuNav and
 * ChatListItem (getnao/nao apps/frontend/src/components/sidebar*.tsx @ 8cab258… · Copyright 2025 nao Labs ·
 * Apache-2.0 · see /licenses/NAO-APACHE-2.0.txt). Routes, data and the mark are ours.
 */
import { useQuery } from "@tanstack/react-query";
import { CheckIcon, EllipsisIcon, ListFilterIcon, PanelLeftIcon, PlusIcon, SearchIcon } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { LogoMark } from "@/components/brand/logo-mark";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip } from "@/components/ui/tooltip";
import { chatQueries } from "@/features/chat/api/chat.api";
import { notificationQueries } from "@/features/inbox/api/notifications.api";
import { canUseWorkspace, useEmployee } from "@/features/session/session-context";
import { useHydrated } from "@/hooks/use-hydrated";
import { useAppUi } from "@/stores/app-ui.store";
import { cn } from "@/lib/utils/cn";
import { formatTimeAgoShort } from "@/lib/utils/format-time";
import { MORE_NAV, PRIMARY_NAV, isActivePath } from "./navigation";
import { SidebarNavItem } from "./sidebar-nav-item";
import { UserMenu } from "./user-menu";

export function AppSidebar({ collapsed, onNavigate }: { collapsed: boolean; onNavigate?: () => void }) {
  const pathname = usePathname();
  const toggleSidebar = useAppUi(s => s.toggleSidebar);
  const employee = useEmployee();
  const workspace = canUseWorkspace(employee.role);

  return (
    <nav aria-label="Main navigation" className="flex h-full flex-col overflow-hidden bg-sidebar text-sidebar-foreground">
      <div className="flex flex-col p-2">
        <div className="relative flex min-h-9 items-center">
          {!collapsed ? (
            <Link href={workspace ? "/" : "/inbox"} onClick={onNavigate} aria-label="Home" className="absolute left-0 z-0 flex items-center justify-center rounded-md p-2 transition-colors hover:bg-sidebar-accent focus-visible:outline-2 focus-visible:outline-ring">
              <LogoMark size={20} />
            </Link>
          ) : null}
          <div className={cn("z-10 ml-auto flex items-center gap-1", collapsed && "mx-auto")}>
            <Tooltip content={collapsed ? "Expand sidebar" : "Collapse sidebar"} side="right">
              <button
                type="button"
                onClick={toggleSidebar}
                className="hidden size-9 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent/50 hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-ring md:grid"
                aria-label="Toggle sidebar"
              >
                <PanelLeftIcon className="size-4" aria-hidden />
              </button>
            </Tooltip>
          </div>
        </div>
        <MenuNav collapsed={collapsed} pathname={pathname} onNavigate={onNavigate} />
      </div>

      {workspace ? <ChatSection collapsed={collapsed} onNavigate={onNavigate} /> : <div className="flex-1" />}

      <div className="mx-2 border-b border-sidebar-border" />
      <div className={cn("mt-auto transition-[padding] duration-300", collapsed ? "flex justify-center p-1 py-2" : "p-2")}>
        <UserMenu collapsed={collapsed} />
      </div>
    </nav>
  );
}

function UnreadCount() {
  const { data } = useQuery(notificationQueries.unread());
  // Another subscriber (the toaster) may have the count before this boundary hydrates.
  const hydrated = useHydrated();
  if (!hydrated || !data?.count) return null;
  return <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-medium text-primary-foreground tabular-nums">{data.count}</span>;
}

function MenuNav({ collapsed, pathname, onNavigate }: { collapsed: boolean; pathname: string; onNavigate?: () => void }) {
  const employee = useEmployee();
  const setSearchOpen = useAppUi(s => s.setSearchOpen);
  const primary = PRIMARY_NAV.filter(item => item.roles.includes(employee.role));
  const more = MORE_NAV.filter(item => item.roles.includes(employee.role));
  const moreActive = more.some(item => isActivePath(pathname, item.href));
  const workspace = canUseWorkspace(employee.role);

  return (
    <div className="py-4">
      {workspace ? (
        <>
          <SidebarNavItem href="/" onClick={onNavigate} icon={PlusIcon} label="New chat" collapsed={collapsed} />
          <SidebarNavItem
            onClick={() => {
              onNavigate?.();
              setSearchOpen(true);
            }}
            icon={SearchIcon}
            label="Search chats"
            shortcut="Ctrl+K"
            collapsed={collapsed}
          />
        </>
      ) : null}
      {primary.map(item => (
        <SidebarNavItem
          key={item.href}
          href={item.href === "/shop" && employee.locationId ? `/shop/${employee.locationId}` : item.href}
          onClick={onNavigate}
          icon={item.icon}
          label={item.label}
          active={isActivePath(pathname, item.href)}
          collapsed={collapsed}
          trailing={item.href === "/inbox" ? <UnreadCount /> : undefined}
        />
      ))}
      {more.length ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            className={cn(
              "group/nav relative flex w-full cursor-pointer items-center justify-start gap-4 rounded-md p-[10px] text-sm font-medium text-sidebar-foreground outline-none transition-[padding,height,background-color] duration-300 hover:bg-sidebar-accent/50 focus-visible:outline-2 focus-visible:outline-ring data-[state=open]:bg-sidebar-accent/50",
              moreActive && "bg-sidebar-accent",
              collapsed && "h-9",
            )}
            aria-label="More pages"
          >
            <EllipsisIcon className="size-4 shrink-0" aria-hidden />
            {collapsed ? null : <span className="truncate">More</span>}
          </DropdownMenuTrigger>
          <DropdownMenuContent side={collapsed ? "right" : "bottom"} align="start" className="min-w-52">
            {more.map(item => (
              <DropdownMenuItem key={item.href} asChild>
                <Link href={item.href} onClick={onNavigate} aria-current={isActivePath(pathname, item.href) ? "page" : undefined}>
                  <item.icon /> {item.label}
                  {isActivePath(pathname, item.href) ? <CheckIcon className="ml-auto" /> : null}
                </Link>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
}

type ChatFilter = "all" | "disruption" | "chat";
const FILTER_LABELS: Record<ChatFilter, string> = { all: "All chats", disruption: "Disruption analyses", chat: "Questions" };

function ChatSection({ collapsed, onNavigate }: { collapsed: boolean; onNavigate?: () => void }) {
  const { data: conversations, isError } = useQuery({ ...chatQueries.list(), retry: false });
  const searchParams = useSearchParams();
  const activeId = searchParams.get("c");
  const [filter, setFilter] = useState<ChatFilter>("all");
  const visible = useMemo(
    () => (conversations ?? []).filter(c => filter === "all" || (filter === "disruption" ? Boolean(c.disruptionId) : !c.disruptionId)),
    [conversations, filter],
  );
  if (collapsed) return <div className="flex-1" />;

  return (
    <>
      <div className="px-2">
        <div className="group relative flex items-center justify-between pt-[10px] pl-2">
          <span className="text-base font-medium">Chats</span>
          <DropdownMenu>
            <DropdownMenuTrigger className="grid size-7 place-items-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-accent/50 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring data-[state=open]:bg-accent/50" aria-label="Filter chats">
              <ListFilterIcon className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-44">
              <DropdownMenuLabel>Show</DropdownMenuLabel>
              {(Object.keys(FILTER_LABELS) as ChatFilter[]).map(key => (
                <DropdownMenuItem key={key} onSelect={() => setFilter(key)}>
                  {FILTER_LABELS[key]}
                  {filter === key ? <CheckIcon className="ml-auto" /> : null}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div className="space-y-1 px-2 pt-2 pb-2">
          {visible.map(c => (
            <Link
              key={c.id}
              href={`/?c=${c.id}`}
              onClick={onNavigate}
              aria-current={activeId === c.id ? "page" : undefined}
              title={c.title ?? "Untitled chat"}
              className={cn(
                "group relative flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-2 transition-[background-color,opacity] focus-visible:outline-2 focus-visible:outline-ring",
                activeId === c.id ? "bg-sidebar-accent font-medium text-foreground" : "text-sidebar-foreground opacity-75 hover:bg-sidebar-accent",
              )}
            >
              {activeId === c.id ? <span className="size-1.5 shrink-0 rounded-full bg-primary" aria-hidden /> : null}
              <span className="mr-auto truncate text-sm">{c.title ?? "Untitled chat"}</span>
              {c.streaming ? (
                <Spinner className="size-3.5 shrink-0" />
              ) : (
                <span className="whitespace-nowrap text-xs font-normal text-muted-foreground" suppressHydrationWarning>
                  {formatTimeAgoShort(c.updatedAt)}
                </span>
              )}
            </Link>
          ))}
          {conversations && visible.length === 0 ? (
            <p className="p-4 text-center text-sm text-muted-foreground">{conversations.length === 0 ? "No chats yet. Ask a question or record a disruption." : "No chats match this filter."}</p>
          ) : null}
          {isError ? <p className="p-4 text-center text-sm text-muted-foreground">Chats are unavailable right now.</p> : null}
        </div>
      </div>
    </>
  );
}
