import type {
  BookingDocument,
  Expense,
  Household,
  HouseholdRole,
  Invitation,
  ItineraryActivity,
  Membership,
  MockSnapshot,
  NewActivityInput,
  NewExpenseInput,
  NewTripInput,
  PackingItem,
  Trip,
  User,
} from "../domain/types";

interface Account extends User {
  password: string;
  verified: boolean;
}

interface MembershipRecord {
  householdId: string;
  userId: string;
  role: HouseholdRole;
  status: "ACTIVE" | "REMOVED";
}

interface Database {
  accounts: Account[];
  households: Array<{ id: string; name: string }>;
  memberships: MembershipRecord[];
  invitations: Array<Invitation & { householdId: string }>;
  trips: Trip[];
  activities: ItineraryActivity[];
  expenses: Expense[];
  packingItems: PackingItem[];
  documents: BookingDocument[];
}

export class MockServiceError extends Error {
  readonly code: string;

  constructor(
    message: string,
    code: string,
  ) {
    super(message);
    this.name = "MockServiceError";
    this.code = code;
  }
}

const demoPassword = "familytrip-demo";
let idSequence = 0;

function nextId(prefix: string): string {
  idSequence += 1;
  return `${prefix}-${idSequence}`;
}

function createSeed(): Database {
  const accounts: Account[] = [
    {
      id: "user-maya",
      name: "Maya Patel",
      email: "maya@familytrip.demo",
      password: demoPassword,
      verified: true,
    },
    {
      id: "user-leo",
      name: "Leo Morgan",
      email: "leo@familytrip.demo",
      password: demoPassword,
      verified: true,
    },
    {
      id: "user-grace",
      name: "Grace Chen",
      email: "grace@familytrip.demo",
      password: demoPassword,
      verified: true,
    },
  ];

  const households = [
    { id: "household-patel", name: "Patel Family" },
    { id: "household-lake", name: "Lake Weekend Crew" },
  ];

  const memberships: MembershipRecord[] = [
    { householdId: "household-patel", userId: "user-maya", role: "OWNER", status: "ACTIVE" },
    { householdId: "household-patel", userId: "user-leo", role: "MEMBER", status: "ACTIVE" },
    { householdId: "household-patel", userId: "user-grace", role: "VIEWER", status: "ACTIVE" },
    { householdId: "household-lake", userId: "user-leo", role: "OWNER", status: "ACTIVE" },
    { householdId: "household-lake", userId: "user-maya", role: "MEMBER", status: "ACTIVE" },
  ];

  const trips: Trip[] = [
    {
      id: "trip-cornwall",
      householdId: "household-patel",
      name: "Coast & countryside in Cornwall",
      destination: "St Ives, Cornwall",
      startDate: "2027-07-14",
      endDate: "2027-07-21",
      timeZone: "Europe/London",
      currencyCode: "GBP",
      budgetMinor: 248000,
      status: "PLANNING",
    },
    {
      id: "trip-bath",
      householdId: "household-patel",
      name: "Birthday weekend in Bath",
      destination: "Bath, Somerset",
      startDate: "2027-08-20",
      endDate: "2027-08-23",
      timeZone: "Europe/London",
      currencyCode: "GBP",
      budgetMinor: 115000,
      status: "CONFIRMED",
    },
    {
      id: "trip-lakes",
      householdId: "household-lake",
      name: "A few days by the water",
      destination: "Keswick, Lake District",
      startDate: "2027-06-02",
      endDate: "2027-06-06",
      timeZone: "Europe/London",
      currencyCode: "GBP",
      budgetMinor: 176000,
      status: "PLANNING",
    },
  ];

  const activities: ItineraryActivity[] = [
    {
      id: "activity-1",
      tripId: "trip-cornwall",
      localDate: "2027-07-14",
      startsAt: "10:30",
      title: "Arrive and settle in",
      locationText: "Harbour Cottage",
      notes: "Key safe code is in the host message.",
    },
    {
      id: "activity-2",
      tripId: "trip-cornwall",
      localDate: "2027-07-15",
      startsAt: "09:00",
      title: "Breakfast at the harbour",
      locationText: "St Ives Harbour",
    },
    {
      id: "activity-3",
      tripId: "trip-cornwall",
      localDate: "2027-07-15",
      startsAt: "11:00",
      title: "Beach and rock pools",
      locationText: "Porthminster Beach",
    },
    {
      id: "activity-4",
      tripId: "trip-cornwall",
      localDate: "2027-07-16",
      title: "Choose an adventure together",
      locationText: "Ideas welcome",
    },
    {
      id: "activity-5",
      tripId: "trip-lakes",
      localDate: "2027-06-03",
      startsAt: "10:00",
      title: "Lakeside walk",
      locationText: "Derwentwater",
    },
  ];

  const expenses: Expense[] = [
    {
      id: "expense-1",
      tripId: "trip-cornwall",
      expenseDate: "2027-07-14",
      description: "Cottage deposit",
      category: "Accommodation",
      amountMinor: 62000,
      currencyCode: "GBP",
      paidBy: "Maya",
    },
    {
      id: "expense-2",
      tripId: "trip-cornwall",
      expenseDate: "2027-07-15",
      description: "Train tickets",
      category: "Travel",
      amountMinor: 18450,
      currencyCode: "GBP",
      paidBy: "Leo",
    },
    {
      id: "expense-3",
      tripId: "trip-cornwall",
      expenseDate: "2027-07-15",
      description: "Lunch by the harbour",
      category: "Food",
      amountMinor: 6850,
      currencyCode: "GBP",
      paidBy: "Maya",
    },
    {
      id: "expense-4",
      tripId: "trip-lakes",
      expenseDate: "2027-06-03",
      description: "Boat hire",
      category: "Activities",
      amountMinor: 4800,
      currencyCode: "GBP",
      paidBy: "Leo",
    },
  ];

  const packingItems: PackingItem[] = [
    { id: "packing-1", tripId: "trip-cornwall", label: "Beach towels", quantity: 4, isPacked: true },
    { id: "packing-2", tripId: "trip-cornwall", label: "Sun cream", quantity: 2, isPacked: false },
    { id: "packing-3", tripId: "trip-cornwall", label: "Reusable water bottles", quantity: 4, isPacked: false },
    { id: "packing-4", tripId: "trip-cornwall", label: "Card games", quantity: 1, isPacked: true },
    { id: "packing-5", tripId: "trip-lakes", label: "Walking boots", quantity: 3, isPacked: false },
  ];

  const documents: BookingDocument[] = [
    {
      id: "document-1",
      householdId: "household-patel",
      tripId: "trip-cornwall",
      fileName: "Harbour Cottage confirmation.pdf",
      contentType: "application/pdf",
      sizeBytes: 348000,
      uploadedAt: "2026-11-18T10:00:00.000Z",
    },
    {
      id: "document-2",
      householdId: "household-patel",
      tripId: "trip-cornwall",
      fileName: "Rail tickets.pdf",
      contentType: "application/pdf",
      sizeBytes: 196000,
      uploadedAt: "2026-11-20T15:25:00.000Z",
    },
    {
      id: "document-3",
      householdId: "household-lake",
      tripId: "trip-lakes",
      fileName: "Keswick boat hire.pdf",
      contentType: "application/pdf",
      sizeBytes: 157000,
      uploadedAt: "2026-11-22T09:10:00.000Z",
    },
  ];

  return {
    accounts,
    households,
    memberships,
    invitations: [
      {
        id: "invite-1",
        householdId: "household-patel",
        email: "alex@example.com",
        role: "MEMBER",
        status: "PENDING",
        expiresAt: "2027-01-10T00:00:00.000Z",
      },
    ],
    trips,
    activities,
    expenses,
    packingItems,
    documents,
  };
}

