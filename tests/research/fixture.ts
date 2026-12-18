import { draftId, renderDraft, researchInput, type ResearchSnapshot } from "@/research/model";
import { now, prospect, uuid, withScore } from "../qualification/fixture";

export function eligible(): ResearchSnapshot {
  const row = prospect();
  return {
    qualification: withScore(row), revision: "b".repeat(64), previous: false,
    finding: { id: uuid(10), code: "no_contact_page_detected", rule_version: row.audit!.rules_version, pages: 3 },
    html_pages: 3, draft: null, review: null,
  };
}

export function pending(): ResearchSnapshot {
  const row = eligible();
  const input = researchInput(row, now, 90)!;
  return { ...row, previous: true, draft: { id: draftId(row), ...renderDraft(input, row) } };
}
