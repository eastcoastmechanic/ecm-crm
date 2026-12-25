import { describe, expect, it } from "vitest";
import { techJobDescription } from "@/lib/tech-view";

describe("techJobDescription", () => {
  it("keeps the description and stops before the first copied conversation", () => {
    const notes = [
      "Tune-up and startup on the attic humidifier.",
      "Bring a 40 ft ladder.",
      "[Field Board 2026-12-01T15:00:00.000Z] Incoming call from Test Customer",
      "Test Customer talked about family. Then the job.",
    ].join("\n");
    expect(techJobDescription(notes)).toBe("Tune-up and startup on the attic humidifier.\nBring a 40 ft ladder.");
  });

  it("drops lines that name money or repeat a conversation", () => {
    const notes = [
      "[Imported 11/5 from a list]",
      "Heat pump install, 5 zones.",
      "[12/02 Docs] Probable duplicate, not changed.",
      "Contract price $10,000, deposit paid.",
      "Rough number 1200.50 for the vents",
      "Customer said the last company was no good.",
      "Texted 9:05 AM ET about the date.",
      '"I need that number."',
    ].join("\n");
    expect(techJobDescription(notes)).toBe("Heat pump install, 5 zones.");
  });

  it("is empty when nothing is left to show", () => {
    expect(techJobDescription(null)).toBeNull();
    expect(techJobDescription("[Field Board 2026-12-01T15:00:00.000Z] Missed call\nWants a call back")).toBeNull();
  });
});