let database = createSeed();

function pause(): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, 55));
}

function accountById(userId: string): Account {
  const account = database.accounts.find((entry) => entry.id === userId && entry.verified);
  if (!account) {
    throw new MockServiceError("Please sign in again to continue.", "SESSION_EXPIRED");
  }
  return account;
}

function activeMembership(userId: string, householdId: string): MembershipRecord {
  const membership = database.memberships.find(
    (entry) =>
      entry.userId === userId &&
      entry.householdId === householdId &&
      entry.status === "ACTIVE",
  );
  if (!membership) {
    throw new MockServiceError("This household is no longer available to you.", "ACCESS_DENIED");
  }
  return membership;
}

function requireRole(
  userId: string,
  householdId: string,
  allowedRoles: HouseholdRole[],
): MembershipRecord {
  const membership = activeMembership(userId, householdId);
  if (!allowedRoles.includes(membership.role)) {
    throw new MockServiceError("Your household role does not allow this action.", "FORBIDDEN");
  }
  return membership;
}

function householdTrip(userId: string, householdId: string, tripId: string): Trip {
  activeMembership(userId, householdId);
  const trip = database.trips.find(
    (entry) => entry.id === tripId && entry.householdId === householdId,
  );
  if (!trip) {
    throw new MockServiceError("That trip could not be found in this household.", "NOT_FOUND");
  }
  return trip;
}

