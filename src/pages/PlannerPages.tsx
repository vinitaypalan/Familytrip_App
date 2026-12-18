import { useMemo, useState, type FormEvent } from "react";
import { canEdit, useApp } from "../AppContext";
import { Avatar } from "../components/ui";
import { Icon } from "../components/Icon";
import {
  Button,
  EmptyState,
  LinkButton,
  Notice,
  PageHeading,
  Panel,
  RoleBadge,
  SelectField,
  StatusBadge,
  TextField,
} from "../components/ui";
import type {
  HouseholdRole,
  MockSnapshot,
  NewActivityInput,
  NewExpenseInput,
  NewTripInput,
  Trip,
} from "../domain/types";
import { mockService } from "../services/mockService";
import { householdApi } from "../services/householdApi";

function money(amountMinor: number, currencyCode = "GBP"): string {
  return new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency: currencyCode,
    maximumFractionDigits: 2,
  }).format(amountMinor / 100);
}

function formatDate(value: string, options?: Intl.DateTimeFormatOptions): string {
  if (!value) {
    return "Date to be decided";
  }
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
    ...options,
  }).format(new Date(`${value.slice(0, 10)}T12:00:00Z`));
}

function tripDays(trip: Trip): number {
  const start = new Date(`${trip.startDate}T12:00:00Z`).getTime();
  const end = new Date(`${trip.endDate}T12:00:00Z`).getTime();
  return Math.round((end - start) / 86_400_000) + 1;
}

function selectedTrip(snapshot: MockSnapshot | null, tripId: string): Trip | undefined {
  return snapshot?.trips.find((trip) => trip.id === tripId);
}

function MissingHousehold() {
  const { navigate } = useApp();
  return (
    <EmptyState
      title="Start with a household"
      description="Create a private space for your family or travel group, then invite everyone in."
      icon="home"
      action={<Button onClick={() => navigate("/households")}>Create a household</Button>}
    />
  );
}

function MissingTrip() {
  return (
    <div className="missing-trip">
      <Notice tone="warning">This trip isnâ€™t available in your current household.</Notice>
      <LinkButton href="/trips" variant="secondary">Back to trips</LinkButton>
    </div>
  );
}

function TripCard({ trip, compact = false }: { trip: Trip; compact?: boolean }) {
  const { navigate, snapshot } = useApp();
  const activities = snapshot?.activities.filter((item) => item.tripId === trip.id) ?? [];
  const completed = activities.filter((item) => item.title.toLowerCase().includes("arrive")).length;

  return (
    <button
      className={`trip-card${compact ? " trip-card-compact" : ""}`}
      onClick={() => navigate(`/trips/${trip.id}`)}
      type="button"
    >
      <span className={`trip-card-art trip-art-${trip.id.replaceAll("-", "")}`} aria-hidden="true">
        <span className="trip-art-sun" />
        <span className="trip-art-hill trip-art-hill-one" />
        <span className="trip-art-hill trip-art-hill-two" />
        <span className="trip-art-water" />
      </span>
      <span className="trip-card-content">
        <span className="trip-card-meta">
          <StatusBadge status={trip.status} />
          <span>{formatDate(trip.startDate, { month: "short" })} â€” {formatDate(trip.endDate, { month: "short", year: "numeric" })}</span>
        </span>
        <strong>{trip.name}</strong>
        <span className="trip-card-destination"><Icon name="globe" size={15} />{trip.destination || "Destination to be decided"}</span>
        {!compact && (
          <span className="trip-card-bottom">
            <span className="mini-avatars" aria-label={`${snapshot?.members.length ?? 0} household members`}>
              {(snapshot?.members ?? []).slice(0, 3).map((member) => (
                <span key={member.userId} title={member.name}>{member.name.slice(0, 1)}</span>
              ))}
            </span>
            <span>{activities.length} plans <Icon name="arrow" size={15} /></span>
          </span>
        )}
        {compact && <span className="trip-card-compact-detail">{tripDays(trip)} days Â· {completed ? "A plan is underway" : "Ready to plan"}</span>}
      </span>
    </button>
  );
}

export function DashboardPage() {
  const { snapshot } = useApp();
  if (!snapshot?.activeHousehold) {
    return (
      <>
        <PageHeading eyebrow="YOUR PLANNER" title="Good things are on the way." description="Create your first household and start planning together." />
        <MissingHousehold />
      </>
    );
  }

  const { activeHousehold, members } = snapshot;

  return (
    <div className="page-stack">
      <PageHeading
        eyebrow={`GOOD AFTERNOON, ${snapshot.currentUser.name.split(" ")[0].toUpperCase()}`}
        title={`Welcome to ${activeHousehold.name}.`}
        description="Your household and membership are connected to the secure FamilyTrip API."
      />
      <Notice tone="info">
        Trip planning, budgets, packing lists and booking documents are not connected in this phase. They will not be shown as mock or locally stored household data.
      </Notice>
      <div className="dashboard-columns">
        <Panel title="Your household" action={<a className="subtle-link" href="/households">Manage households <Icon name="arrow" size={15} /></a>}>
          <div className="settings-household">
            <span className="household-emblem"><Icon name="home" size={20} /></span>
            <div><strong>{activeHousehold.name}</strong><small>{members.length} active member{members.length === 1 ? "" : "s"}</small></div>
            <RoleBadge role={activeHousehold.role} />
          </div>
        </Panel>
        <Panel title="Your travel circle" action={<a className="subtle-link" href="/households/members">Manage members <Icon name="arrow" size={15} /></a>}>
          <div className="member-peek">
            {members.slice(0, 4).map((member) => (
              <div className="member-peek-row" key={member.userId}>
                <Avatar name={member.name} />
                <span><strong>{member.name}</strong><small>{member.role === "OWNER" ? "Keeps everything together" : member.role === "VIEWER" ? "Here for the plans" : "Planning with you"}</small></span>
                <RoleBadge role={member.role} />
              </div>
            ))}
            {members.length === 0 && <p className="muted-copy">No active household members were returned.</p>}
          </div>
          {activeHousehold.role === "OWNER" && (
            <LinkButton className="panel-action" href="/households/members" variant="secondary">Invite someone</LinkButton>
          )}
        </Panel>
      </div>
    </div>
  );
}

