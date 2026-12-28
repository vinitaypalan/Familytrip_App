import type { ReactNode } from "react";
import { useApp } from "../AppContext";
import { Icon } from "./Icon";
import { Avatar, Button, RoleBadge } from "./ui";

const navigation = [
  { label: "Overview", href: "/dashboard", icon: "home" as const },
  { label: "Households", href: "/households", icon: "users" as const },
  { label: "Trips", href: "/trips", icon: "calendar" as const },
  { label: "Documents", href: "/documents", icon: "file" as const },
  { label: "Settings", href: "/settings", icon: "settings" as const },
];

function isActive(pathname: string, href: string): boolean {
  if (href === "/dashboard") {
    return pathname === href;
  }
  if (href === "/households") {
    return pathname === href || pathname === "/households/members";
  }
  return pathname === href || pathname.startsWith(`${href}/`);
}

function NavigationLink({
  href,
  label,
  icon,
  compact = false,
}: {
  href: string;
  label: string;
  icon: "home" | "users" | "calendar" | "file" | "settings";
  compact?: boolean;
}) {
  const { pathname } = useApp();
  return (
    <a
      aria-current={isActive(pathname, href) ? "page" : undefined}
      className={`navigation-link${isActive(pathname, href) ? " navigation-link-active" : ""}${compact ? " navigation-link-compact" : ""}`}
      href={href}
    >
      <Icon name={icon} size={19} />
      <span>{label}</span>
    </a>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const { user, snapshot, setActiveHousehold, signOut, toast, notify } = useApp();
  const activeHousehold = snapshot?.activeHousehold;

  async function handleHouseholdChange(householdId: string) {
    try {
      await setActiveHousehold(householdId);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "The household could not be changed.";
      notify(message, "error");
    }
  }

  return (
    <div className="app-shell">
      <div className="prototype-banner">
        <span className="prototype-dot" />
        Secure sign-in and household services · trip planning is not connected yet
      </div>
      <div className="app-frame">
        <aside className="sidebar" aria-label="Main navigation">
          <a className="brand" href="/" aria-label="FamilyTrip home">
            <span className="brand-mark" aria-hidden="true">
              <span />
              <span />
              <span />
              <span />
            </span>
            <span>familytrip</span>
          </a>
          <div className="sidebar-caption">YOUR PLANNER</div>
          <nav className="primary-navigation">
            {navigation.map((item) => (
              <NavigationLink key={item.href} {...item} />
            ))}
            {snapshot?.activeHousehold && (
              <NavigationLink
                href="/households/members"
                icon="users"
                label="Members"
              />
            )}
          </nav>
          <div className="sidebar-bottom">
            <div className="sidebar-tip">
              <span className="tip-sun" aria-hidden="true">✦</span>
              <p>Good plans make room for happy surprises.</p>
            </div>
            <button className="sidebar-profile" onClick={signOut} type="button">
              <Avatar name={user?.name ?? "You"} />
              <span className="sidebar-profile-copy">
                <strong>{user?.name ?? "Your account"}</strong>
                <small>Sign out</small>
              </span>
              <Icon name="logout" size={17} />
            </button>
          </div>
        </aside>

        <div className="main-column">
          <header className="topbar">
            <div className="topbar-household">
              {activeHousehold ? (
                <>
                  <label className="sr-only" htmlFor="active-household">
                    Choose household
                  </label>
                  <select
                    id="active-household"
                    value={activeHousehold.id}
                    onChange={(event) => void handleHouseholdChange(event.target.value)}
                  >
                    {snapshot.households.map((household) => (
                      <option key={household.id} value={household.id}>
                        {household.name}
                      </option>
                    ))}
                  </select>
                  <RoleBadge role={activeHousehold.role} />
                </>
              ) : (
                <span className="topbar-empty">Your family planner</span>
              )}
            </div>
            <div className="topbar-actions">
              <span className="topbar-date">A little more together</span>
              <button
                aria-label={`Account menu for ${user?.name ?? "you"}`}
                className="topbar-avatar"
                onClick={signOut}
                title="Sign out"
                type="button"
              >
                <Avatar name={user?.name ?? "You"} size="small" />
              </button>
            </div>
          </header>

          <main className="main-content" id="main-content">
            {children}
          </main>
          <footer className="app-footer">
            <span>Made for the days you’ll talk about later.</span>
            <span>FamilyTrip · private by design</span>
          </footer>
        </div>
      </div>

      <nav className="mobile-navigation" aria-label="Mobile navigation">
        {navigation.slice(0, 4).map((item) => (
          <NavigationLink key={item.href} {...item} compact />
        ))}
        <NavigationLink href="/households/members" icon="users" label="People" compact />
        <NavigationLink href="/settings" icon="settings" label="Settings" compact />
      </nav>

      {toast && (
        <div className={`toast toast-${toast.tone}`} role={toast.tone === "error" ? "alert" : "status"}>
          {toast.message}
        </div>
      )}
    </div>
  );
}

export function PublicHeader() {
  return (
    <header className="public-header">
      <a className="brand" href="/" aria-label="FamilyTrip home">
        <span className="brand-mark" aria-hidden="true">
          <span />
          <span />
          <span />
          <span />
        </span>
        <span>familytrip</span>
      </a>
      <nav aria-label="Account navigation" className="public-nav">
        <a href="/login">Log in</a>
        <a className="button button-primary" href="/signup">
          <span>Get started</span>
          <Icon name="arrow" size={17} />
        </a>
      </nav>
    </header>
  );
}

export function AppErrorNotice({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="app-error-notice" role="alert">
      <p>{message}</p>
      <Button variant="secondary" onClick={onRetry}>Retry</Button>
    </div>
  );
}
