import { useState, type FormEvent, type ReactNode } from "react";
import { useApp } from "../AppContext";
import { Icon } from "../components/Icon";
import { PublicHeader } from "../components/AppShell";
import { Button, LinkButton, Notice, PageHeading, TextField } from "../components/ui";
import { authService } from "../services/authService";
import { householdApi } from "../services/householdApi";

function PublicLayout({ children }: { children: ReactNode }) {
  return (
    <div className="public-layout">
      {children}
      <footer className="public-footer">
        <span>FamilyTrip</span>
        <span>Private planning for the people you travel with.</span>
      </footer>
    </div>
  );
}

export function LandingPage() {
  return (
    <PublicLayout>
      <PublicHeader />
      <main className="landing-main" id="main-content">
        <section className="landing-hero">
          <div className="landing-copy">
            <p className="eyebrow"><span className="eyebrow-dot" /> THE FAMILY TRIP PLANNER</p>
            <h1>More daydreaming.<br /><span>Less group-chat scrolling.</span></h1>
            <p className="landing-description">
              One calm place for the people you love to plan the places you’ll
              love. Keep the details together, and leave room for the good bits.
            </p>
            <div className="landing-actions">
              <LinkButton href="/signup" icon="arrow">Plan your first trip</LinkButton>
              <a className="text-link" href="/login">I already have an account</a>
            </div>
            <div className="landing-trust">
              <span className="trust-check"><Icon name="check" size={15} /></span>
              <span>Private to your household, always.</span>
            </div>
          </div>

          <div className="landing-visual" aria-label="Example of a family trip plan">
            <div className="sun-shape" aria-hidden="true" />
            <div className="visual-postcard">
              <div className="postcard-art">
                <span className="postcard-sun" />
                <span className="postcard-hill postcard-hill-back" />
                <span className="postcard-hill postcard-hill-front" />
                <span className="postcard-water" />
                <span className="postcard-house" />
              </div>
              <div className="postcard-body">
                <div className="postcard-meta">
                  <span className="status-dot" /> 7 DAYS TOGETHER
                  <span className="postcard-days">14—21 JUL</span>
                </div>
                <h2>Cornwall, here we come</h2>
                <p>St Ives · 4 travellers</p>
                <div className="postcard-footer">
                  <div className="mini-avatars" aria-label="Maya, Leo, Grace and Kit">
                    <span>MP</span><span>LM</span><span>GC</span><span>+1</span>
                  </div>
                  <span className="plan-note">The good bits, all in one place.</span>
                </div>
              </div>
              <div className="floating-note">
                <span className="note-icon"><Icon name="calendar" size={17} /></span>
                <span><strong>Tomorrow</strong><small>Beach day, anyone?</small></span>
                <span className="note-spark">✦</span>
              </div>
            </div>
            <span className="visual-caption">A little more organised. A lot more together.</span>
          </div>
        </section>

        <section className="landing-features" aria-label="What you can plan">
          <div><span className="feature-mark feature-mark-green"><Icon name="calendar" size={20} /></span><strong>Days that flow</strong><small>Build an itinerary everyone can follow.</small></div>
          <div><span className="feature-mark feature-mark-coral"><Icon name="wallet" size={20} /></span><strong>Money, made simple</strong><small>Keep the budget and little costs together.</small></div>
          <div><span className="feature-mark feature-mark-yellow"><Icon name="suitcase" size={20} /></span><strong>Ready when you are</strong><small>Share lists and keep booking details safe.</small></div>
        </section>

      </main>
    </PublicLayout>
  );
}

function AuthLayout({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <PublicLayout>
      <PublicHeader />
      <main className="auth-main" id="main-content">
        <section className="auth-card" aria-labelledby="auth-title">
          <a className="back-link" href="/">
            <Icon name="back" size={17} /> Back to home
          </a>
          <p className="eyebrow">YOUR NEXT ADVENTURE STARTS HERE</p>
          <h1 id="auth-title">{title}</h1>
          <p className="auth-description">{description}</p>
          {children}
        </section>
      </main>
    </PublicLayout>
  );
}

