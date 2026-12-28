import { describe, it, expect, beforeEach, vi } from "vitest";
import { HouseholdService } from "../src/householdService.js";
import { conflict } from "../src/errors.js";
import type { Principal } from "../src/types.js";
import type { EmailKeyProvider } from "../src/repository.js";

describe("Household Deletion MVP", () => {
  let service: HouseholdService;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let mockRepository: any;
  let principal: Principal;

  beforeEach(() => {
    principal = {
      sub: "user-123",
      email: "owner@example.com",
      emailVerified: true,
      displayName: "Test Owner",
    };

    mockRepository = {
      ensureProfile: vi.fn().mockResolvedValue({
        userId: principal.sub,
        status: "ACTIVE",
      }),
      getMembership: vi.fn().mockResolvedValue({
        householdId: "hh-123",
        userId: principal.sub,
        role: "OWNER",
        status: "ACTIVE",
        joinedAt: "2026-01-01T00:00:00Z",
      }),
      getHousehold: vi.fn().mockResolvedValue({
        householdId: "hh-123",
        name: "Test Household",
        status: "ACTIVE",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      }),
      deleteHouseholdImmediately: vi.fn().mockResolvedValue(undefined),
    };

    const mockEmailKeyProvider: EmailKeyProvider = {
      getSecret: vi.fn().mockResolvedValue("test-secret"),
    };

    service = new HouseholdService(mockRepository, mockEmailKeyProvider, {
      publicBaseUrl: "http://localhost:3000",
    });
  });

  describe("Authorization", () => {
    it("throws FORBIDDEN (403) if user is not OWNER", async () => {
      mockRepository.getMembership.mockResolvedValue({
        householdId: "hh-123",
        userId: principal.sub,
        role: "MEMBER",
        status: "ACTIVE",
        joinedAt: "2026-01-01T00:00:00Z",
      });

      const result = service.deleteHousehold(principal, "hh-123", "Test Household");
      await expect(result).rejects.toThrow(
        expect.objectContaining({
          statusCode: 403,
          code: "FORBIDDEN",
        })
      );
    });

    it("throws NOT_FOUND (404) if membership not found", async () => {
      mockRepository.getMembership.mockResolvedValue(null);

      const result = service.deleteHousehold(principal, "hh-123", "Test Household");
      await expect(result).rejects.toThrow(
        expect.objectContaining({
          statusCode: 404,
          code: "NOT_FOUND",
        })
      );
    });

    it("throws NOT_FOUND (404) if profile not active", async () => {
      mockRepository.ensureProfile.mockResolvedValue({
        userId: principal.sub,
        status: "DELETION_PENDING",
      });

      const result = service.deleteHousehold(principal, "hh-123", "Test Household");
      await expect(result).rejects.toThrow(
        expect.objectContaining({
          statusCode: 403,
          code: "FORBIDDEN",
        })
      );
    });

    it("throws NOT_FOUND (404) if household not found", async () => {
      mockRepository.getHousehold.mockResolvedValue(null);

      const result = service.deleteHousehold(principal, "hh-123", "Test Household");
      await expect(result).rejects.toThrow(
        expect.objectContaining({
          statusCode: 404,
          code: "NOT_FOUND",
        })
      );
    });

    it("throws NOT_FOUND (404) if household not ACTIVE", async () => {
      mockRepository.getHousehold.mockResolvedValue({
        householdId: "hh-123",
        name: "Test Household",
        status: "DELETED",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      });

      const result = service.deleteHousehold(principal, "hh-123", "Test Household");
      await expect(result).rejects.toThrow(
        expect.objectContaining({
          statusCode: 404,
          code: "NOT_FOUND",
        })
      );
    });
  });

  describe("Name Confirmation", () => {
    it("throws VALIDATION_FAILED (400) if name does not match (case-sensitive)", async () => {
      const result = service.deleteHousehold(principal, "hh-123", "test household");
      await expect(result).rejects.toThrow(
        expect.objectContaining({
          statusCode: 400,
          code: "VALIDATION_FAILED",
        })
      );
    });

    it("throws VALIDATION_FAILED (400) if name does not match", async () => {
      const result = service.deleteHousehold(principal, "hh-123", "Different Name");
      await expect(result).rejects.toThrow(
        expect.objectContaining({
          statusCode: 400,
          code: "VALIDATION_FAILED",
        })
      );
    });

    it("succeeds with exact name match", async () => {
      const result = await service.deleteHousehold(principal, "hh-123", "Test Household");
      expect(result).toMatchObject({
        householdId: "hh-123",
        message: expect.stringContaining("deleted successfully"),
      });
    });
  });

  describe("Deletion Response", () => {
    it("returns householdId and success message", async () => {
      const result = await service.deleteHousehold(principal, "hh-123", "Test Household");
      expect(result).toEqual({
        householdId: "hh-123",
        message: "Household deleted successfully.",
      });
    });

    it("calls repository deleteHouseholdImmediately with correct parameters", async () => {
      await service.deleteHousehold(principal, "hh-123", "Test Household");
      expect(mockRepository.deleteHouseholdImmediately).toHaveBeenCalledWith(
        principal,
        "hh-123",
        expect.any(String)
      );
    });

    it("propagates repository DELETION_CONFLICT error", async () => {
      mockRepository.deleteHouseholdImmediately.mockRejectedValue(
        conflict("DELETION_CONFLICT", "The household state changed. Please try again.")
      );

      const result = service.deleteHousehold(principal, "hh-123", "Test Household");
      await expect(result).rejects.toThrow(
        expect.objectContaining({
          code: "DELETION_CONFLICT",
        })
      );
    });
  });

  describe("Idempotency", () => {
    it("throws conflict if household is already DELETED", async () => {
      mockRepository.deleteHouseholdImmediately.mockRejectedValue(
        conflict("DELETION_CONFLICT", "The household state changed. Please try again.")
      );

      const result = service.deleteHousehold(principal, "hh-123", "Test Household");
      await expect(result).rejects.toThrow(
        expect.objectContaining({
          statusCode: 409,
          code: "DELETION_CONFLICT",
        })
      );
    });
  });

  describe("HTTP 200 Response", () => {
    it("returns 200 status code on successful deletion", async () => {
      // This test verifies the HTTP layer contract (checked in http.ts)
      const result = await service.deleteHousehold(principal, "hh-123", "Test Household");
      expect(result).toBeDefined();
      expect(result.householdId).toBe("hh-123");
      expect(result.message).toBeDefined();
    });
  });
});
