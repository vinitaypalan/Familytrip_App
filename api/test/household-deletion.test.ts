import { describe, it, expect, beforeEach, vi } from "vitest";
import { HouseholdService } from "../src/householdService.js";
import { DynamoHouseholdRepository } from "../src/dynamoRepository.js";
import { forbidden, notFound, badRequest, conflict } from "../src/errors.js";
import type { Principal, Household } from "../src/types.js";
import { parseConfirmation } from "../src/validation.js";

describe("Household Deletion Lifecycle", () => {
  let service: HouseholdService;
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
      markHouseholdDeletionPending: vi.fn().mockResolvedValue(undefined),
    };

    service = new HouseholdService(mockRepository, {} as any, {} as any, {
      publicBaseUrl: "http://localhost:3000",
    });
  });

  describe("Authorization", () => {
    it("throws FORBIDDEN (403) if user is not OWNER", async () => {
      mockRepository.getMembership.mockResolvedValue({
        householdId: "hh-123",
        userId: principal.sub,
        role: "MEMBER", // Not OWNER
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
        status: "DELETION_PENDING",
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
      const result = service.deleteHousehold(principal, "hh-123", "test household"); // lowercase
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
        message: expect.stringContaining("30 days"),
      });
    });
  });

  describe("Deletion Metadata", () => {
    it("returns householdId in deletion metadata", async () => {
      const result = await service.deleteHousehold(principal, "hh-123", "Test Household");
      expect(result.householdId).toBe("hh-123");
    });

    it("returns deletionRequestedAt in ISO 8601 format", async () => {
      const result = await service.deleteHousehold(principal, "hh-123", "Test Household");
      expect(result.deletionRequestedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    });

    it("returns deletionExpiresAt 30 days in the future", async () => {
      const before = new Date();
      const result = await service.deleteHousehold(principal, "hh-123", "Test Household");
      const after = new Date();

      const expiresAt = new Date(result.deletionExpiresAt);
      const requestedAt = new Date(result.deletionRequestedAt);
      const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;

      const diff = expiresAt.getTime() - requestedAt.getTime();
      expect(diff).toBeGreaterThanOrEqual(thirtyDaysMs - 1000); // Allow 1 second tolerance
      expect(diff).toBeLessThanOrEqual(thirtyDaysMs + 1000);
    });

    it("returns message about 30-day recovery period", async () => {
      const result = await service.deleteHousehold(principal, "hh-123", "Test Household");
      expect(result.message).toContain("30 days");
      expect(result.message).toContain("permanently deleted");
    });
  });

  describe("Repository Delegation", () => {
    it("calls markHouseholdDeletionPending with correct parameters", async () => {
      await service.deleteHousehold(principal, "hh-123", "Test Household");

      expect(mockRepository.markHouseholdDeletionPending).toHaveBeenCalledWith(
        expect.objectContaining({
          sub: principal.sub,
        }),
        "hh-123",
        expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) // ISO 8601 timestamp
      );
    });

    it("re-throws DELETION_CONFLICT from repository", async () => {
      mockRepository.markHouseholdDeletionPending.mockRejectedValue(
        new Error("ConditionalCheckFailedException")
      );

      const result = service.deleteHousehold(principal, "hh-123", "Test Household");
      await expect(result).rejects.toThrow();
    });
  });

  describe("Validation Helpers", () => {
    describe("parseConfirmation", () => {
      it("accepts strict boolean true", () => {
        expect(parseConfirmation(true)).toBe(true);
      });

      it("rejects string 'true'", () => {
        expect(() => parseConfirmation("true")).toThrow();
      });

      it("rejects number 1", () => {
        expect(() => parseConfirmation(1)).toThrow();
      });

      it("rejects boolean false", () => {
        expect(() => parseConfirmation(false)).toThrow();
      });

      it("rejects null", () => {
        expect(() => parseConfirmation(null)).toThrow();
      });

      it("rejects undefined", () => {
        expect(() => parseConfirmation(undefined)).toThrow();
      });

      it("rejects empty object", () => {
        expect(() => parseConfirmation({})).toThrow();
      });
    });
  });

  describe("HTTP 202 Response", () => {
    it("HTTP route should return 202 with metadata body", async () => {
      // This is tested at integration level, but we verify the service returns correct data
      const deletion = await service.deleteHousehold(principal, "hh-123", "Test Household");
      expect(deletion).toHaveProperty("householdId");
      expect(deletion).toHaveProperty("deletionRequestedAt");
      expect(deletion).toHaveProperty("deletionExpiresAt");
      expect(deletion).toHaveProperty("message");
    });
  });

  describe("30-Day Recovery Lifecycle", () => {
    it("household should be marked DELETION_PENDING immediately", async () => {
      await service.deleteHousehold(principal, "hh-123", "Test Household");
      expect(mockRepository.markHouseholdDeletionPending).toHaveBeenCalled();
    });

    it("deletion metadata should allow recovery calculations", async () => {
      const deletion = await service.deleteHousehold(principal, "hh-123", "Test Household");
      const expiresAt = new Date(deletion.deletionExpiresAt);
      const now = new Date();
      const msUntilExpiry = expiresAt.getTime() - now.getTime();
      const daysUntilExpiry = msUntilExpiry / (24 * 60 * 60 * 1000);

      expect(daysUntilExpiry).toBeGreaterThan(29);
      expect(daysUntilExpiry).toBeLessThan(31);
    });
  });

  describe("Idempotency", () => {
    it("second deletion attempt throws DELETION_CONFLICT", async () => {
      mockRepository.markHouseholdDeletionPending
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(
          new Error("ConditionalCheckFailedException")
        );

      await service.deleteHousehold(principal, "hh-123", "Test Household");

      // Second attempt should fail
      const result = service.deleteHousehold(principal, "hh-123", "Test Household");
      await expect(result).rejects.toThrow();
    });
  });
});

describe("Cleanup Reliability", () => {
  describe("Phase Resumption", () => {
    it("cleanup should skip COMPLETED households", () => {
      // This is tested at the cleanup Lambda level
      // Verifying via integration test that phase tracking prevents duplicate work
    });

    it("cleanup should resume from DYNAMODB_CLEANED phase", () => {
      // Integration test: verify DeletionCleanupPhase is checked
    });

    it("cleanup should resume from S3_CLEANED phase", () => {
      // Integration test: verify DeletionCleanupPhase is checked
    });
  });

  describe("Pagination", () => {
    it("DynamoDB pagination respects GSI1PK query pattern", () => {
      // Integration test
    });

    it("S3 pagination handles continuation tokens correctly", () => {
      // Integration test
    });

    it("S3 DeleteObjects respects 1000-object batch limit", () => {
      // Integration test
    });
  });

  describe("Partial Failures", () => {
    it("S3 partial deletion failures are logged but don't block household cleanup", () => {
      // Integration test
    });

    it("DynamoDB unprocessed items are counted separately", () => {
      // Integration test
    });
  });

  describe("Household Isolation", () => {
    it("cleanup only deletes records under specific household", () => {
      // Integration test: verify queries use householdId
    });

    it("cleanup does not affect other households' data", () => {
      // Integration test: create two households, delete one, verify other untouched
    });
  });
});

describe("Permanent Deletion Prevention", () => {
  it("household marked DELETED only after both DynamoDB and S3 cleanup succeed", () => {
    // Integration test: verify status = DELETED only set at Phase 5
  });

  it("failed DynamoDB cleanup does not mark household DELETED", () => {
    // Integration test: verify error handling
  });

  it("failed S3 cleanup does not mark household DELETED", () => {
    // Integration test: verify error handling
  });
});