export function HouseholdsPage() {
  const { snapshot, setActiveHousehold, user, refresh, notify } = useApp();
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [deletingHouseholdId, setDeletingHouseholdId] = useState<string | null>(null);

  async function createHousehold(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user) {
      return;
    }
    setSaving(true);
    setError("");
    try {
      const created = await householdApi.createHousehold(name);
      await setActiveHousehold(created.household.householdId);
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "The household could not be created.");
    } finally {
      setSaving(false);
    }
  }

  async function deleteHousehold(householdId: string, householdName: string) {
    setSaving(true);
    setError("");
    try {
      await householdApi.deleteHousehold(householdId, householdName);
      notify("Household deleted successfully.");
      await refresh();
      setDeletingHouseholdId(null);
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "The household could not be deleted.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="page-stack">
      <PageHeading eyebrow="YOUR PEOPLE, YOUR PLANS" title="Households" description="Keep each family or travel group in its own private space." />
      {error && <Notice tone="error">{error}</Notice>}
      <div className="household-grid">
        {(snapshot?.households ?? []).map((household, index) => (
          <article className={`household-card household-card-${index % 2}`} key={household.id}>
            <div className="household-card-top">
              <span className="household-emblem"><Icon name={index % 2 === 0 ? "home" : "users"} size={21} /></span>
              <RoleBadge role={household.role} />
            </div>
            <h2>{household.name}</h2>
            <p>Your role: {household.role.toLowerCase()}</p>
            <div className="household-card-actions">
              <Button
                variant="secondary"
                onClick={() => void setActiveHousehold(household.id)}
              >
                Open household <Icon name="arrow" size={16} />
              </Button>
              {household.role === "OWNER" && (
                <Button
                  variant="ghost"
                  onClick={() => setDeletingHouseholdId(household.id)}
                  aria-label={`Delete ${household.name}`}
                >
                  Delete
                </Button>
              )}
            </div>
            {deletingHouseholdId === household.id && (
              <div className="household-delete-dialog">
                <div className="dialog-overlay" onClick={() => setDeletingHouseholdId(null)} />
                <div className="dialog-content">
                  <h3>Delete household?</h3>
                  <p>Are you sure you want to delete the household "{household.name}"?</p>
                  <div className="dialog-buttons">
                    <Button
                      variant="danger"
                      disabled={saving}
                      onClick={() => void deleteHousehold(household.id, household.name)}
                    >
                      {saving ? "Deleting…" : "Yes, delete"}
                    </Button>
                    <Button
                      variant="secondary"
                      onClick={() => setDeletingHouseholdId(null)}
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </article>
        ))}
        <article className="household-create-card">
          <span className="create-mark"><Icon name="plus" size={22} /></span>
          <h2>A new travel circle?</h2>
          <p>Create another household for a different group of people.</p>
          <form className="create-household-form" onSubmit={(event) => void createHousehold(event)}>
            <TextField
              label="Household name"
              maxLength={80}
              minLength={2}
              name="householdName"
              onChange={(event) => setName(event.target.value)}
              placeholder="e.g. The cousins"
              required
              value={name}
            />
            <Button disabled={saving} type="submit">{saving ? "Creatingâ€¦" : "Create household"}</Button>
          </form>
        </article>
      </div>
      <Notice tone="info">
        A person can have a different role in every household. Switching
        households switches the plans and permissions you see.
      </Notice>
    </div>
  );
}

export function MembersPage() {
  const { snapshot, user, refresh, notify } = useApp();
  const [email, setEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<"MEMBER" | "VIEWER">("MEMBER");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [transferTarget, setTransferTarget] = useState("");
  const [actorNextRole, setActorNextRole] = useState<"OWNER" | "MEMBER">("MEMBER");

  const [deletingHousehold, setDeletingHousehold] = useState(false);
  const [deleteConfirmName, setDeleteConfirmName] = useState("");
  const [deleteConfirmPermanent, setDeleteConfirmPermanent] = useState(false);
  const household = snapshot?.activeHousehold;
  const isOwner = household?.role === "OWNER";

  async function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user || !household) {
      return;
    }

  setSaving(true);
  setError("");

  try {
    const invitation = await householdApi.invite(
      household.id,
      email,
      inviteRole,
    );

    await refresh();
    setEmail("");

    notify(`Invitation created for ${invitation.email}.`);
  } catch (issue) {
    setError(
      issue instanceof Error
        ? issue.message
        : "The invitation could not be created.",
    );
  } finally {
    setSaving(false);
  }
}


  async function changeRole(targetUserId: string, role: HouseholdRole) {
    if (!user || !household) {
      return;
    }
    setError("");
    try {
      await householdApi.changeMemberRole(household.id, targetUserId, role);
      await refresh();
      notify("Household role updated.");
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "The role could not be changed.");
    }
  }

  async function removeMember(targetUserId: string) {
    if (!user || !household) {
      return;
    }
    setError("");
    try {
      await householdApi.removeMember(household.id, targetUserId);
      await refresh();
      notify("Member removed.");
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "The member could not be removed.");
    }
  }

  async function revokeInvitation(invitationId: string) {
    if (!user || !household) {
      return;
    }
    setError("");
    try {
      await householdApi.revokeInvitation(household.id, invitationId);
      await refresh();
      notify("Invitation revoked.");
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "The invitation could not be revoked.");
    }
  }

  async function transfer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user || !household || !transferTarget) {
      return;
    }
    setSaving(true);
    setError("");
    try {
      await householdApi.transferOwnership(household.id, transferTarget, actorNextRole);
      await refresh();
      setTransferTarget("");
      notify("Ownership updated.");
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "Ownership could not be transferred.");
    } finally {
      setSaving(false);
    }
  }


  async function deleteHousehold() {
    if (!user || !household) {
      return;
    }
    if (deleteConfirmName !== household.name) {
      setError("Please enter the exact household name to confirm deletion.");
      return;
    }
    if (!deleteConfirmPermanent) {
      setError("Please confirm that you understand this action is permanent.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await householdApi.deleteHousehold(household.id, household.name);
      notify("Household marked for deletion. It will be permanently removed in 30 days.");
      await refresh();
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "The household could not be deleted.");
    } finally {
      setSaving(false);
      setDeletingHousehold(false);
      setDeleteConfirmName("");
      setDeleteConfirmPermanent(false);
    }
  }
  if (!household) {
    return <><PageHeading eyebrow="YOUR TRAVEL CIRCLE" title="Members & invitations" /><MissingHousehold /></>;
  }

  return (
    <div className="page-stack">
      <PageHeading
        eyebrow={household.name.toUpperCase()}
        title="The people in your plans"
        description="A good trip is even better when everyone knows whatâ€™s happening."
        action={isOwner ? <span className="owner-caption">Owner tools</span> : undefined}
      />
      <div className="member-page-grid">
        <Panel title={`Members (${snapshot?.members.length ?? 0})`} className="member-panel">
          {error && <Notice tone="error">{error}</Notice>}
          <div className="member-table">
            {(snapshot?.members ?? []).map((member) => (
              <div className="member-row" key={member.userId}>
                <Avatar name={member.name} />
                <span className="member-row-identity">
                  <strong>{member.name}{member.userId === user?.id ? " (you)" : ""}</strong>
                  {member.email && <small>{member.email}</small>}
                </span>
                {isOwner && member.userId !== user?.id ? (
                  <div className="member-row-actions">
                    <label className="sr-only" htmlFor={`role-${member.userId}`}>Role for {member.name}</label>
                    <select
                      id={`role-${member.userId}`}
                      aria-label={`Role for ${member.name}`}
                      onChange={(event) => void changeRole(member.userId, event.target.value as HouseholdRole)}
                      value={member.role}
                    >
                      <option value="OWNER">Owner</option>
                      <option value="MEMBER">Member</option>
                      <option value="VIEWER">Viewer</option>
                    </select>
                    <button className="icon-button danger-icon" onClick={() => void removeMember(member.userId)} type="button" aria-label={`Remove ${member.name}`}>
                      <Icon name="close" size={17} />
                    </button>
                  </div>
                ) : (
                  <RoleBadge role={member.role} />
                )}
              </div>
            ))}
          </div>
          {!isOwner && (
            <Notice tone="info">
              Only a household Owner can manage invitations or change roles.
            </Notice>
          )}
        </Panel>

        <div className="member-side-stack">
          {isOwner && (
            <Panel title="Invite someone">
              <p className="panel-copy">Theyâ€™ll be added as a Member or Viewer after accepting an invitation.</p>
              <form className="form-stack" onSubmit={(event) => void invite(event)}>
                <TextField
                  autoComplete="email"
                  label="Their email address"
                  name="inviteEmail"
                  onChange={(event) => setEmail(event.target.value)}
                  required
                  type="email"
                  value={email}
                />
                <SelectField
                  label="Household role"
                  name="inviteRole"
                  onChange={(event) => setInviteRole(event.target.value as "MEMBER" | "VIEWER")}
                  value={inviteRole}
                >
                  <option value="MEMBER">Member Â· can help plan</option>
                  <option value="VIEWER">Viewer Â· can read plans</option>
                </SelectField>
                <Button disabled={saving} icon="plus" type="submit">
                  {saving ? "Addingâ€¦" : "Create invitation"}
                </Button>
              </form>
              <p className="panel-copy">Invitations expire after seven days and can only be accepted once by the matching verified email address.</p>
            </Panel>
          )}

          <Panel title={`Pending invitations (${snapshot?.invitations.length ?? 0})`}>
            {snapshot?.invitations.length ? (
              <div className="invitation-list">
                {snapshot.invitations.map((invitation) => (
                  <div className="invitation-row" key={invitation.id}>
                    <span className="invitation-avatar"><Icon name="plus" size={16} /></span>
                    <span>
                      <strong>{invitation.email}</strong>
                      <small>
                        {invitation.role.toLowerCase()} · {invitation.token ? "needs to accept invitation" : "needs to register and verify email"}
                      </small>
                    </span>
                    {isOwner && <button className="text-button" onClick={() => void revokeInvitation(invitation.id)} type="button">Revoke</button>}
                  </div>
                ))}
              </div>
            ) : (
              <p className="muted-copy">No invitations waiting. Invite someone when you're ready.</p>
            )}
          </Panel>

          {isOwner && (snapshot?.members ?? []).some((member) => member.role !== "OWNER") && (
            <Panel title="Pass the planning hat">
              <p className="panel-copy">Choose an accepted Member or Viewer to become an Owner.</p>
              <form className="form-stack" onSubmit={(event) => void transfer(event)}>
                <SelectField
                  label="New Owner"
                  name="transferTarget"
                  onChange={(event) => setTransferTarget(event.target.value)}
                  required
                  value={transferTarget}
                >
                  <option value="">Choose a household member</option>
                  {(snapshot?.members ?? []).filter((member) => member.userId !== user?.id && member.role !== "OWNER").map((member) => (
                    <option key={member.userId} value={member.userId}>{member.name} Â· {member.role.toLowerCase()}</option>
                  ))}
                </SelectField>
                <SelectField
                  label="Your role after the transfer"
                  name="actorNextRole"
                  onChange={(event) => setActorNextRole(event.target.value as "OWNER" | "MEMBER")}
                  value={actorNextRole}
                >
                  <option value="MEMBER">Become a Member</option>
                  <option value="OWNER">Remain an Owner</option>
                </SelectField>
                <Button disabled={saving || !transferTarget} variant="secondary" type="submit">Transfer ownership</Button>
              </form>
            </Panel>
          )}

          {isOwner && (
            <Panel title="Delete household" className="danger-panel">
              {!deletingHousehold ? (
                <div>
                  <p className="panel-copy">Permanently remove this household and all shared plans. Owners can recover within 30 days.</p>
                  <Button variant="danger" onClick={() => setDeletingHousehold(true)}>Delete household</Button>
                </div>
              ) : (
                <div className="deletion-confirmation">
                  <p className="panel-copy"><strong>This action cannot be undone.</strong> Type the household name to confirm.</p>
                  <TextField
                    label="Household name"
                    name="confirmHouseholdName"
                    onChange={(event) => setDeleteConfirmName(event.target.value)}
                    placeholder={household.name}
                    value={deleteConfirmName}
                  />
                  <label className="checkbox-label">
                    <input
                      type="checkbox"
                      checked={deleteConfirmPermanent}
                      onChange={(event) => setDeleteConfirmPermanent(event.target.checked)}
                    />
                    <span>I understand this is permanent and cannot be recovered after 30 days</span>
                  </label>
                  <div className="button-group">
                    <Button
                      disabled={saving || deleteConfirmName !== household.name || !deleteConfirmPermanent}
                      variant="danger"
                      onClick={() => void deleteHousehold()}
                    >
                      {saving ? "Deleting…" : "Yes, delete permanently"}
                    </Button>
                    <Button variant="secondary" onClick={() => { setDeletingHousehold(false); setDeleteConfirmName(""); setDeleteConfirmPermanent(false); }}>Cancel</Button>
                  </div>
                </div>
              )}
            </Panel>
          )}
        </div>
      </div>
      <Notice tone="info">
        The API checks household membership and role for every operation. Hiding
        controls in this page is only a usability aid.
      </Notice>
    </div>
  );
}

