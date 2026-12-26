import { describe, expect, it } from "vitest";
import { matchCrmInvoice, safeDocNumber } from "@/lib/payment-match";

const inv = (id: string, doc_number: string) => ({ id, doc_number });

describe("matchCrmInvoice", () => {
  it("trusts an explicit document id and does not fall through to the number", () => {
    expect(
      matchCrmInvoice({
        documentId: "doc1",
        documentById: inv("doc1", "INV-1"),
        numbers: ["INV-9"],
        documentsByNumber: [inv("doc9", "INV-9")],
      })
    ).toEqual({ status: "matched", documentId: "doc1" });
  });

  it("does not guess when the explicit id is missing", () => {
    expect(
      matchCrmInvoice({
        documentId: "missing",
        documentById: null,
        numbers: ["INV-1"],
        documentsByNumber: [inv("doc1", "INV-1")],
      })
    ).toEqual({ status: "unmatched" });
  });

  it("matches one invoice number, case-insensitive, and refuses two", () => {
    expect(
      matchCrmInvoice({ numbers: ["inv-1051"], documentsByNumber: [inv("doc1", "INV-1051")] })
    ).toEqual({ status: "matched", documentId: "doc1" });
    expect(
      matchCrmInvoice({
        numbers: ["INV-1"],
        documentsByNumber: [inv("a", "INV-1"), inv("b", "inv-1")],
      })
    ).toEqual({ status: "ambiguous" });
  });

  it("matches a Square invoice id link, and flags a link that disagrees with the number", () => {
    expect(
      matchCrmInvoice({ linkedDocument: inv("doc1", "INV-1"), numbers: ["INV-1"], documentsByNumber: [inv("doc1", "INV-1")] })
    ).toEqual({ status: "matched", documentId: "doc1" });
    expect(
      matchCrmInvoice({
        linkedDocument: inv("doc1", "INV-1"),
        numbers: ["INV-2"],
        documentsByNumber: [inv("doc2", "INV-2")],
      })
    ).toEqual({ status: "ambiguous" });
  });

  it("matches a note only when it is the whole doc number", () => {
    expect(matchCrmInvoice({ numbers: ["thanks for INV-1"], documentsByNumber: [inv("doc1", "INV-1")] })).toEqual({
      status: "unmatched",
    });
    expect(matchCrmInvoice({ numbers: ["INV-1"], documentsByNumber: [inv("doc1", "INV-1")] })).toEqual({
      status: "matched",
      documentId: "doc1",
    });
  });

  it("only treats a plain doc number as safe to query", () => {
    expect(safeDocNumber(" INV-1051 ")).toBe("INV-1051");
    expect(safeDocNumber("INV-1, or 1=1")).toBeNull();
    expect(safeDocNumber("")).toBeNull();
  });
});
