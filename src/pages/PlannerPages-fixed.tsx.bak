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

// Simple copyable invitation notification component
function InvitationCreatedNotification({ inviteLink }: { inviteLink: string }) {
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div><strong>Invitation created!</strong></div>
        <button 
          className="text-button" 
          onClick={() => {
            navigator.clipboard.writeText(inviteLink);
            // You might want to show a "Copied!" toast here
          }}
          style={{ fontSize: '12px', padding: '4px 8px' }}
        >
          Copy link
        </button>
      </div>
      <div style={{ marginTop: '8px', fontSize: '12px' }}>
        <div style={{ 
          background: '#f5f5f5', 
          padding: '8px', 
          borderRadius: '4px', 
          marginTop: '4px',
          wordBreak: 'break-all',
          fontSize: '11px',
          fontFamily: 'monospace'
        }}>
          {inviteLink}
        </div>
        <div style={{ marginTop: '8px', fontSize: '11px', color: '#666' }}>
          Share this link manually (email not sent due to AWS SES sandbox)
        </div>
      </div>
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
      const invitation = await householdApi.invite(household.id, email, inviteRole);
      await refresh();
      setEmail("");
      
      // Check if invitation has token (email may not have been sent due to SES sandbox)
      if (invitation.token || invitation.invitationUrl) {
        const inviteLink = invitation.invitationUrl || `${window.location.origin}/invitations/accept#token=${invitation.token}`;
        notify(<InvitationCreatedNotification inviteLink={inviteLink} />);
      } else {
        notify("Invitation created (check email).");
      }
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "The invitation could not be created.");
    } finally {
      setSaving(false);
    }
  }

  // ... rest of the MembersPage component remains the same
  return (
    <div className="page-stack">
      <PageHeading
        eyebrow={household?.name.toUpperCase() ?? "YOUR TRAVEL CIRCLE"}
        title="The people in your plans"
        description="A good trip is even better when everyone knows what's happening."
        action={isOwner ? <span className="owner-caption">Owner tools</span> : undefined}
      />
      {/* ... rest of the component ... */}
    </div>
  );
}