export function TripsPage() {
  const { snapshot, navigate } = useApp();
  if (!snapshot?.activeHousehold) {
    return (
      <>
        <PageHeading eyebrow="YOUR PLANNER" title="Trips" />
        <MissingHousehold />
      </>
    );
  }
  const canPlan = canEdit(snapshot?.activeHousehold?.role);
  return (
    <div className="page-stack">
      <PageHeading
        eyebrow={snapshot?.activeHousehold?.name.toUpperCase() ?? "YOUR PLANNER"}
        title="Trips"
        description="A little anticipation is part of the fun."
        action={canPlan ? <Button icon="plus" onClick={() => navigate("/trips/new")}>Create a trip</Button> : undefined}
      />
      {snapshot?.trips.length ? (
        <div className="trip-grid">
          {snapshot.trips.map((trip) => <TripCard key={trip.id} trip={trip} />)}
        </div>
      ) : (
        <EmptyState
          title="No trips on the calendar"
          description="Start a plan, then invite your household to fill in the details."
          action={canPlan ? <Button onClick={() => navigate("/trips/new")}>Create your first trip</Button> : undefined}
        />
      )}
      {!canPlan && snapshot?.activeHousehold && (
        <Notice tone="info">You have Viewer access here. Ask an Owner to add or change a trip.</Notice>
      )}
    </div>
  );
}

