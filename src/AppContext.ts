import { createContext, useContext } from "react";
import type { HouseholdRole, MockSnapshot, User } from "./domain/types";

export interface AppContextValue {
  pathname: string;
  user: User | null;
  snapshot: MockSnapshot | null;
  loading: boolean;
  loadError: string | null;
  navigate: (path: string) => void;
  signIn: (returnTo?: string) => Promise<void>;
  signUp: (name: string, email: string, password: string) => Promise<void>;
  verifyEmail: (email: string, code: string) => Promise<void>;
  requestPasswordReset: (email: string) => Promise<void>;
  confirmPasswordReset: (email: string, code: string, password: string) => Promise<void>;
  refresh: (householdId?: string) => Promise<void>;
  setActiveHousehold: (householdId: string) => Promise<void>;
  signOut: () => Promise<void>;
  notify: (message: string, tone?: "success" | "error" | "info") => void;
}

export interface AppContextState extends AppContextValue {
  toast: { message: string; tone: "success" | "error" | "info" } | null;
}

export const AppContext = createContext<AppContextState | null>(null);

export function useApp(): AppContextState {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error("App context is only available inside the application.");
  }
  return context;
}

export function canEdit(role: HouseholdRole | undefined): boolean {
  return role === "OWNER" || role === "MEMBER";
}