export function SignInPage() {
  const { signIn } = useApp();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const params = new URLSearchParams(window.location.search);
  const returnTo = params.get("returnTo") ?? undefined;
  const verified = params.get("verified") === "1";
  const reset = params.get("reset") === "1";

  async function beginSignIn() {
    setBusy(true);
    setError("");
    try {
      await signIn(returnTo);
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "Sign-in is unavailable.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout title="Welcome back" description="Sign in securely to continue to your households.">
      {verified && <Notice tone="success">Your email is verified. You can now sign in.</Notice>}
      {reset && <Notice tone="success">Your password has been updated. You can now sign in.</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
      <Button className="button-full" disabled={busy} onClick={() => void beginSignIn()}>
        {busy ? "Connecting securely…" : "Continue with FamilyTrip"}
      </Button>
      <div className="auth-footnote">
        New to FamilyTrip? <a href="/signup">Create an account</a>
      </div>
      <div className="auth-footnote"><a href="/forgot-password">Forgot your password?</a></div>
    </AuthLayout>
  );
}

export function SignUpPage() {
  const { signUp, navigate } = useApp();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await signUp(name, email, password);
      navigate("/verify-email");
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "Your account could not be created.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout
      title="Make room for the good bits"
      description="Create your account, then bring everyone’s plans together."
    >
      <form className="form-stack" onSubmit={(event) => void submit(event)}>
        {error && <Notice tone="error">{error}</Notice>}
        <TextField
          autoComplete="name"
          label="Your name"
          maxLength={80}
          name="name"
          onChange={(event) => setName(event.target.value)}
          required
          value={name}
        />
        <TextField
          autoComplete="email"
          label="Email address"
          name="email"
          onChange={(event) => setEmail(event.target.value)}
          required
          type="email"
          value={email}
        />
        <TextField
          autoComplete="new-password"
          hint="At least 8 characters."
          label="Create a password"
          minLength={8}
          name="password"
          onChange={(event) => setPassword(event.target.value)}
          required
          type="password"
          value={password}
        />
        <Button className="button-full" disabled={busy} type="submit">
          {busy ? "Creating your account…" : "Continue"}
        </Button>
      </form>
      <p className="auth-privacy">
        Your account is managed by Amazon Cognito. FamilyTrip does not store your password.
      </p>
      <div className="auth-footnote">
        Already have an account? <a href="/login">Log in</a>
      </div>
    </AuthLayout>
  );
}

export function VerifyEmailPage() {
  const { verifyEmail } = useApp();
  const email = authService.getPendingEmail();
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await verifyEmail(email, code);
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "The email could not be verified.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout
      title="Check your inbox"
      description={`Enter the verification code sent to ${email || "your email address"}.`}
    >
      <form className="form-stack" onSubmit={(event) => void submit(event)}>
        {!email && <Notice tone="error">Start again from sign-up to request a verification code.</Notice>}
        {error && <Notice tone="error">{error}</Notice>}
        <TextField
          autoComplete="one-time-code"
          inputMode="numeric"
          label="Verification code"
          maxLength={6}
          minLength={6}
          name="code"
          onChange={(event) => setCode(event.target.value)}
          pattern="[0-9]{6}"
          required
          value={code}
        />
        <Button className="button-full" disabled={busy || !email} type="submit">
          {busy ? "Verifying…" : "Verify email"}
        </Button>
      </form>
    </AuthLayout>
  );
}