export function CreateTripPage() {
  const { snapshot, user, refresh, navigate, notify } = useApp();
  const household = snapshot?.activeHousehold;
  const [values, setValues] = useState({
    name: "",
    destination: "",
    startDate: "",
    endDate: "",
    timeZone: "Europe/London",
    currencyCode: "GBP",
    budget: "",
  });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  if (!household) {
    return <><PageHeading eyebrow="NEW ADVENTURE" title="Create a trip" /><MissingHousehold /></>;
  }
  if (!canEdit(household.role)) {
    return <><PageHeading eyebrow={household.name.toUpperCase()} title="Create a trip" /><Notice tone="warning">Your Viewer role is read-only. An Owner can change your access.</Notice></>;
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user || !household) {
      return;
    }
    setSaving(true);
    setError("");
    const budgetMajor = values.budget.trim() === "" ? 0 : Number(values.budget);
    const input: NewTripInput = {
      name: values.name,
      destination: values.destination,
      startDate: values.startDate,
      endDate: values.endDate,
      timeZone: values.timeZone,
      currencyCode: values.currencyCode,
      budgetMinor: Math.round(budgetMajor * 100),
    };
    try {
      const tripId = await mockService.createTrip(user.id, household.id, input);
      await refresh();
      notify("Your trip is ready to plan.");
      navigate(`/trips/${tripId}`);
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "The trip could not be created.");
    } finally {
      setSaving(false);
    }
  }

  function update<K extends keyof typeof values>(key: K, value: (typeof values)[K]) {
    setValues((current) => ({ ...current, [key]: value }));
  }

  return (
    <div className="page-stack narrow-page">
      <a className="back-link" href="/trips"><Icon name="back" size={17} /> Back to trips</a>
      <PageHeading eyebrow="A NEW ADVENTURE" title="Letâ€™s start with the big picture." description="You can add the lovely little details as you go." />
      <Panel className="form-panel">
        <form className="form-stack" onSubmit={(event) => void submit(event)}>
          {error && <Notice tone="error">{error}</Notice>}
          <TextField
            autoFocus
            label="Trip name"
            maxLength={120}
            minLength={2}
            name="tripName"
            onChange={(event) => update("name", event.target.value)}
            placeholder="e.g. Our week by the sea"
            required
            value={values.name}
          />
          <TextField
            label="Where are you going?"
            maxLength={200}
            name="destination"
            onChange={(event) => update("destination", event.target.value)}
            placeholder="A town, region or somewhere to decide together"
            value={values.destination}
          />
          <div className="form-row">
            <TextField
              label="First day"
              name="startDate"
              onChange={(event) => update("startDate", event.target.value)}
              required
              type="date"
              value={values.startDate}
            />
            <TextField
              label="Last day"
              name="endDate"
              onChange={(event) => update("endDate", event.target.value)}
              required
              type="date"
              value={values.endDate}
            />
          </div>
          <div className="form-row">
            <SelectField
              label="Trip time zone"
              name="timeZone"
              onChange={(event) => update("timeZone", event.target.value)}
              value={values.timeZone}
            >
              <option value="Europe/London">UK Â· Europe/London</option>
              <option value="Europe/Paris">Central Europe Â· Europe/Paris</option>
              <option value="America/New_York">Eastern US Â· America/New_York</option>
              <option value="Asia/Tokyo">Japan Â· Asia/Tokyo</option>
            </SelectField>
            <SelectField
              label="Trip currency"
              name="currencyCode"
              onChange={(event) => update("currencyCode", event.target.value)}
              value={values.currencyCode}
            >
              <option value="GBP">GBP Â· Pound sterling</option>
              <option value="EUR">EUR Â· Euro</option>
              <option value="USD">USD Â· US dollar</option>
            </SelectField>
          </div>
          <TextField
            label="Planned budget (optional)"
            min="0"
            name="budget"
            onChange={(event) => update("budget", event.target.value)}
            placeholder="0.00"
            step="0.01"
            type="number"
            value={values.budget}
          />
          <p className="field-hint">The budget and expenses use the same currency. No conversions or live prices.</p>
          <div className="form-actions">
            <a className="button button-ghost" href="/trips">Cancel</a>
            <Button disabled={saving} icon="arrow" type="submit">{saving ? "Creatingâ€¦" : "Create trip"}</Button>
          </div>
        </form>
      </Panel>
    </div>
  );
}

function TripTabs({ tripId, current }: { tripId: string; current: string }) {
  const links = [
    { label: "Overview", path: `/trips/${tripId}` },
    { label: "Itinerary", path: `/trips/${tripId}/itinerary` },
    { label: "Budget", path: `/trips/${tripId}/budget` },
    { label: "Packing", path: `/trips/${tripId}/packing` },
    { label: "Documents", path: "/documents" },
  ];
  return (
    <nav className="trip-tabs" aria-label="Trip sections">
      {links.map((link) => (
        <a
          aria-current={current === link.label ? "page" : undefined}
          className={current === link.label ? "trip-tab trip-tab-active" : "trip-tab"}
          href={link.path}
          key={link.label}
        >
          {link.label}
        </a>
      ))}
    </nav>
  );
}

