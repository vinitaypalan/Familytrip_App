import { beforeEach, describe, expect, it } from "vitest";
import { mockService, resetMockData } from "./mockService";

describe("mock household permissions", () => {
  beforeEach(() => {
    resetMockData();
  });

  it("prevents a Viewer from creating a trip", async () => {
    const viewer = await mockService.signInAsDemo("VIEWER");
    const snapshot = await mockService.getSnapshot(viewer.id);
    const householdId = snapshot.activeHousehold?.id;

    expect(householdId).toBeDefined();
    await expect(
      mockService.createTrip(viewer.id, householdId ?? "", {
        name: "A private weekend",
        destination: "Bath",
        startDate: "2027-08-20",
        endDate: "2027-08-22",
        timeZone: "Europe/London",
        currencyCode: "GBP",
        budgetMinor: 10000,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("prevents a Viewer from downloading booking documents", async () => {
    const viewer = await mockService.signInAsDemo("VIEWER");
    const snapshot = await mockService.getSnapshot(viewer.id);
    const householdId = snapshot.activeHousehold?.id;
    const document = snapshot.documents[0];

    if (!householdId || !document) {
      throw new Error("The Viewer fixture is missing its household document.");
    }
    await expect(mockService.downloadDocument(viewer.id, householdId, document.id))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("keeps a sole Owner from leaving their household", async () => {
    const owner = await mockService.signInAsDemo("VIEWER");
    const householdId = await mockService.createHousehold(owner.id, "Weekend group");

    await expect(
      mockService.leaveHousehold(owner.id, householdId),
    ).rejects.toMatchObject({ code: "LAST_OWNER" });

    const snapshot = await mockService.getSnapshot(owner.id, householdId);
    expect(snapshot.activeHousehold?.role).toBe("OWNER");
  });
});
