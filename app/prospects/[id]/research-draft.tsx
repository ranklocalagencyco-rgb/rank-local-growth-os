import { RESEARCH_MESSAGES, type ResearchView } from "@/data/research";
import type { DraftContent } from "@/research/model";

import { approveResearchAction, generateResearchAction, rejectResearchAction } from "./actions";

const labels = {
  unavailable: "Evidence checks are unavailable. Refresh before continuing.",
  blocked: "A current ranked opportunity score is required. Earlier drafts cannot be reviewed here.",
  invalid: "The saved draft no longer matches its evidence. Review is blocked.",
  closed: "The evidence has changed since the decision. The earlier draft is closed.",
  rejected: "Rejected. No further first-touch draft can be created for this prospect.",
};

function Evidence({ content }: { content: DraftContent }) {
  const research = content.research_json;
  return <div className="research-proof">
    <h3>Evidence for each claim</h3>
    {content.claims_json.map((claim) => <div key={claim.text}>
      <strong>{claim.text}</strong>
      <ul>{research.sources.filter((source) => claim.evidenceIds.includes(source.id)).map((source) => <li key={source.id}>
        {source.label} · {source.date}<br />{source.value}
      </li>)}</ul>
    </div>)}
    <details>
      <summary>Source records and versions</summary>
      <p>{content.research_version} · {content.prompt_version} · {content.provider} · {content.model}</p>
      <ul>{research.sources.map((source) => <li key={source.id}>
        {source.label} · {source.date} · {source.value}<br /><code>{source.id}</code>
      </li>)}</ul>
    </details>
  </div>;
}

function CurrentDraft({ row, prospectId }: { row: ResearchView; prospectId: string }) {
  if (row.status === "ready") return <>
    {row.previous && <p>Earlier evidence changed. Only a fresh draft can be reviewed.</p>}
    <p>Use the current verification and stored website evidence to prepare a first-touch draft.</p>
    <form action={generateResearchAction}>
      <input type="hidden" name="prospectId" value={prospectId} />
      <input type="hidden" name="revision" value={row.revision} />
      <button type="submit" className="button primary">Generate research and draft</button>
    </form>
  </>;
  if (!("content" in row)) return <p role="status">{labels[row.status]}</p>;

  const { content } = row;
  const { research_json: research } = content;
  return <>
    <p role="status"><strong>{row.status === "pending" ? "Awaiting review" : "Approved for internal review"}</strong></p>
    <h3>Research</h3>
    <p>{research.strength} {research.summary}</p>
    <p>{research.observation}</p>
    <p><strong>Suggested offer</strong> · {research.offerName}</p>
    <div className="research-copy">
      <h3>First-touch draft</h3>
      <p><strong>Subject</strong> · {content.subject}</p>
      <div data-draft-body="">{content.body_text}</div>
    </div>
    <Evidence content={content} />
    {row.status === "pending" && <>
      <p>Check every claim before deciding. Either decision closes first-touch drafting for this prospect.</p>
      <div className="actions">{[approveResearchAction, rejectResearchAction].map((action, i) =>
        <form key={i} action={action}>
          <input type="hidden" name="prospectId" value={prospectId} />
          <input type="hidden" name="revision" value={row.revision} />
          <input type="hidden" name="draftId" value={row.id} />
          <button type="submit" className={i ? "button" : "button primary"}>{i ? "Reject draft" : "Approve for internal review"}</button>
        </form>)}</div>
    </>}
  </>;
}

export function ResearchDraft({ row, prospectId, notice, needsEmail }: { needsEmail: boolean; row: ResearchView | null; prospectId: string; notice?: string }) {
  const message = typeof notice === "string" && Object.hasOwn(RESEARCH_MESSAGES, notice)
    ? RESEARCH_MESSAGES[notice as keyof typeof RESEARCH_MESSAGES] : null;
  return <section id="research-draft" className="panel detail-card">
    <h2>Research and draft</h2>
    {message && <p role="status" className="notice warning">{message}</p>}
    <p>Private review only. This local simulator cannot send anything. Approval does not authorise contact.</p>
    {row?.status === "pending" && needsEmail && <p className="notice warning" role="status">
      No verified email route. Approving now closes this draft without a simulation. <a className="primary-link" href="#qualification">Update verification first</a> to use the test inbox.
    </p>}
    <CurrentDraft row={row ?? { status: "blocked" }} prospectId={prospectId} />
  </section>;
}
