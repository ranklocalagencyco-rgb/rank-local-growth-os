import Link from "next/link";

import { getQualificationQueue, QualificationUnavailable } from "@/data/qualification";
import { decisionLabel, rankProspects, REASONS, type AssessedProspect } from "@/qualification/model";
import { formatLocation, prospectStatusLabel } from "@/domain/crm";
import { websiteStateLabel, websiteStateTone } from "@/domain/discovery";
import { requireOwner } from "@/auth/session";
import { createProspectAction } from "./actions";

function ReviewQueue({ rows }: { rows: AssessedProspect[] }) {
  const ranked = rankProspects(rows);
  return <>
    <section className="panel" id="ranked-prospects">
      <div className="panel-header"><div><h2>Ranked prospects</h2>
        <p>Current opportunity scores for human review only. Ranking never authorises contact.</p>
      </div></div>
      {ranked.length === 0 ? <p className="panel-body">No current scores. Open a prospect to check its evidence and calculate a score.</p>
        : <ol className="rank-list">{ranked.map(({ record, assessment }) => {
          const score = assessment.score!;
          return <li key={record.id} data-prospect-id={record.id}>
            <div className="rank-entry">
              <Link className="primary-link" href={`/prospects/${record.id}#qualification`}>{record.display_name}</Link>
              <strong>{score.total}/100</strong>
            </div>
            <p>Digital gap {score.components.digital_gap}/35 · {score.contributions.find((item) => item.component === "digital_gap")?.explanation}</p>
          </li>;
        })}</ol>}
    </section>
    {rows.length === 0 ? <div className="empty-state"><h2>No prospects yet</h2><p>Created prospects will appear here after the form is submitted.</p></div>
      : <section className="panel">
        <div className="panel-header"><div><h2>All prospects</h2><p>{rows.length} prospect{rows.length === 1 ? "" : "s"}</p></div></div>
        <ul className="review-list">{rows.map(({ record, assessment }) => <li key={record.id}>
          <div><Link className="primary-link" href={`/prospects/${record.id}`}>{record.display_name}</Link>
            <p>{formatLocation(record)} · {record.canonical_domain || "No domain recorded"}</p>
            <span className={`status-pill tone-${websiteStateTone(record.website_state)}`}>{websiteStateLabel(record.website_state)}</span>
            <span className="status-pill tone-info">{prospectStatusLabel(record.status)}</span>
          </div>
          <div><strong>{decisionLabel(assessment)}</strong><p>{REASONS[assessment.reason]}</p></div>
        </li>)}</ul>
      </section>}
  </>;
}

export default async function ProspectsPage() {
  await requireOwner("/prospects");
  const rows = await getQualificationQueue().catch((error) => {
    if (error instanceof QualificationUnavailable) return null;
    throw error;
  });

  return <main className="page-shell prospects">
    <div className="page-heading"><div><div className="eyebrow">CRM / Prospects</div><h1>Prospects</h1>
      <p>Review business evidence, website quality and suppression checks.</p>
    </div></div>
    {rows ? <ReviewQueue rows={rows} /> : <div className="notice warning" role="alert">
      Qualification and suppression checks are unavailable. Ranking is paused. Refresh to try again.
    </div>}
    <section className="panel"><div className="panel-header"><div><h2>Create prospect</h2><p>Save a basic canonical business record.</p></div></div><form action={createProspectAction}><label htmlFor="prospect-name">Business name</label><input id="prospect-name" name="displayName" required /><label htmlFor="prospect-domain">Website domain</label><input id="prospect-domain" name="canonicalDomain" placeholder="example.co.uk" /><label htmlFor="prospect-email">Primary email</label><input id="prospect-email" name="primaryEmail" type="email" /><label htmlFor="prospect-phone">Primary phone</label><input id="prospect-phone" name="primaryPhone" /><label htmlFor="prospect-city">City</label><input id="prospect-city" name="city" /><label htmlFor="prospect-region">Region</label><input id="prospect-region" name="region" /><label htmlFor="prospect-postcode">Postcode</label><input id="prospect-postcode" name="postcode" /><button type="submit">Create prospect</button></form></section>
  </main>;
}