export function TripDetailsPage({ tripId }: { tripId: string }) {
  const { snapshot, navigate } = useApp();
  const trip = selectedTrip(snapshot, tripId);
  if (!trip || !snapshot?.activeHousehold) {
    return <MissingTrip />;
  }
  const activities = snapshot.activities
    .filter((activity) => activity.tripId === trip.id)
    .sort((a, b) => a.localDate.localeCompare(b.localDate) || (a.startsAt ?? "99:99").localeCompare(b.startsAt ?? "99:99"));
  const expenses = snapshot.expenses.filter((expense) => expense.tripId === trip.id);
  const items = snapshot.packingItems.filter((item) => item.tripId === trip.id);
  const documents = snapshot.documents.filter((document) => document.tripId === trip.id);
  const spent = expenses.reduce((sum, expense) => sum + expense.amountMinor, 0);
  const days = new Set(activities.map((activity) => activity.localDate)).size;

  return (
    <div className="page-stack">
      <a className="back-link" href="/trips"><Icon name="back" size={17} /> All trips</a>
      <section className="trip-detail-hero">
        <div>
          <div className="trip-detail-meta"><StatusBadge status={trip.status} /><span>{formatDate(trip.startDate)} â€” {formatDate(trip.endDate)}</span></div>
          <h1>{trip.name}</h1>
          <p><Icon name="globe" size={16} /> {trip.destination || "Destination to be decided"} <span className="meta-separator">Â·</span> {tripDays(trip)} days <span className="meta-separator">Â·</span> {trip.timeZone}</p>
        </div>
        <div className="trip-detail-art" aria-hidden="true">
          <span className="detail-sun" /><span className="detail-hill detail-hill-back" /><span className="detail-hill detail-hill-front" /><span className="detail-water" />
        </div>
      </section>
      <TripTabs current="Overview" tripId={trip.id} />
      <section className="trip-overview-grid">
        <Panel title="A few days at a glance" className="overview-primary">
          <div className="overview-stats">
            <div><strong>{days}</strong><span>days with plans</span></div>
            <div><strong>{activities.length}</strong><span>itinerary ideas</span></div>
            <div><strong>{snapshot.members.length}</strong><span>people together</span></div>
          </div>
          <div className="overview-next">
            <span className="small-icon"><Icon name="calendar" size={18} /></span>
            <div><strong>{activities[0]?.title ?? "Add the first plan"}</strong><small>{activities[0] ? `${formatDate(activities[0].localDate)}${activities[0].startsAt ? ` Â· ${activities[0].startsAt}` : ""}` : "Your itinerary is ready when you are."}</small></div>
            <a href={`/trips/${trip.id}/itinerary`} aria-label="Open itinerary"><Icon name="arrow" size={18} /></a>
          </div>
        </Panel>
        <Panel title="Budget so far" action={<a className="subtle-link" href={`/trips/${trip.id}/budget`}>Details <Icon name="arrow" size={15} /></a>}>
          <div className="budget-summary">
            <strong>{money(spent, trip.currencyCode)}</strong>
            <span>of {money(trip.budgetMinor, trip.currencyCode)}</span>
          </div>
          <div className="progress-track" aria-label={`${Math.min(100, Math.round((spent / Math.max(trip.budgetMinor, 1)) * 100))}% of trip budget spent`}>
            <span style={{ width: `${Math.min(100, (spent / Math.max(trip.budgetMinor, 1)) * 100)}%` }} />
          </div>
          <p className="muted-copy">{expenses.length} expenses added</p>
        </Panel>
        <Panel title="Packing list" action={<a className="subtle-link" href={`/trips/${trip.id}/packing`}>Open list <Icon name="arrow" size={15} /></a>}>
          <div className="packing-mini-list">
            {items.slice(0, 3).map((item) => (
              <div className="packing-mini-row" key={item.id}>
                <span className={item.isPacked ? "mini-check mini-check-done" : "mini-check"}>{item.isPacked && <Icon name="check" size={12} />}</span>
                <span className={item.isPacked ? "packed-label" : ""}>{item.label}</span>
              </div>
            ))}
            {items.length === 0 && <p className="muted-copy">Nothing in the suitcase just yet.</p>}
          </div>
        </Panel>
        <Panel title="Booking details" action={<a className="subtle-link" href="/documents">All files <Icon name="arrow" size={15} /></a>}>
          {documents.length ? documents.slice(0, 2).map((document) => (
            <div className="document-mini-row" key={document.id}><span className="file-mark"><Icon name="file" size={17} /></span><span>{document.fileName}</span></div>
          )) : <p className="muted-copy">Keep confirmations together when you have them.</p>}
        </Panel>
      </section>
      <div className="trip-action-row">
        {canEdit(snapshot.activeHousehold.role) && <Button variant="secondary" onClick={() => navigate(`/trips/${trip.id}/itinerary`)}>Add to itinerary</Button>}
        <Button variant="ghost" onClick={() => navigate(`/trips/${trip.id}/budget`)}>View budget</Button>
      </div>
    </div>
  );
}

