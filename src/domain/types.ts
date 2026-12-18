export type HouseholdRole = "OWNER" | "MEMBER" | "VIEWER";

export type TripStatus = "PLANNING" | "CONFIRMED" | "COMPLETED" | "ARCHIVED";

export interface User {
  id: string;
  name: string;
  email: string;
}

export interface Household {
  id: string;
  name: string;
  role: HouseholdRole;
  memberCount: number;
  tripCount: number;
}

export interface Membership {
  userId: string;
  name: string;
  email?: string;
  role: HouseholdRole;
  status: "ACTIVE" | "REMOVED";
}

export interface PendingMembership {
  email: string;
  role: Exclude<HouseholdRole, "OWNER">;
  status: "PENDING";
  createdAt: string;
}

export interface Invitation {
  id: string;
  email: string;
  role: Exclude<HouseholdRole, "OWNER">;
  status: "PENDING";
  expiresAt: string;
  token?: string;
  invitationUrl?: string;
}

export interface Trip {
  id: string;
  householdId: string;
  name: string;
  destination: string;
  startDate: string;
  endDate: string;
  timeZone: string;
  currencyCode: string;
  budgetMinor: number;
  status: TripStatus;
}

export interface ItineraryActivity {
  id: string;
  tripId: string;
  localDate: string;
  startsAt?: string;
  title: string;
  locationText?: string;
  notes?: string;
}

export interface Expense {
  id: string;
  tripId: string;
  expenseDate: string;
  description: string;
  category: string;
  amountMinor: number;
  currencyCode: string;
  paidBy: string;
}

export interface PackingItem {
  id: string;
  tripId: string;
  label: string;
  quantity: number;
  isPacked: boolean;
}

export interface BookingDocument {
  id: string;
  householdId: string;
  tripId?: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  uploadedAt: string;
}

export interface MockSnapshot {
  currentUser: User;
  activeHousehold: Household | null;
  households: Household[];
  members: Membership[];
  invitations: Invitation[];
  trips: Trip[];
  activities: ItineraryActivity[];
  expenses: Expense[];
  packingItems: PackingItem[];
  documents: BookingDocument[];
}

export interface NewTripInput {
  name: string;
  destination: string;
  startDate: string;
  endDate: string;
  timeZone: string;
  currencyCode: string;
  budgetMinor: number;
}

export interface NewActivityInput {
  localDate: string;
  startsAt?: string;
  title: string;
  locationText?: string;
}

export interface NewExpenseInput {
  expenseDate: string;
  description: string;
  category: string;
  amountMinor: number;
  currencyCode: string;
}