export function ForgotPasswordPage() {
  const { requestPasswordReset, navigate } = useApp();
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await requestPasswordReset(email);
      navigate("/reset-password");
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "A recovery code could not be sent.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout title="Reset your password" description="We’ll send a recovery code to your verified email address.">
      <form className="form-stack" onSubmit={(event) => void submit(event)}>
        {error && <Notice tone="error">{error}</Notice>}
        <TextField
          autoComplete="email"
          label="Email address"
          name="recoveryEmail"
          onChange={(event) => setEmail(event.target.value)}
          required
          type="email"
          value={email}
        />
        <Button className="button-full" disabled={busy} type="submit">
          {busy ? "Sending code…" : "Send recovery code"}
        </Button>
      </form>
      <div className="auth-footnote"><a href="/login">Return to sign in</a></div>
    </AuthLayout>
  );
}

export function ResetPasswordPage() {
  const { confirmPasswordReset } = useApp();
  const email = authService.getRecoveryEmail();
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await confirmPasswordReset(email, code, password);
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "Your password could not be updated.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout title="Choose a new password" description={`Enter the recovery code sent to ${email || "your email address"}.`}>
      <form className="form-stack" onSubmit={(event) => void submit(event)}>
        {error && <Notice tone="error">{error}</Notice>}
        <TextField
          autoComplete="one-time-code"
          label="Recovery code"
          name="recoveryCode"
          onChange={(event) => setCode(event.target.value)}
          required
          value={code}
        />
        <TextField
          autoComplete="new-password"
          hint="Use at least 8 characters and meet the password requirements."
          label="New password"
          minLength={8}
          name="newPassword"
          onChange={(event) => setPassword(event.target.value)}
          required
          type="password"
          value={password}
        />
        <Button className="button-full" disabled={busy || !email} type="submit">
          {busy ? "Updating…" : "Update password"}
        </Button>
      </form>
    </AuthLayout>
  );
}

export function AcceptInvitationPage() {
  const { user, navigate, setActiveHousehold, notify } = useApp();
  const [token] = useState(() => authService.getInvitationToken());
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function accept() {
    if (!token) {
      setError("This invitation link is missing its secure token. Ask the household Owner to send a new invitation.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const accepted = await householdApi.acceptInvitation(token);
      authService.consumeInvitationToken();
      await setActiveHousehold(accepted.household.householdId);
      notify(`You’ve joined ${accepted.household.name}.`);
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "The invitation could not be accepted.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout
      title="You’re invited"
      description="Sign in with the verified email address the invitation was sent to, then accept to join the household."
    >
      {error && <Notice tone="error">{error}</Notice>}
      {!token && <Notice tone="warning">This invitation link is missing its secure token.</Notice>}
      {user ? (
        <>
          <Notice tone="info">Signed in as {user.email}. Accepting an invitation never happens automatically.</Notice>
          <Button className="button-full" disabled={busy || !token} onClick={() => void accept()}>
            {busy ? "Accepting invitation…" : "Accept invitation"}
          </Button>
        </>
      ) : (
        <>
          <Button
            className="button-full"
            onClick={() => navigate(`/login?returnTo=${encodeURIComponent("/invitations/accept")}`)}
          >
            Sign in to accept
          </Button>
          <div className="auth-footnote">New to FamilyTrip? <a href="/signup">Create an account</a></div>
        </>
      )}
    </AuthLayout>
  );
}

export function FeatureUnavailablePage() {
  return (
    <div className="page-stack">
      <PageHeading
        eyebrow="PLANNING"
        title="This area isn’t connected yet"
        description="This phase connects account access and household membership."
      />
      <Notice tone="info">
        Trip planning, budgets, packing lists and document storage are not connected to the protected API yet. No mock or local-only household content is shown in this signed-in session.
      </Notice>
    </div>
  );
}

export function NotFoundPage() {
  const { navigate } = useApp();
  return (
    <PublicLayout>
      <PublicHeader />
      <main className="auth-main" id="main-content">
        <section className="auth-card">
          <p className="eyebrow">A LITTLE DETOUR</p>
          <h1>We can’t find that page.</h1>
          <p className="auth-description">Let’s get you back to your plans.</p>
          <Button onClick={() => navigate("/")}>Go to FamilyTrip</Button>
        </section>
      </main>
    </PublicLayout>
  );
}