export function ItineraryPage({ tripId }: { tripId: string }) {
  const { snapshot, user, refresh, notify } = useApp();
  const currentSnapshot = snapshot;
  const trip = selectedTrip(currentSnapshot, tripId);
  const activeHousehold = currentSnapshot?.activeHousehold;
  const [date, setDate] = useState(trip?.startDate ?? "");
  const [time, setTime] = useState("");
  const [title, setTitle] = useState("");
  const [location, setLocation] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  if (!currentSnapshot || !trip || !activeHousehold) {
    return <MissingTrip />;
  }
  const tripKey = trip.id;
  const householdKey = activeHousehold.id;
  const canPlan = canEdit(activeHousehold.role);
  const activities = currentSnapshot.activities
    .filter((activity) => activity.tripId === trip.id)
    .sort((a, b) => a.localDate.localeCompare(b.localDate) || (a.startsAt ?? "99:99").localeCompare(b.startsAt ?? "99:99"));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user) {
      return;
    }
    setSaving(true);
    setError("");
    const input: NewActivityInput = {
      localDate: date,
      startsAt: time,
      title,
      locationText: location,
    };
    try {
      await mockService.addActivity(user.id, householdKey, tripKey, input);
      await refresh();
      setTitle("");
      setLocation("");
      setTime("");
      notify("Itinerary idea added.");
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "The itinerary could not be updated.");
    } finally {
      setSaving(false);
    }
  }

  const grouped = activities.reduce<Record<string, typeof activities>>((groups, activity) => {
    (groups[activity.localDate] ??= []).push(activity);
    return groups;
  }, {});

  return (
    <div className="page-stack">
      <a className="back-link" href={`/trips/${trip.id}`}><Icon name="back" size={17} /> Back to trip</a>
      <PageHeading eyebrow={trip.name.toUpperCase()} title="The days in between" description="Make a little plan, then leave some space for surprises." />
      <TripTabs current="Itinerary" tripId={trip.id} />
      <div className="itinerary-layout">
        <Panel title={`${activities.length} ideas for your days`} className="itinerary-panel">
          {activities.length ? (
            <div className="itinerary-days">
              {Object.entries(grouped).map(([localDate, entries]) => (
                <section className="itinerary-day" key={localDate}>
                  <div className="itinerary-day-date">
                    <span>{formatDate(localDate, { weekday: "short" })}</span>
                    <strong>{formatDate(localDate, { day: "numeric", month: "short" })}</strong>
                  </div>
                  <div className="itinerary-day-events">
                    {entries.map((activity) => (
                      <article className="itinerary-event" key={activity.id}>
                        <span className="event-time">{activity.startsAt || "Whenever"}</span>
                        <div className="event-dot" />
                        <div className="event-copy">
                          <strong>{activity.title}</strong>
                          {activity.locationText && <span>{activity.locationText}</span>}
                          {activity.notes && <small>{activity.notes}</small>}
                        </div>
                      </article>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          ) : (
            <EmptyState title="A blank page, in the best way" description="Add the first idea and start shaping your days." />
          )}
        </Panel>

        {canPlan ? (
          <Panel className="side-form-panel" title="Add an idea">
            {error && <Notice tone="error">{error}</Notice>}
            <form className="form-stack" onSubmit={(event) => void submit(event)}>
              <TextField
                label="What are you thinking?"
                maxLength={120}
                minLength={2}
                name="activityTitle"
                onChange={(event) => setTitle(event.target.value)}
                placeholder="e.g. Ice cream by the harbour"
                required
                value={title}
              />
              <TextField
                label="Day"
                max={trip.endDate}
                min={trip.startDate}
                name="activityDate"
                onChange={(event) => setDate(event.target.value)}
                required
                type="date"
                value={date}
              />
              <TextField label="Time (optional)" name="activityTime" onChange={(event) => setTime(event.target.value)} type="time" value={time} />
              <TextField label="Where? (optional)" name="activityLocation" onChange={(event) => setLocation(event.target.value)} placeholder="Add a place" value={location} />
              <Button disabled={saving} icon="plus" type="submit">{saving ? "Addingâ€¦" : "Add to the day"}</Button>
            </form>
            <p className="mock-explainer">Times are shown in {trip.timeZone} for this prototype.</p>
          </Panel>
        ) : (
          <Notice tone="info">You can browse the itinerary, but only Owners and Members can edit it.</Notice>
        )}
      </div>
    </div>
  );
}

export function BudgetPage({ tripId }: { tripId: string }) {
  const { snapshot, user, refresh, notify } = useApp();
  const currentSnapshot = snapshot;
  const trip = selectedTrip(currentSnapshot, tripId);
  const activeHousehold = currentSnapshot?.activeHousehold;
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("Food");
  const [date, setDate] = useState(trip?.startDate ?? "");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const expenses = useMemo(
    () => snapshot?.expenses.filter((expense) => expense.tripId === tripId) ?? [],
    [snapshot?.expenses, tripId],
  );
  const spent = expenses.reduce((sum, expense) => sum + expense.amountMinor, 0);

  if (!currentSnapshot || !trip || !activeHousehold) {
    return <MissingTrip />;
  }
  const tripKey = trip.id;
  const householdKey = activeHousehold.id;
  const tripCurrency = trip.currencyCode;
  const canPlan = canEdit(activeHousehold.role);
  const remaining = trip.budgetMinor - spent;
  const percent = trip.budgetMinor ? Math.min(100, (spent / trip.budgetMinor) * 100) : 0;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user) {
      return;
    }
    if (!/^\d+(?:\.\d{1,2})?$/.test(amount)) {
      setError("Enter an amount with no more than two decimal places.");
      return;
    }
    setSaving(true);
    setError("");
    const input: NewExpenseInput = {
      expenseDate: date,
      description,
      category,
      amountMinor: Math.round(Number(amount) * 100),
      currencyCode: tripCurrency,
    };
    try {
      await mockService.addExpense(user.id, householdKey, tripKey, input);
      await refresh();
      setAmount("");
      setDescription("");
      notify("Expense added to the trip.");
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "The expense could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="page-stack">
      <a className="back-link" href={`/trips/${trip.id}`}><Icon name="back" size={17} /> Back to trip</a>
      <PageHeading eyebrow={trip.name.toUpperCase()} title="Keep the costs in view" description="A clear picture of the plan, without the spreadsheet." />
      <TripTabs current="Budget" tripId={trip.id} />
      <section className="budget-hero">
        <div className="budget-hero-main">
          <span className="budget-kicker">SPENT SO FAR</span>
          <strong>{money(spent, trip.currencyCode)}</strong>
          <span>of {money(trip.budgetMinor, trip.currencyCode)} planned</span>
          <div className="budget-progress">
            <span style={{ width: `${percent}%` }} />
          </div>
          <small>{remaining >= 0 ? `${money(remaining, trip.currencyCode)} left in the plan` : `${money(Math.abs(remaining), trip.currencyCode)} over the planned amount`}</small>
        </div>
        <div className="budget-hero-note">
          <span className="budget-note-icon"><Icon name="wallet" size={22} /></span>
          <strong>One trip, one currency.</strong>
          <p>Every expense is recorded in {trip.currencyCode}. No conversions or payment details.</p>
        </div>
      </section>

      <div className="budget-layout">
        <Panel title={`Expenses (${expenses.length})`} className="expenses-panel">
          {expenses.length ? (
            <div className="expense-list">
              {expenses.slice().sort((a, b) => b.expenseDate.localeCompare(a.expenseDate)).map((expense) => (
                <article className="expense-row" key={expense.id}>
                  <span className={`expense-category expense-category-${expense.category.toLowerCase()}`}><Icon name="wallet" size={18} /></span>
                  <span className="expense-copy"><strong>{expense.description}</strong><small>{expense.category} Â· {formatDate(expense.expenseDate)} Â· paid by {expense.paidBy}</small></span>
                  <strong className="expense-amount">{money(expense.amountMinor, expense.currencyCode)}</strong>
                </article>
              ))}
            </div>
          ) : (
            <EmptyState title="No expenses yet" description="Add the shared costs as you go, so everyone stays in the loop." />
          )}
        </Panel>
        {canPlan ? (
          <Panel title="Add an expense" className="side-form-panel">
            {error && <Notice tone="error">{error}</Notice>}
            <form className="form-stack" onSubmit={(event) => void submit(event)}>
              <TextField
                label={`Amount (${trip.currencyCode})`}
                min="0.01"
                name="expenseAmount"
                onChange={(event) => setAmount(event.target.value)}
                placeholder="0.00"
                required
                step="0.01"
                type="number"
                value={amount}
              />
              <TextField label="What was it for?" maxLength={120} name="expenseDescription" onChange={(event) => setDescription(event.target.value)} placeholder="e.g. Train tickets" required value={description} />
              <SelectField label="Category" name="expenseCategory" onChange={(event) => setCategory(event.target.value)} value={category}>
                {["Food", "Travel", "Accommodation", "Activities", "Other"].map((item) => <option key={item}>{item}</option>)}
              </SelectField>
              <TextField label="Date" max={trip.endDate} min={trip.startDate} name="expenseDate" onChange={(event) => setDate(event.target.value)} required type="date" value={date} />
              <Button disabled={saving} icon="plus" type="submit">{saving ? "Addingâ€¦" : "Add expense"}</Button>
            </form>
          </Panel>
        ) : (
          <Notice tone="info">Your Viewer role lets you see the budget, but not add or change costs.</Notice>
        )}
      </div>
    </div>
  );
}

export function PackingPage({ tripId }: { tripId: string }) {
  const { snapshot, user, refresh, notify } = useApp();
  const currentSnapshot = snapshot;
  const trip = selectedTrip(currentSnapshot, tripId);
  const activeHousehold = currentSnapshot?.activeHousehold;
  const [label, setLabel] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  if (!currentSnapshot || !trip || !activeHousehold) {
    return <MissingTrip />;
  }
  const tripKey = trip.id;
  const householdKey = activeHousehold.id;
  const canPlan = canEdit(activeHousehold.role);
  const items = currentSnapshot.packingItems.filter((item) => item.tripId === trip.id);
  const packed = items.filter((item) => item.isPacked).length;

  async function addItem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user) {
      return;
    }
    setSaving(true);
    setError("");
    try {
      await mockService.addPackingItem(user.id, householdKey, tripKey, label, Number(quantity));
      await refresh();
      setLabel("");
      setQuantity("1");
      notify("Item added to the packing list.");
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "The item could not be added.");
    } finally {
      setSaving(false);
    }
  }

  async function toggle(itemId: string, isPacked: boolean) {
    if (!user) {
      return;
    }
    try {
      await mockService.setPacked(user.id, householdKey, itemId, isPacked);
      await refresh();
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "The item could not be updated.");
    }
  }

  return (
    <div className="page-stack">
      <a className="back-link" href={`/trips/${trip.id}`}><Icon name="back" size={17} /> Back to trip</a>
      <PageHeading eyebrow={trip.name.toUpperCase()} title="A little less to remember" description="Pack together, and leave the last-minute scramble behind." />
      <TripTabs current="Packing" tripId={trip.id} />
      <section className="packing-progress-card">
        <div><span className="packing-progress-icon"><Icon name="suitcase" size={22} /></span><span><strong>{packed} of {items.length} packed</strong><small>Little by little, youâ€™re getting there.</small></span></div>
        <div className="progress-track"><span style={{ width: `${items.length ? (packed / items.length) * 100 : 0}%` }} /></div>
      </section>
      <div className="packing-layout">
        <Panel title="For everyone" className="packing-list-panel">
          {error && <Notice tone="error">{error}</Notice>}
          {items.length ? (
            <div className="packing-list">
              {items.map((item) => (
                <label className={`packing-item${item.isPacked ? " packing-item-done" : ""}`} key={item.id}>
                  <input
                    checked={item.isPacked}
                    disabled={!canPlan}
                    onChange={(event) => void toggle(item.id, event.target.checked)}
                    type="checkbox"
                  />
                  <span className="packing-custom-check" aria-hidden="true">{item.isPacked && <Icon name="check" size={14} />}</span>
                  <span className="packing-item-label">{item.label}<small>{item.quantity > 1 ? `Quantity ${item.quantity}` : "One item"}</small></span>
                  {item.isPacked && <span className="packed-tag">Packed</span>}
                </label>
              ))}
            </div>
          ) : (
            <EmptyState title="The suitcase is still empty" description="Add the essentials now, and keep adding as the trip gets closer." />
          )}
        </Panel>
        {canPlan ? (
          <Panel title="Add to the list" className="side-form-panel">
            {error && <Notice tone="error">{error}</Notice>}
            <form className="form-stack" onSubmit={(event) => void addItem(event)}>
              <TextField label="What should we pack?" maxLength={100} name="packingLabel" onChange={(event) => setLabel(event.target.value)} placeholder="e.g. Sun cream" required value={label} />
              <TextField label="How many?" min="1" name="packingQuantity" onChange={(event) => setQuantity(event.target.value)} required type="number" value={quantity} />
              <Button disabled={saving} icon="plus" type="submit">{saving ? "Addingâ€¦" : "Add item"}</Button>
            </form>
          </Panel>
        ) : (
          <Notice tone="info">Your Viewer role lets you see the list. Ask an Owner or Member to update it.</Notice>
        )}
      </div>
    </div>
  );
}