function membershipView(record: MembershipRecord): Membership {
  const account = database.accounts.find((entry) => entry.id === record.userId);
  if (!account) {
    throw new MockServiceError("A household member could not be loaded.", "DATA_UNAVAILABLE");
  }
  return {
    userId: account.id,
    name: account.name,
    email: account.email,
    role: record.role,
    status: record.status,
  };
}

function householdView(record: { id: string; name: string }, userId: string): Household {
  const membership = activeMembership(userId, record.id);
  return {
    ...record,
    role: membership.role,
    memberCount: database.memberships.filter(
      (entry) => entry.householdId === record.id && entry.status === "ACTIVE",
    ).length,
    tripCount: database.trips.filter((trip) => trip.householdId === record.id).length,
  };
}

export const mockService = {
  async signIn(email: string, password: string): Promise<User> {
    await pause();
    const account = database.accounts.find(
      (entry) => entry.email.toLowerCase() === email.trim().toLowerCase(),
    );
    if (!account || !account.verified || account.password !== password) {
      throw new MockServiceError("Those sign-in details did not match.", "INVALID_CREDENTIALS");
    }
    return { id: account.id, name: account.name, email: account.email };
  },

  async signInAsDemo(role: "OWNER" | "MEMBER" | "VIEWER"): Promise<User> {
    await pause();
    const demoUserId = {
      OWNER: "user-maya",
      MEMBER: "user-leo",
      VIEWER: "user-grace",
    }[role];
    const account = accountById(demoUserId);
    return { id: account.id, name: account.name, email: account.email };
  },

  async signUp(name: string, email: string, password: string): Promise<void> {
    await pause();
    const cleanName = name.trim();
    const cleanEmail = email.trim().toLowerCase();
    if (cleanName.length < 2 || cleanName.length > 80) {
      throw new MockServiceError("Enter a name between 2 and 80 characters.", "INVALID_NAME");
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw new MockServiceError("Enter a valid email address.", "INVALID_EMAIL");
    }
    if (password.length < 8) {
      throw new MockServiceError("Use at least 8 characters for your password.", "WEAK_PASSWORD");
    }
    if (database.accounts.some((entry) => entry.email.toLowerCase() === cleanEmail)) {
      throw new MockServiceError("An account with that email already exists.", "EMAIL_IN_USE");
    }
    database.accounts.push({
      id: nextId("user"),
      name: cleanName,
      email: cleanEmail,
      password,
      verified: false,
    });
  },

  async verifyEmail(email: string, code: string): Promise<User> {
    await pause();
    if (code !== "123456") {
      throw new MockServiceError("That verification code is not correct.", "INVALID_CODE");
    }
    const account = database.accounts.find(
      (entry) => entry.email.toLowerCase() === email.trim().toLowerCase(),
    );
    if (!account) {
      throw new MockServiceError("The sign-up details could not be found.", "ACCOUNT_NOT_FOUND");
    }
    account.verified = true;
    return { id: account.id, name: account.name, email: account.email };
  },

  async getSnapshot(userId: string, requestedHouseholdId?: string): Promise<MockSnapshot> {
    await pause();
    const currentUser = accountById(userId);
    const households = database.households
      .filter((household) =>
        database.memberships.some(
          (membership) =>
            membership.householdId === household.id &&
            membership.userId === userId &&
            membership.status === "ACTIVE",
        ),
      )
      .map((household) => householdView(household, userId));

    const activeHousehold =
      households.find((household) => household.id === requestedHouseholdId) ??
      households[0] ??
      null;
    const householdId = activeHousehold?.id;
    const trips = householdId
      ? database.trips
          .filter((trip) => trip.householdId === householdId)
          .sort((a, b) => a.startDate.localeCompare(b.startDate))
          .map((trip) => ({ ...trip }))
      : [];
    const tripIds = new Set(trips.map((trip) => trip.id));

    return {
      currentUser: { id: currentUser.id, name: currentUser.name, email: currentUser.email },
      activeHousehold,
      households,
      members: householdId
        ? database.memberships
            .filter(
              (membership) =>
                membership.householdId === householdId && membership.status === "ACTIVE",
            )
            .map(membershipView)
        : [],
      invitations: householdId
        ? database.invitations
            .filter((invitation) => invitation.householdId === householdId)
            .map((invitation) => ({
              id: invitation.id,
              email: invitation.email,
              role: invitation.role,
              status: invitation.status,
              expiresAt: invitation.expiresAt,
            }))
        : [],
      trips,
      activities: database.activities
        .filter((activity) => tripIds.has(activity.tripId))
        .map((activity) => ({ ...activity })),
      expenses: database.expenses
        .filter((expense) => tripIds.has(expense.tripId))
        .map((expense) => ({ ...expense })),
      packingItems: database.packingItems
        .filter((item) => tripIds.has(item.tripId))
        .map((item) => ({ ...item })),
      documents: householdId
        ? database.documents
            .filter((document) => document.householdId === householdId)
            .map((document) => ({ ...document }))
        : [],
    };
  },

  async createHousehold(userId: string, name: string): Promise<string> {
    await pause();
    accountById(userId);
    const cleanName = name.trim();
    if (cleanName.length < 2 || cleanName.length > 80) {
      throw new MockServiceError("Enter a household name between 2 and 80 characters.", "INVALID_NAME");
    }
    const id = nextId("household");
    database.households.push({ id, name: cleanName });
    database.memberships.push({
      householdId: id,
      userId,
      role: "OWNER",
      status: "ACTIVE",
    });
    return id;
  },

  async createTrip(
    userId: string,
    householdId: string,
    input: NewTripInput,
  ): Promise<string> {
    await pause();
    requireRole(userId, householdId, ["OWNER", "MEMBER"]);
    const name = input.name.trim();
    if (name.length < 2 || name.length > 120) {
      throw new MockServiceError("Enter a trip name between 2 and 120 characters.", "INVALID_NAME");
    }
    if (!input.startDate || !input.endDate || input.startDate > input.endDate) {
      throw new MockServiceError("The end date must be on or after the start date.", "INVALID_DATES");
    }
    if (!/^[A-Z]{3}$/.test(input.currencyCode)) {
      throw new MockServiceError("Choose a three-letter currency code.", "INVALID_CURRENCY");
    }
    if (!Number.isSafeInteger(input.budgetMinor) || input.budgetMinor < 0) {
      throw new MockServiceError("Enter a whole-number budget of zero or more.", "INVALID_BUDGET");
    }
    try {
      new Intl.DateTimeFormat("en-GB", { timeZone: input.timeZone }).format(new Date());
    } catch {
      throw new MockServiceError("Choose a valid time zone.", "INVALID_TIME_ZONE");
    }
    const trip: Trip = {
      id: nextId("trip"),
      householdId,
      name,
      destination: input.destination.trim(),
      startDate: input.startDate,
      endDate: input.endDate,
      timeZone: input.timeZone,
      currencyCode: input.currencyCode,
      budgetMinor: input.budgetMinor,
      status: "PLANNING",
    };
    database.trips.push(trip);
    return trip.id;
  },

  async addActivity(
    userId: string,
    householdId: string,
    tripId: string,
    input: NewActivityInput,
  ): Promise<void> {
    await pause();
    requireRole(userId, householdId, ["OWNER", "MEMBER"]);
    householdTrip(userId, householdId, tripId);
    const title = input.title.trim();
    if (!title || !input.localDate) {
      throw new MockServiceError("Add a title and date for this plan.", "INVALID_ACTIVITY");
    }
    database.activities.push({
      id: nextId("activity"),
      tripId,
      localDate: input.localDate,
      startsAt: input.startsAt || undefined,
      title,
      locationText: input.locationText?.trim() || undefined,
    });
  },

  async addExpense(
    userId: string,
    householdId: string,
    tripId: string,
    input: NewExpenseInput,
  ): Promise<void> {
    await pause();
    requireRole(userId, householdId, ["OWNER", "MEMBER"]);
    const trip = householdTrip(userId, householdId, tripId);
    if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) {
      throw new MockServiceError("Enter an amount greater than zero.", "INVALID_AMOUNT");
    }
    if (input.currencyCode !== trip.currencyCode) {
      throw new MockServiceError("Use the currency selected for this trip.", "CURRENCY_MISMATCH");
    }
    if (!input.expenseDate || !input.description.trim()) {
      throw new MockServiceError("Add a description and date for this expense.", "INVALID_EXPENSE");
    }
    database.expenses.push({
      id: nextId("expense"),
      tripId,
      expenseDate: input.expenseDate,
      description: input.description.trim(),
      category: input.category,
      amountMinor: input.amountMinor,
      currencyCode: trip.currencyCode,
      paidBy: accountById(userId).name.split(" ")[0] ?? "Member",
    });
  },

  async addPackingItem(
    userId: string,
    householdId: string,
    tripId: string,
    label: string,
    quantity: number,
  ): Promise<void> {
    await pause();
    requireRole(userId, householdId, ["OWNER", "MEMBER"]);
    householdTrip(userId, householdId, tripId);
    const cleanLabel = label.trim();
    if (!cleanLabel || !Number.isSafeInteger(quantity) || quantity < 1) {
      throw new MockServiceError("Enter an item and a quantity of at least one.", "INVALID_PACKING_ITEM");
    }
    database.packingItems.push({
      id: nextId("packing"),
      tripId,
      label: cleanLabel,
      quantity,
      isPacked: false,
    });
  },

  async setPacked(
    userId: string,
    householdId: string,
    itemId: string,
    isPacked: boolean,
  ): Promise<void> {
    await pause();
    requireRole(userId, householdId, ["OWNER", "MEMBER"]);
    const item = database.packingItems.find((entry) => entry.id === itemId);
    if (!item) {
      throw new MockServiceError("That packing item could not be found.", "NOT_FOUND");
    }
    householdTrip(userId, householdId, item.tripId);
    item.isPacked = isPacked;
  },

  async inviteMember(
    userId: string,
    householdId: string,
    email: string,
    role: Exclude<HouseholdRole, "OWNER">,
  ): Promise<void> {
    await pause();
    requireRole(userId, householdId, ["OWNER"]);
    const cleanEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw new MockServiceError("Enter a valid email address.", "INVALID_EMAIL");
    }
    const existing = database.invitations.find(
      (invitation) =>
        invitation.householdId === householdId &&
        invitation.email.toLowerCase() === cleanEmail,
    );
    if (existing) {
      throw new MockServiceError("There is already a pending invitation for that email.", "INVITE_EXISTS");
    }
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 7);
    database.invitations.push({
      id: nextId("invite"),
      householdId,
      email: cleanEmail,
      role,
      status: "PENDING",
      expiresAt: expiresAt.toISOString(),
    });
  },

  async revokeInvitation(userId: string, householdId: string, invitationId: string): Promise<void> {
    await pause();
    requireRole(userId, householdId, ["OWNER"]);
    const index = database.invitations.findIndex(
      (invitation) =>
        invitation.id === invitationId && invitation.householdId === householdId,
    );
    if (index < 0) {
      throw new MockServiceError("That invitation is no longer available.", "NOT_FOUND");
    }
    database.invitations.splice(index, 1);
  },

  async changeMemberRole(
    userId: string,
    householdId: string,
    targetUserId: string,
    nextRole: HouseholdRole,
  ): Promise<void> {
    await pause();
    requireRole(userId, householdId, ["OWNER"]);
    if (targetUserId === userId) {
      throw new MockServiceError("Use ownership transfer to change your own role.", "SELF_ROLE_CHANGE");
    }
    const membership = activeMembership(targetUserId, householdId);
    if (membership.role === "OWNER" && nextRole !== "OWNER") {
      const ownerCount = database.memberships.filter(
        (entry) =>
          entry.householdId === householdId &&
          entry.status === "ACTIVE" &&
          entry.role === "OWNER",
      ).length;
      if (ownerCount < 2) {
        throw new MockServiceError("A household must always have at least one Owner.", "LAST_OWNER");
      }
    }
    membership.role = nextRole;
  },

  async removeMember(userId: string, householdId: string, targetUserId: string): Promise<void> {
    await pause();
    requireRole(userId, householdId, ["OWNER"]);
    if (targetUserId === userId) {
      throw new MockServiceError("Use Leave household to remove yourself.", "SELF_REMOVAL");
    }
    const membership = activeMembership(targetUserId, householdId);
    if (membership.role === "OWNER") {
      const ownerCount = database.memberships.filter(
        (entry) =>
          entry.householdId === householdId &&
          entry.status === "ACTIVE" &&
          entry.role === "OWNER",
      ).length;
      if (ownerCount < 2) {
        throw new MockServiceError("A household must always have at least one Owner.", "LAST_OWNER");
      }
    }
    membership.status = "REMOVED";
  },

  async transferOwnership(
    userId: string,
    householdId: string,
    targetUserId: string,
    actorNextRole: "OWNER" | "MEMBER",
  ): Promise<void> {
    await pause();
    requireRole(userId, householdId, ["OWNER"]);
    if (targetUserId === userId) {
      throw new MockServiceError("Choose another active member as the new Owner.", "INVALID_TARGET");
    }
    const target = activeMembership(targetUserId, householdId);
    if (target.role === "OWNER") {
      throw new MockServiceError("That member is already an Owner.", "ALREADY_OWNER");
    }
    target.role = "OWNER";
    activeMembership(userId, householdId).role = actorNextRole;
  },

  async leaveHousehold(userId: string, householdId: string): Promise<void> {
    await pause();
    const membership = activeMembership(userId, householdId);
    if (membership.role === "OWNER") {
      const ownerCount = database.memberships.filter(
        (entry) =>
          entry.householdId === householdId &&
          entry.status === "ACTIVE" &&
          entry.role === "OWNER",
      ).length;
      if (ownerCount < 2) {
        throw new MockServiceError(
          "Transfer ownership or delete the household before leaving as its only Owner.",
          "LAST_OWNER",
        );
      }
    }
    membership.status = "REMOVED";
  },

  async deleteHousehold(userId: string, householdId: string): Promise<{ householdId: string; message: string }> {
    await pause();
    requireRole(userId, householdId, ["OWNER"]);
    const householdIndex = database.households.findIndex((entry) => entry.id === householdId);
    if (householdIndex < 0) {
      throw new MockServiceError("That household could not be found.", "NOT_FOUND");
    }
    database.households.splice(householdIndex, 1);
    database.memberships = database.memberships.filter((entry) => entry.householdId !== householdId);
    return { householdId, message: "Household deleted successfully." };
  },

  async addDocument(
    userId: string,
    householdId: string,
    tripId: string | undefined,
    file: Pick<File, "name" | "type" | "size">,
  ): Promise<void> {
    await pause();
    requireRole(userId, householdId, ["OWNER", "MEMBER"]);
    if (tripId) {
      householdTrip(userId, householdId, tripId);
    }
    if (!file.name.trim() || file.size < 1) {
      throw new MockServiceError("Choose a file with a name and content.", "INVALID_FILE");
    }
    database.documents.push({
      id: nextId("document"),
      householdId,
      tripId,
      fileName: file.name,
      contentType: file.type || "application/octet-stream",
      sizeBytes: file.size,
      uploadedAt: new Date().toISOString(),
    });
  },

  async downloadDocument(
    userId: string,
    householdId: string,
    documentId: string,
  ): Promise<string> {
    await pause();
    requireRole(userId, householdId, ["OWNER", "MEMBER"]);
    const document = database.documents.find(
      (entry) => entry.id === documentId && entry.householdId === householdId,
    );
    if (!document) {
      throw new MockServiceError("That document could not be found.", "NOT_FOUND");
    }
    if (document.tripId) {
      householdTrip(userId, householdId, document.tripId);
    }
    return document.fileName;
  },

  async deleteDocument(userId: string, householdId: string, documentId: string): Promise<void> {
    await pause();
    requireRole(userId, householdId, ["OWNER", "MEMBER"]);
    const index = database.documents.findIndex(
      (entry) => entry.id === documentId && entry.householdId === householdId,
    );
    if (index < 0) {
      throw new MockServiceError("That document could not be found.", "NOT_FOUND");
    }
    database.documents.splice(index, 1);
  },
};

export function resetMockData(): void {
  database = createSeed();
  idSequence = 0;
}
