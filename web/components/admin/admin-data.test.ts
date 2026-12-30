import { describe, expect, it } from "vitest";
import { backupCopies, backupProblem, describeInvitation, formatDay, type Invitation } from "./admin-data";

const base: Invitation = {
  id: "inv-1",
  email: "someone@example.com",
  premiumMonths: 12,
  expiresAt: "2026-09-26T00:00:00Z",
  createdAt: "2026-09-12T00:00:00Z",
};

const now = new Date("2026-09-12T12:00:00Z");

describe("describeInvitation", () => {
  it("keeps the link expiry out of the premium column, where it read as the premium running out", () => {
    const { status, timing, premium } = describeInvitation(base, now);

    // The old copy was one phrase — "12 months premium · expires 26 Sep 2026" —
    // which put the 14-day link expiry directly after a twelve-month figure.
    expect(status).toBe("Open");
    expect(timing).toBe(`Link expires ${formatDay("2026-09-26T00:00:00Z")}`);
    expect(premium).toBe("12 months once accepted");
    expect(premium).not.toContain("2026");
  });

  it("shows when the premium actually ends once the invitation is accepted", () => {
    const { status, timing, premium } = describeInvitation({ ...base, acceptedAt: "2026-09-14T09:00:00Z" }, now);

    expect(status).toBe("Accepted");
    expect(timing).toBe(`Accepted ${formatDay("2026-09-14T09:00:00Z")}`);
    // Twelve months from acceptance, not from the invitation being sent.
    expect(premium).toBe(`12 months · until ${formatDay("2027-09-14T09:00:00Z")}`);
  });

  it("dates the premium the same way the server does, overflow included", () => {
    // plans.TrialExpiry is from.AddDate(0, months, 0); Go rolls 31 January plus
    // one month to 3 March, and setMonth does the same.
    const { premium } = describeInvitation(
      { ...base, premiumMonths: 1, acceptedAt: "2027-01-31T00:00:00Z" },
      new Date("2027-02-01T00:00:00Z")
    );
    expect(premium).toBe(`1 month · until ${formatDay("2027-03-03T00:00:00Z")}`);
  });

  it("offers a revoke only while the link can still be used", () => {
    expect(describeInvitation(base, now).canRevoke).toBe(true);
    expect(describeInvitation({ ...base, acceptedAt: "2026-09-13T00:00:00Z" }, now).canRevoke).toBe(false);
    expect(describeInvitation({ ...base, revokedAt: "2026-09-13T00:00:00Z" }, now).canRevoke).toBe(false);
    expect(describeInvitation(base, new Date("2026-10-01T00:00:00Z")).canRevoke).toBe(false);
  });

  it("prefers accepted over revoked, since a used link cannot be taken back", () => {
    const { status } = describeInvitation(
      { ...base, acceptedAt: "2026-09-13T09:00:00Z", revokedAt: "2026-09-14T09:00:00Z" },
      now
    );
    expect(status).toBe("Accepted");
  });

  it("says a lapsed or withdrawn invitation granted nothing", () => {
    expect(describeInvitation(base, new Date("2026-10-01T00:00:00Z"))).toMatchObject({
      status: "Expired",
      timing: `Lapsed ${formatDay("2026-09-26T00:00:00Z")}`,
      premium: "Not granted",
    });
    expect(describeInvitation({ ...base, revokedAt: "2026-09-13T00:00:00Z" }, now)).toMatchObject({
      status: "Revoked",
      timing: `Revoked ${formatDay("2026-09-13T00:00:00Z")}`,
      premium: "Not granted",
    });
  });

  it("does not promise premium when the invitation grants none", () => {
    expect(describeInvitation({ ...base, premiumMonths: 0 }, now).premium).toBe("None");
    expect(describeInvitation({ ...base, premiumMonths: 0, acceptedAt: "2026-09-13T00:00:00Z" }, now).premium).toBe("None");
  });

  it("says one month, not one months", () => {
    expect(describeInvitation({ ...base, premiumMonths: 1 }, now).premium).toBe("1 month once accepted");
  });
});

describe("backupProblem", () => {
  const now = new Date("2026-12-30T08:00:00Z").getTime();
  const job = (status: string, requestedAt: string, errorMessage?: string) => ({ id: requestedAt, status, requestedAt, completedAt: status === "running" ? null : requestedAt, errorMessage });

  it("notices a missed night even when nothing failed", () => {
    expect(backupProblem([job("completed", "2026-12-28T00:10:00Z")], now)).toMatch(/^No backup has finished since/);
    expect(backupProblem([job("completed", "2026-12-29T00:10:00Z")], now)).toBeNull();
  });

  it("says why, and does not count a failure as a backup", () => {
    expect(backupProblem([job("failed", "2026-12-30T00:10:00Z", "not enough free disk space"), job("completed", "2026-12-28T00:10:00Z")], now)).toMatch(/since .*not enough free disk space\.$/);
    expect(backupProblem([job("failed", "2026-12-30T00:10:00Z")], now)).toBe("No database backup has ever finished.");
  });

  it("waits for the first one while it is being made", () => {
    expect(backupProblem([], now)).toMatch(/ever been taken/);
    expect(backupProblem([job("running", "2026-12-30T07:59:00Z")], now)).toBeNull();
  });
});

describe("backupCopies", () => {
  const job = (completedAt: string, copiedAt: string | null) =>
    ({ id: completedAt, status: "completed", requestedAt: completedAt, completedAt, copiedAt }) as Parameters<typeof backupCopies>[0][number];

  it("says when losing the server would lose every backup", () => {
    expect(backupCopies([job("2026-12-30T00:00:00Z", null)])).toContain("on the server only");
  });

  it("dates the newest backup that has a copy, not the newest backup or the latest upload", () => {
    const text = backupCopies([
      job("2026-12-30T10:00:00Z", null),
      job("2026-12-26T10:00:00Z", "2026-12-29T10:00:00Z"),
      job("2026-12-28T10:00:00Z", "2026-12-28T10:05:00Z"),
    ]);
    expect(text).toContain("28");
    expect(text).not.toMatch(/26 |29|30/);
  });
});