export function DocumentsPage() {
  const { snapshot, user, refresh, notify } = useApp();
  const [selectedTrip, setSelectedTrip] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [downloadMessage, setDownloadMessage] = useState("");
  const household = snapshot?.activeHousehold;
  const canPlan = canEdit(household?.role);
  const documents = snapshot?.documents ?? [];

  if (!household) {
    return <><PageHeading eyebrow="YOUR HOUSEHOLD" title="Booking documents" /><MissingHousehold /></>;
  }

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || !user || !household) {
      setError("Choose a file to add its mock details.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await mockService.addDocument(user.id, household.id, selectedTrip || undefined, file);
      await refresh();
      setFile(null);
      const input = document.getElementById("booking-document") as HTMLInputElement | null;
      if (input) {
        input.value = "";
      }
      notify("Document details added. No file was uploaded.");
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "The document could not be added.");
    } finally {
      setSaving(false);
    }
  }

  async function download(documentId: string) {
    if (!user || !household) {
      return;
    }
    setError("");
    try {
      const fileName = await mockService.downloadDocument(user.id, household.id, documentId);
      setDownloadMessage(`${fileName} is authorised in the mock service. No file was transferred.`);
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "The document could not be opened.");
    }
  }

  async function remove(documentId: string) {
    if (!user || !household) {
      return;
    }
    setError("");
    try {
      await mockService.deleteDocument(user.id, household.id, documentId);
      await refresh();
      notify("Document details removed.");
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "The document could not be removed.");
    }
  }

  return (
    <div className="page-stack">
      <PageHeading eyebrow={household.name.toUpperCase()} title="The important bits, together" description="Keep booking details close by, and private to your household." />
      <Notice tone="info">Prototype only: these are mock document details. Files are not uploaded or stored.</Notice>
      {error && <Notice tone="error">{error}</Notice>}
      {downloadMessage && <Notice tone="success">{downloadMessage}</Notice>}
      <div className="documents-layout">
        <Panel title={`Booking documents (${documents.length})`} className="documents-panel">
          {documents.length ? (
            <div className="document-list">
              {documents.map((document) => {
                const trip = snapshot?.trips.find((entry) => entry.id === document.tripId);
                return (
                  <article className="document-row" key={document.id}>
                    <span className="document-file-icon"><Icon name="file" size={21} /></span>
                    <span className="document-info"><strong>{document.fileName}</strong><small>{trip?.name ?? household.name} Â· {(document.sizeBytes / 1024).toFixed(0)} KB Â· added {formatDate(document.uploadedAt)}</small></span>
                    {canPlan && <button className="document-action" onClick={() => void download(document.id)} type="button"><Icon name="download" size={17} /><span>Download</span></button>}
                    {canPlan && <button aria-label={`Delete ${document.fileName}`} className="icon-button danger-icon" onClick={() => void remove(document.id)} type="button"><Icon name="close" size={17} /></button>}
                  </article>
                );
              })}
            </div>
          ) : (
            <EmptyState title="Nothing to file away yet" description="Add your booking confirmations when you have them." icon="file" />
          )}
        </Panel>
        {canPlan ? (
          <Panel title="Add a booking detail" className="side-form-panel">
            <form className="form-stack" onSubmit={(event) => void upload(event)}>
              <div className="field">
                <label htmlFor="booking-document">Choose a file</label>
                <input
                  id="booking-document"
                  accept=".pdf,.jpg,.jpeg,.png,.docx,application/pdf,image/jpeg,image/png,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                  onChange={(event) => setFile(event.target.files?.[0] ?? null)}
                  required
                  type="file"
                />
              </div>
              <SelectField label="Attach to" name="documentTrip" onChange={(event) => setSelectedTrip(event.target.value)} value={selectedTrip}>
                <option value="">This household</option>
                {snapshot?.trips.map((trip) => <option key={trip.id} value={trip.id}>{trip.name}</option>)}
              </SelectField>
              <Button disabled={saving || !file} icon="plus" type="submit">{saving ? "Addingâ€¦" : "Add document details"}</Button>
            </form>
            <p className="mock-explainer">PDF, JPEG, PNG or DOCX up to 10 MiB. Do not select passports or identity documents. This prototype saves only file details; contents never leave this browser.</p>
          </Panel>
        ) : (
          <Panel title="View-only access"><p className="panel-copy">You can view document details, but only an Owner or Member can access files or add and remove documents.</p></Panel>
        )}
      </div>
    </div>
  );
}

