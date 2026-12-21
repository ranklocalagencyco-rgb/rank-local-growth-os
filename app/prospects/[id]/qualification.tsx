import Link from "next/link";

import { MESSAGES, type ReviewMessage } from "@/data/qualification";
import { decisionLabel, REASONS, utcDate, type AssessedProspect, type Opportunity, type Snapshot } from "@/qualification/model";

import { calculateOpportunityAction, saveVerificationAction, suppressProspectAction } from "./actions";

const entities = {
  unknown: "Unknown", limited_company: "Limited company", llp: "LLP", sole_trader: "Sole trader",
  unincorporated_partnership: "Unincorporated partnership", scottish_partnership: "Scottish partnership", public_body: "Public body",
};
const sources = { operator: "Owner verification", companies_house: "Companies House record only" };
const components = {
  commercial_strength: "Commercial strength", digital_gap: "Digital gap", reachability: "Reachability",
  service_fit: "Service fit", timing: "Timing",
};
const evidence = { qualification: "Business verification", website_verification: "Website check", audit_score: "Website quality score" };

function Scope({ record }: { record: Snapshot }) {
  return <>
    <input type="hidden" name="prospectId" value={record.id} />
    <input type="hidden" name="revision" value={record.revision} />
  </>;
}

function Choice({ name, label, options, initial }: {
  name: string; label: string; options: Record<string, string>; initial?: string;
}) {
  return <label>{label}
    <select name={name} defaultValue={initial} required>
      {Object.entries(options).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
    </select>
  </label>;
}

function Verification({ record, addEmail }: { record: Snapshot; addEmail: boolean }) {
  return <form action={saveVerificationAction}>
    <Scope record={record} />
    <p>Record what you checked. A registry entry alone cannot confirm trading. Use an internal source reference without contact details.</p>
    <div className="review-fields">
      <Choice name="entityType" label="Entity type" options={entities} initial={record.entity_type} />
      <label>UK company number (optional)
        <input name="companyNumber" defaultValue={record.company_number ?? ""} maxLength={8} readOnly={Boolean(record.company_number)} />
      </label>
      <Choice name="tradingStatus" label="Trading status" options={{ unknown: "Unknown", active: "Active", inactive: "Inactive" }} />
      <Choice name="establishedTrading" label="Documented trading duration" options={{ unknown: "Unknown", yes: "At least three years", no: "Under three years" }} />
      <Choice name="clientStatus" label="Client status" options={{ unknown: "Unknown", prospect: "Prospect", active_client: "Active client" }} />
      <Choice name="serviceFit" label="Service fit" options={{ unknown: "Unknown", website: "Website", local_seo: "Local SEO", none: "No fit" }} />
      <Choice name="territoryFit" label="Target territory" options={{ unknown: "Unknown", inside: "Inside", outside: "Outside" }} />
      {addEmail && <label>Verified business email (optional)
        <input name="primaryEmail" type="email" autoComplete="off" maxLength={254} aria-describedby="email-hint" />
      </label>}
      <Choice name="contactRoute" label="Verified business contact" options={{
        unknown: "Unknown", none: "None confirmed", phone: "Phone", email: "Email", both: "Phone and email",
      }} />
      <Choice name="sourceType" label="Source" options={sources} />
      <label>Evidence date (UTC)<input name="observedOn" type="date" required max={utcDate(new Date())} /></label>
      <label>Source reference<input name="sourceReference" minLength={3} maxLength={80} required aria-describedby="reference-hint" /></label>
    </div>
    <p id="reference-hint">Use 3–80 characters, starting with a letter or number. Spaces, dots, underscores and hyphens are allowed.</p>
    <button type="submit" className="button primary">Save verification</button>
  </form>;
}

function ScoreBreakdown({ score }: { score: Opportunity }) {
  return <div className="review-score">
    <h3>Opportunity score · {score.total}/100</h3>
    <p>{score.version} · Evidence window of {score.freshnessDays} days</p>
    <dl>{score.contributions.map((item) => <div key={item.component}>
      <dt><strong>{components[item.component]}</strong> <strong>{item.points}/{item.maximum}</strong></dt>
      <dd>{item.explanation}<br />
        <small>{item.evidence.map((source) => evidence[source.record] + " · " + source.observedOn).join(" / ")}</small>
      </dd>
    </div>)}</dl>
    <Link className="primary-link" href="/prospects#ranked-prospects">See ranked prospects →</Link>
  </div>;
}

export function BusinessQualification({ row, review, draftDecided, emailEmpty }: { draftDecided: boolean; emailEmpty: boolean; row: AssessedProspect | null; review?: string }) {
  if (!row) return <section id="qualification" className="panel detail-card">
    <h2>Business qualification</h2>
    <p role="alert">Qualification and suppression checks are unavailable. Ranking is paused for this record.</p>
  </section>;
  const { record, assessment } = row;
  const q = record.review;
  const suppressed = assessment.reason === "suppressed";
  const editable = !suppressed && record.status !== "archived" && record.pipeline_stage !== "won";
  const addEmail = editable && emailEmpty && !draftDecided && !record.duplicate;
  const matches = (review !== "scored" || assessment.saved) && (review !== "suppressed" || suppressed) && (review !== "verified" || q);
  const message = matches && typeof review === "string" && Object.hasOwn(MESSAGES, review) ? MESSAGES[review as ReviewMessage] : null;
  const ok = review && ["verified", "suppressed", "scored", "unchanged"].includes(review);
  return <section id="qualification" className="panel detail-card">
    <h2>Business qualification</h2>
    {message && <div className={ok ? "notice success" : "notice warning"} role="status">{message}</div>}
    <span className={"status-pill tone-" + (assessment.outcome === "reject" ? "danger" : assessment.saved ? "success" : "warning")}>
      {decisionLabel(assessment)}
    </span>
    <p>{REASONS[assessment.reason]}</p>
    <p>Ranking is for human review only. It never authorises contact.</p>
    {q && !suppressed && <p><strong>{sources[q.source_type]}</strong> · {q.observed_on} · {q.source_reference}<br />
      {entities[q.entity_type]} · Trading {q.trading_status} · {q.established_trading === "yes" ? "At least three years documented" :
        q.established_trading === "no" ? "Under three years" : "Duration unknown"}</p>}
    {assessment.saved && assessment.score && <ScoreBreakdown score={assessment.score} />}
    {!assessment.saved && assessment.score && <form action={calculateOpportunityAction}>
      <Scope record={record} />
      <button type="submit" className="button primary">Calculate opportunity score</button>
    </form>}
    {addEmail && <p id="email-hint">No email recorded. To use the test inbox, add a fictional business address ending in .invalid before deciding on a draft.
      Choose Email or Phone and email, then record the owner check with its date and source reference.
      Saving an address means you must score the prospect again and generate a fresh draft.</p>}
    {emailEmpty && draftDecided && !suppressed && <p>No email recorded. The draft decision is final. Email entry and simulation are closed.</p>}
    {editable && (q ? <details><summary>Update verification{addEmail ? " or add email" : ""}</summary>
      <Verification record={record} addEmail={addEmail} /></details> : <Verification record={record} addEmail={addEmail} />)}
    {!suppressed && <form className="review-suppress" action={suppressProspectAction}>
      <Scope record={record} />
      <h3>Suppression</h3>
      <p>Exclude this record and matching business identifiers across the workspace, including future imports.</p>
      <Choice name="reason" label="Suppression reason" options={{ "": "Choose a reason", opt_out: "Opt-out", do_not_contact: "Do not contact" }} />
      <label className="review-confirm"><input name="confirmSuppression" type="checkbox" value="yes" required />Confirm suppression</label>
      <button type="submit" className="button">Suppress prospect</button>
    </form>}
  </section>;
}
