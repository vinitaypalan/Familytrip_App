import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { AppContext, type AppContextState } from "./AppContext";
import { AppErrorNotice, AppShell } from "./components/AppShell";
import { LoadingState, Notice } from "./components/ui";
import type { Household, MockSnapshot, User } from "./domain/types";
import {
  authService,
} from "./services/authService";
import {
  ApiError,
  householdApi,
  type ApiHouseholdWithMembership,
  type ApiUserProfile,
} from "./services/householdApi";
import {
  AcceptInvitationPage,
  FeatureUnavailablePage,
  LandingPage,
  NotFoundPage,
  SignInPage,
  SignUpPage,
  VerifyEmailPage,
  ForgotPasswordPage,
  ResetPasswordPage,
} from "./pages/PublicPages";
import {
  DashboardPage,
  HouseholdsPage,
  MembersPage,
  SettingsPage,
} from "./pages/PlannerPages";

function normalisePath(path: string): string {
  if (path.length > 1 && path.endsWith("/")) {
    return path.slice(0, -1);
  }
  return path || "/";
}

export function App() {
  const [pathname, setPathname] = useState(() => normalisePath(window.location.pathname));
  const [user, setUser] = useState<User | null>(null);
  const [snapshot, setSnapshot] = useState<MockSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [toast, setToast] = useState<AppContextState["toast"]>(null);
  const signInCompletion = useRef<Promise<string | null> | null>(null);

  const navigate = useCallback((path: string) => {
    window.history.pushState({}, "", path);
    setPathname(normalisePath(window.location.pathname));
  }, []);

  useEffect(() => {
    const handlePopState = () => setPathname(normalisePath(window.location.pathname));
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  const refresh = useCallback(
    async (householdId?: string) => {
      if (!user) {
        throw new Error("Please sign in to load your households.");
      }
      setLoading(true);
      setLoadError(null);
      try {
        const nextSnapshot = await loadSnapshot(user, householdId ?? snapshot?.activeHousehold?.id);
        setSnapshot(nextSnapshot);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Your households could not be loaded.";
        setLoadError(message);
        if (error instanceof ApiError && error.statusCode === 401) {
          authService.clearLocalSession();
          setUser(null);
          setSnapshot(null);
          navigate(`/login?returnTo=${encodeURIComponent(pathname)}`);
        }
        throw error;
      } finally {
        setLoading(false);
      }
    },
    [navigate, pathname, snapshot?.activeHousehold?.id, user],
  );

  useEffect(() => {
    let active = true;
    async function restoreSession() {
      try {
        if (!signInCompletion.current) {
          signInCompletion.current = authService.completeSignIn(window.location.href);
        }
        const returnTo = await signInCompletion.current;
        const apiToken = await authService.getApiToken();
        if (!apiToken) {
          return;
        }
        const profile = await householdApi.getProfile();
        const nextUser = toUser(profile);
        if (!active) {
          return;
        }
        setUser(nextUser);
        const nextSnapshot = await loadSnapshot(nextUser);
        if (!active) {
          return;
        }
        setSnapshot(nextSnapshot);
        if (returnTo) {
          navigate(returnTo ?? "/dashboard");
        }
      } catch (error) {
        if (active) {
          setLoadError(error instanceof Error ? error.message : "Your session could not be restored.");
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    }
    void restoreSession();
    return () => {
      active = false;
    };
  }, [navigate]);

  const signIn = useCallback(async (returnTo?: string) => {
    await authService.beginSignIn(returnTo);
  }, []);

  const verifyEmail = useCallback(async (email: string, code: string) => {
    await authService.confirmSignUp(email, code);
    navigate(`/login?verified=1`);
  }, [navigate]);

  const signUp = useCallback(async (name: string, email: string, password: string) => {
    await authService.signUp(name, email, password);
  }, []);

  const requestPasswordReset = useCallback(async (email: string) => {
    await authService.requestPasswordReset(email);
  }, []);

  const confirmPasswordReset = useCallback(async (email: string, code: string, password: string) => {
    await authService.confirmPasswordReset(email, code, password);
    navigate("/login?reset=1");
  }, [navigate]);

  const setActiveHousehold = useCallback(
    async (householdId: string) => {
      await refresh(householdId);
      navigate("/dashboard");
    },
    [navigate, refresh],
  );

  const notify = useCallback(
    (message: string, tone: "success" | "error" | "info" = "success") => {
      setToast({ message, tone });
      window.setTimeout(() => setToast(null), 4200);
    },
    [],
  );

  const signOut = useCallback(async () => {
    try {
      await authService.signOut();
    } catch (error) {
      notify(error instanceof Error ? error.message : "Sign-out could not be completed.", "error");
    }
  }, [notify]);

  const contextValue = useMemo<AppContextState>(
    () => ({
      pathname,
      user,
      snapshot,
      loading,
      loadError,
      navigate,
      signIn,
      signUp,
      verifyEmail,
      requestPasswordReset,
      confirmPasswordReset,
      refresh,
      setActiveHousehold,
      signOut,
      notify,
      toast,
    }),
    [
      confirmPasswordReset,
      loadError,
      loading,
      navigate,
      notify,
      pathname,
      refresh,
      requestPasswordReset,
      setActiveHousehold,
      signIn,
      signOut,
      signUp,
      snapshot,
      toast,
      user,
      verifyEmail,
    ],
  );

  const isPublicRoute = [
    "/",
    "/login",
    "/signup",
    "/verify-email",
    "/forgot-password",
    "/reset-password",
  ].includes(pathname);
  const page = renderPage(pathname);

  function handleInternalLink(event: MouseEvent<HTMLDivElement>) {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    const anchor = target.closest<HTMLAnchorElement>("a[href]");
    if (!anchor || anchor.target || anchor.origin !== window.location.origin) {
      return;
    }
    event.preventDefault();
    navigate(`${anchor.pathname}${anchor.search}${anchor.hash}`);
  }

  let content;
  if (isPublicRoute) {
    if (pathname === "/login") {
      content = <SignInPage />;
    } else if (pathname === "/signup") {
      content = <SignUpPage />;
    } else if (pathname === "/verify-email") {
      content = <VerifyEmailPage />;
    } else if (pathname === "/forgot-password") {
      content = <ForgotPasswordPage />;
    } else if (pathname === "/reset-password") {
      content = <ResetPasswordPage />;
    } else {
      content = <LandingPage />;
    }
  } else if (pathname === "/auth/callback" && loading) {
    content = <LoadingState label="Completing secure sign-in…" />;
  } else if (pathname === "/auth/callback" && loadError) {
    content = (
      <div className="auth-main">
        <section className="auth-card" role="alert">
          <h1>Sign-in could not be completed</h1>
          <p className="auth-description">{loadError}</p>
          <a href="/login">Return to sign in</a>
        </section>
      </div>
    );
  } else if (pathname === "/invitations/accept" && !user && loading) {
    content = <LoadingState label="Checking your invitation…" />;
  } else if (pathname === "/invitations/accept" && !user) {
    content = <AcceptInvitationPage />;
  } else if (!user) {
    content = (
      <AppShell>
        <div className="protected-prompt">
          <h1>Sign in to see your households</h1>
          <p>Your household stays private until you sign in.</p>
          {loadError && <Notice tone="error">{loadError}</Notice>}
          <a className="button button-primary" href={`/login?returnTo=${encodeURIComponent(pathname)}`}>Log in</a>
        </div>
      </AppShell>
    );
  } else if (loading && !snapshot) {
    content = (
      <AppShell>
        <LoadingState label="Opening your family planner…" />
      </AppShell>
    );
  } else {
    content = (
      <AppShell>
        {loadError ? (
          <AppErrorNotice message={loadError} onRetry={() => void refresh()} />
        ) : pathname === "/invitations/accept" ? (
          <AcceptInvitationPage />
        ) : (
          page
        )}
      </AppShell>
    );
  }

  return (
    <AppContext.Provider value={contextValue}>
      <div className="app-root" onClick={handleInternalLink}>
        {content}
      </div>
    </AppContext.Provider>
  );
}

async function loadSnapshot(user: User, activeHouseholdId?: string): Promise<MockSnapshot> {
  const memberships = await householdApi.listHouseholds();
  const householdEntries = memberships.items;
  const selected = householdEntries.find((entry) => entry.household.householdId === activeHouseholdId)
    ?? householdEntries[0];
  const households = householdEntries.map((entry) => toHousehold(entry));
  let members: MockSnapshot["members"] = [];
  let invitations: MockSnapshot["invitations"] = [];
  let activeHousehold: Household | null = selected ? toHousehold(selected) : null;

  if (selected) {
    const [memberPage, invitationPage] = await Promise.all([
      householdApi.listMembers(selected.household.householdId),
      selected.membership.role === "OWNER"
        ? householdApi.listInvitations(selected.household.householdId)
        : Promise.resolve({ items: [] }),
    ]);
    members = memberPage.items.map((membership) => ({
      userId: membership.userId,
      name: membership.displayName || "Family member",
      role: membership.role,
      status: membership.status,
    }));
    invitations = invitationPage.items.map((invitation) => ({
      id: invitation.invitationId,
      email: invitation.email,
      role: invitation.role,
      status: "PENDING",
      expiresAt: invitation.expiresAt,
    }));
    activeHousehold = {
      ...toHousehold(selected),
      memberCount: members.length,
    };
  }
  const selectedId = selected?.household.householdId;
  return {
    currentUser: user,
    activeHousehold,
    households: households.map((household) => ({
      ...household,
      ...(household.id === selectedId ? { memberCount: members.length } : {}),
    })),
    members,
    invitations,
    trips: [],
    activities: [],
    expenses: [],
    packingItems: [],
    documents: [],
  };
}

function toUser(profile: ApiUserProfile): User {
  return {
    id: profile.userId,
    name: profile.displayName || profile.email?.split("@")[0] || "Traveller",
    email: profile.email || "",
  };
}

function toHousehold(entry: ApiHouseholdWithMembership): Household {
  return {
    id: entry.household.householdId,
    name: entry.household.name,
    role: entry.membership.role,
    memberCount: 0,
    tripCount: 0,
  };
}

function renderPage(pathname: string) {
  if (pathname === "/dashboard") {
    return <DashboardPage />;
  }
  if (pathname === "/households") {
    return <HouseholdsPage />;
  }
  if (pathname === "/households/members") {
    return <MembersPage />;
  }
  if (pathname === "/settings") {
    return <SettingsPage />;
  }
  if (pathname.startsWith("/trips") || pathname === "/documents") {
    return <FeatureUnavailablePage />;
  }
  return <NotFoundPage />;
}