export function SettingsPage() {
  const { snapshot, user, refresh, signOut, notify } = useApp();
  const [error, setError] = useState("");
  const [leaving, setLeaving] = useState(false);
  const household = snapshot?.activeHousehold;

  async function leaveHousehold() {
    if (!user || !household) {
      return;
    }
    setLeaving(true);
    setError("");
    try {
      await householdApi.leaveHousehold(household.id);
      await refresh();
      notify(`You left ${household.name}.`);
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "You could not leave this household.");
    } finally {
      setLeaving(false);
    }
  }

  return (
    <div className="page-stack">
      <PageHeading eyebrow="YOUR ACCOUNT" title="A few things about you" description="Manage your profile and the households youâ€™re part of." />
      {error && <Notice tone="error">{error}</Notice>}
      <div className="settings-layout">
        <Panel title="Your profile" className="settings-profile">
          <div className="settings-user">
            <Avatar name={user?.name ?? "You"} />
            <div><strong>{user?.name}</strong><small>{user?.email}</small></div>
          </div>
          <p className="panel-copy">Sign-in is handled by Cognito. Household permissions are loaded from the protected API.</p>
        </Panel>
        <Panel title="Current household">
          {household ? (
            <>
              <div className="settings-household">
                <span className="household-emblem"><Icon name="home" size={20} /></span>
                <div><strong>{household.name}</strong><small>Your role applies only to this household</small></div>
                <RoleBadge role={household.role} />
              </div>
              <p className="panel-copy">Your role applies only to this household. It may be different in another household.</p>
              <Button disabled={leaving} onClick={() => void leaveHousehold()} variant="secondary">{leaving ? "Leavingâ€¦" : "Leave this household"}</Button>
            </>
          ) : (
            <p className="panel-copy">Youâ€™re not currently a member of a household.</p>
          )}
        </Panel>
        <Panel title="Your data">
          <div className="settings-data-row">
            <span className="settings-data-icon"><Icon name="download" size={20} /></span>
            <div><strong>Personal data export</strong><small>Profile and your own membership list. Shared plans stay with the household.</small></div>
            <Button disabled variant="secondary">Not connected</Button>
          </div>
          <div className="settings-data-row">
            <span className="settings-data-icon settings-data-icon-muted"><Icon name="logout" size={20} /></span>
            <div><strong>Sign out</strong><small>Revoke this session and return to the public site.</small></div>
            <Button variant="ghost" onClick={signOut}>Sign out</Button>
          </div>
          <p className="mock-explainer">Account deletion and data export are not part of this implementation phase.</p>
        </Panel>
      </div>
    </div>
  );
}


