import { mailEnabled } from "@/data/mail-writes";
import { simulate } from "../../mail-sandbox/actions";
import { FormSubmit } from "@/ui/form-submit";
import Link from "next/link";

import { isAuditEligible } from "@/audit/jobs";
import { evidencePath } from "@/domain/audit-evidence";
import { findingEvidence, isReportAvailable } from "@/report/model";
import { getProspectAuditDetail } from "@/data/audit";
import { getQualification, QualificationUnavailable } from "@/data/qualification";
import { getResearch } from "@/data/research";
import { ResearchDraft } from "./research-draft";
import { BusinessQualification } from "./qualification";
import { getProspectDetail } from "@/data/crm";
import { auditBlockedDetail, auditControl, auditStatusLabel, measurementControl, categoryScoreRows, fieldDataLabel, findingLabel, findingSummary, formatDurationMs, overallScoreLabel, pageRoleLabel, performanceObservationLabel, scoreStatusLabel, severityTone } from "@/domain/audit";
import { formatDate, formatLocation, prospectStatusLabel } from "@/domain/crm";
import { websiteStateLabel, websiteStateTone } from "@/domain/discovery";
import { requireOwner } from "@/auth/session";
import { runPerformanceAndScoreAction, runWebsiteAuditAction } from "./actions";

type ProspectDetailPageProps = { params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string; error?: string; review?: string; draft?: string }> };

export default async function ProspectDetailPage({ params, searchParams }: ProspectDetailPageProps) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  await requireOwner("/prospects/" + id);
  const detail = await getProspectDetail(id);

  if (!detail.prospect) return <main className="page-shell"><Link className="back-link" href="/prospects">← Back to prospects</Link><div className="empty-state"><h2>Prospect not found</h2><p>This record does not exist in the current workspace.</p></div></main>;

  const prospect = detail.prospect;
  const [audit, qualification] = await Promise.all([
    getProspectAuditDetail(prospect.id),
    getQualification(prospect.id).catch((error) => {
      if (error instanceof QualificationUnavailable) return null;
      throw error;
    }),
  ]);
  const research = qualification?.assessment.saved ? await getResearch(prospect.id) : null;
  const suppressed = qualification?.assessment.reason === "suppressed";
  const auditStatus = auditStatusLabel(audit.latestRun, audit.latestJob);
  const auditBlocked = auditBlockedDetail(audit.latestRun);
  const control = auditControl(audit.latestRun, audit.latestJob);
  const canAudit = isAuditEligible(prospect) && !control.busy;
  const summary = (audit.latestRun?.site_summary_json ?? {}) as { pagesCrawled?: number; homepageHttps?: boolean; robotsTxtReachable?: boolean; sitemapReachable?: boolean; sitemapUrlsSameSite?: number; servicePagesFound?: number; locationPagesFound?: number; galleryPagesFound?: number; blogPagesFound?: number; contactPageFound?: boolean; pagesWithLocalBusinessSchema?: number; clientRenderedPages?: number; renderedContentEvaluated?: boolean; evidenceVersion?: number; nap?: { phones?: { digits: string }[]; emails?: { value: string }[]; postcodes?: { value: string }[]; addressCandidates?: { text: string }[]; businessNames?: { value: string }[] }; schema?: { localBusinessPages?: number; hasTelephone?: boolean; hasAddress?: boolean; localBusinessMissingFields?: string[] }; duplicateTitleGroups?: unknown[]; internalRedirects?: unknown[]; pagesWithoutInboundLinks?: string[] };
  const scoreStatus = audit.score ? scoreStatusLabel(audit.score.score_status) : null;
  const measurement = measurementControl(audit.performanceJob, audit.scoreJob, audit.performance);
  const activity = detail.activity.filter((event) => !(measurement.warning && event.event_type === "audit.performance_recovered" && event.metadata?.auditRunId === audit.latestRun?.id));
  return <main className="page-shell">
    <Link className="back-link" href="/prospects">← Back to prospects</Link>
    {query.notice ? <div className="notice success" role="status">{query.notice}</div> : null}
    {query.error ? <div className="notice danger" role="alert">{query.error}</div> : null}
    <div className="page-heading"><div><div className="eyebrow">Prospect record</div><h1>{prospect.display_name}</h1><p>{formatLocation(prospect)}{prospect.canonical_domain ? ` · ${prospect.canonical_domain}` : ""}</p></div><span className="status-pill">{prospectStatusLabel(prospect.status)}</span></div>
    <div className="detail-grid"><div className="detail-main"><section className="panel detail-card"><h2>Summary</h2><div className="field-grid"><div className="field"><label>Entity type</label><p>{prospect.entity_type.replace(/_/g, " ")}</p></div><div className="field"><label>Pipeline stage</label><p>{prospect.pipeline_stage}</p></div><div className="field"><label>Primary email</label><p>{prospect.primary_email || "Not recorded"}</p></div><div className="field"><label>Primary phone</label><p>{prospect.primary_phone || "Not recorded"}</p></div><div className="field"><label>Company number</label><p>{prospect.company_number || "Not recorded"}</p></div><div className="field"><label>Opportunity score</label><p>{qualification?.assessment.saved ? qualification.assessment.score?.total + "/100" : "Not ranked"}</p></div><div className="field"><label>Website state</label><p><span className={`status-pill tone-${websiteStateTone(prospect.website_state)}`}>{websiteStateLabel(prospect.website_state)}</span></p></div><div className="field"><label>Website URL</label><p>{prospect.website_url ? <a className="primary-link" href={prospect.website_url} rel="noreferrer noopener" target="_blank">{prospect.website_url}</a> : "Not recorded"}{prospect.website_verified_at ? <span className="muted"> · checked {formatDate(prospect.website_verified_at)}</span> : null}</p></div></div></section>
    <BusinessQualification draftDecided={detail.draftDecided} emailEmpty={!prospect.primary_email?.trim()} row={qualification} review={query.review} />
    <ResearchDraft needsEmail={!qualification?.record.has_email || !["email", "both"].includes(qualification.record.review?.contact_route ?? "")} row={research} prospectId={prospect.id} notice={query.draft} />
    {mailEnabled() && <section className="panel detail-card">
      <h2>Fictional mailbox</h2>
      <Link className="primary-link" href="/mail-sandbox">Open test inbox</Link>
      {research?.status === "approved_internal" && ["email", "both"].includes(qualification?.record.review?.contact_route ?? "") && prospect.primary_email?.trim().toLowerCase().endsWith(".invalid") &&
        <form action={simulate}>
          <input type="hidden" name="kind" value="first" />
          <input type="hidden" name="prospectId" value={prospect.id} />
          <input type="hidden" name="draftId" value={research.id} />
          <p>Simulate this draft once. No email will be sent.</p>
          <FormSubmit label="Approve first simulation" pendingLabel="Checking…" />
        </form>}
    </section>}
    <section className="panel detail-card"><h2>Activity</h2>{activity.length === 0 ? <p className="muted">No activity recorded yet.</p> : <div className="timeline">{activity.map((event) => <div className="timeline-item" key={event.id}><strong>{event.event_type === "audit.failed" ? "The website audit failed. Review the audit status." : event.summary}</strong><time>{event.event_type} · {formatDate(event.created_at)}</time></div>)}</div>}</section>
    <section className="panel detail-card">
      <div className="panel-header">
        <div><h2>Website audit</h2><p>Bounded crawl of the verified website by our own deterministic crawler. Evidence first; the score below is computed only from that stored evidence.</p></div>
        <form action={runWebsiteAuditAction}><input type="hidden" name="requestId" value={crypto.randomUUID()} /><input type="hidden" name="prospectId" value={prospect.id} />{control.retryable ? <input type="hidden" name="retryOf" value={audit.latestRun?.id} /> : null}<button type="submit" className="button primary" disabled={!canAudit}>{control.label}</button></form>
      </div>
      {!isAuditEligible(prospect) ? <p className="muted">Audits require a verified website.</p> : null}
      <div className="field-grid">
        <div className="field"><label>Status</label><p><span className={`status-pill tone-${auditStatus.tone}`}>{auditStatus.headline}</span>{auditStatus.detail ? <span className="muted"> · {auditStatus.detail}</span> : null}</p></div>
        {audit.latestRun && isReportAvailable(audit.latestRun) ? <div className="field"><label>Client report</label><p><Link className="primary-link" href={`/audits/${audit.latestRun.id}/report`}>View client report</Link><span className="muted"> · printable, built from this audit&apos;s stored evidence</span></p></div> : null}
        {audit.latestRun ? <div className="field"><label>Run</label><p>{audit.latestRun.crawler_version} · {audit.latestRun.rules_version} · started {formatDate(audit.latestRun.started_at ?? audit.latestRun.created_at)}</p></div> : null}
        {auditBlocked ? <>
          <div className="field"><label>Detected</label><p>{auditBlocked.kindLabel}{auditBlocked.title ? ` · page title “${auditBlocked.title}”` : ""}</p></div>
          <div className="field"><label>URL</label><p>{auditBlocked.url}</p></div>
          <div className="field"><label>Reason</label><p>{auditBlocked.reason}</p><p className="muted">{auditBlocked.signals.join(" · ") || "no signals stored"}</p></div>
          <div className="field"><label>Next step</label><p>Nothing about the website was evaluated and no SEO finding was derived from this page. The challenge was not bypassed. Review the site manually before starting another audit. Performance evidence is measured separately.</p></div>
        </> : null}
        {audit.latestRun?.status === "completed" ? <>
          <div className="field"><label>Pages</label><p>{summary.pagesCrawled ?? 0} crawled · {audit.latestRun.pages_failed} failed · {summary.servicePagesFound ?? 0} service · {summary.locationPagesFound ?? 0} location{summary.evidenceVersion ? ` · ${summary.galleryPagesFound ?? 0} gallery · ${summary.blogPagesFound ?? 0} blog` : ""} · contact {summary.contactPageFound ? "found" : "not found"}</p></div>
          {summary.evidenceVersion && summary.nap ? <div className="field"><label>Local business evidence</label><p>{summary.nap.phones?.length ?? 0} phone{(summary.nap.phones?.length ?? 0) === 1 ? "" : "s"} · {summary.nap.emails?.length ?? 0} email{(summary.nap.emails?.length ?? 0) === 1 ? "" : "s"} · {summary.nap.postcodes?.length ?? 0} postcode{(summary.nap.postcodes?.length ?? 0) === 1 ? "" : "s"} · {summary.nap.addressCandidates?.length ?? 0} address candidate{(summary.nap.addressCandidates?.length ?? 0) === 1 ? "" : "s"}{summary.nap.businessNames?.length ? ` · name signals: ${summary.nap.businessNames.map((name) => name.value).join(", ")}` : ""}{summary.schema?.localBusinessPages ? ` · LocalBusiness schema ${summary.schema.localBusinessMissingFields?.length ? `missing ${summary.schema.localBusinessMissingFields.join(", ")}` : "complete"}` : ""}</p></div> : null}
          {summary.evidenceVersion ? <div className="field"><label>Links and duplicates</label><p>{summary.duplicateTitleGroups?.length ?? 0} duplicate title group{(summary.duplicateTitleGroups?.length ?? 0) === 1 ? "" : "s"} · {summary.internalRedirects?.length ?? 0} internal redirect{(summary.internalRedirects?.length ?? 0) === 1 ? "" : "s"} · {summary.pagesWithoutInboundLinks?.length ?? 0} page{(summary.pagesWithoutInboundLinks?.length ?? 0) === 1 ? "" : "s"} without inbound links within the crawl</p></div> : null}
          <div className="field"><label>Site facts</label><p>HTTPS {summary.homepageHttps ? "yes" : "no"} · robots.txt {summary.robotsTxtReachable ? "reachable" : "missing"} · sitemap {summary.sitemapReachable ? `${summary.sitemapUrlsSameSite ?? 0} URLs` : "missing"} · LocalBusiness schema on {summary.pagesWithLocalBusinessSchema ?? 0} page{(summary.pagesWithLocalBusinessSchema ?? 0) === 1 ? "" : "s"}</p></div>
          {summary.renderedContentEvaluated === false ? <div className="field"><label>Rendering</label><p>The server HTML is a JavaScript application shell. Headings, contact and service pages and structured data were not evaluated because the crawler does not execute JavaScript.</p></div> : null}
        </> : null}
      </div>
      {audit.scoringAvailable && (audit.latestRun?.status === "completed" || audit.latestRun?.status === "blocked") ? <>
        <div className="panel-header">
          <div><h3>Audit score and performance</h3><p>Deterministic score from stored evidence and documented weights (docs/AUDIT_SCORE.md). Evidence that was not collected is excluded, never counted as a failure. Internal view.</p></div>
          {!audit.score && (audit.latestRun.status === "completed" || audit.performanceJob?.status === "dead_letter") ? <form action={runPerformanceAndScoreAction}>
            <input type="hidden" name="prospectId" value={prospect.id} />
            <input type="hidden" name="auditRunId" value={audit.latestRun.id} />
            <button type="submit" className="button" disabled={measurement.disabled}>{measurement.label}</button>
          </form> : null}
        </div>
        {measurement.warning ? <div className="notice warning" role="status">{measurement.warning}</div> : null}
        <div className="field-grid">
          <div className="field"><label>Overall score</label><p>{audit.score ? <><strong>{overallScoreLabel(audit.score)}</strong>{scoreStatus ? <> <span className={`status-pill tone-${scoreStatus.tone}`}>{scoreStatus.headline}</span><span className="muted"> · {scoreStatus.detail}</span></> : null}</> : <span className="muted">Not scored yet</span>}</p></div>
          {audit.score ? <div className="field"><label>Scoring</label><p>{audit.score.scoring_version} · evidence coverage {audit.score.evidence_coverage}% · calculated {formatDate(audit.score.calculated_at)}</p></div> : null}
          {audit.score ? categoryScoreRows(audit.score).map((row) => <div className="field" key={row.key}><label>{row.label}</label><p>{row.value}</p></div>) : null}
          {(["mobile", "desktop"] as const).map((strategy) => { const label = performanceObservationLabel(audit.performance.find((observation) => observation.strategy === strategy)); return <div className="field" key={strategy}><label>{strategy === "mobile" ? "Mobile performance" : "Desktop performance"}</label><p><span className={`status-pill tone-${label.tone}`}>{label.headline}</span>{label.detail ? <span className="muted"> · {label.detail}</span> : null}</p></div>; })}
          <div className="field"><label>Core Web Vitals field data</label><p>{fieldDataLabel(audit.performance)}</p></div>
        </div>
      </> : null}
      {audit.findings.length > 0 ? <div className="table-wrap" tabIndex={0} role="region" aria-label="Audit findings and evidence">
        <table className="finding-table">
          <thead><tr><th>Finding</th><th>Severity</th><th>Scope</th><th>Evidence</th></tr></thead>
          <tbody>{audit.findings.map((finding) => {
            const facts = findingEvidence(finding);
            const path = evidencePath(finding.evidence_json?.path ?? finding.evidence_json?.url);
            const location = finding.scope === "page" ? path ?? "Page path unavailable" : "Site sample";
            return <tr key={finding.id}>
              <td>{findingLabel(finding.code)}<div className="muted">{findingSummary(finding.code)}</div></td>
              <td><span className={`status-pill tone-${severityTone(finding.severity)}`}>{finding.severity}</span></td>
              <td>{finding.scope}</td>
              <td><details>
                <summary>View evidence</summary>
                <strong>{location}</strong>
                {facts.length ? <dl>{facts.map((fact) => <div key={fact.label + fact.value}><dt>{fact.label}</dt><dd>{fact.value}</dd></div>)}</dl>
                  : <p className="muted">No other measurement was recorded.</p>}
              </details></td>
            </tr>;
          })}</tbody>
        </table>
      </div> : audit.latestRun?.status === "completed" ? <p className="muted">No findings from the deterministic rules.</p> : null}
      {audit.pages.length > 0 ? <div className="table-wrap"><table><thead><tr><th>Page</th><th>Role</th><th>Status</th><th>Title</th><th>H1</th><th>Words</th><th>Links</th><th>Schema</th><th>Time</th></tr></thead><tbody>{audit.pages.map((page) => <tr key={page.id}><td>{evidencePath(page.path ?? page.requested_url) ?? "Path unavailable"}{page.redirect_count ? <div className="muted">{page.redirect_count} redirect{page.redirect_count === 1 ? "" : "s"}</div> : null}</td><td>{pageRoleLabel(page.page_role)}</td><td>{page.fetch_ok ? page.http_status : <span className="status-pill tone-bad">{page.http_status ? `HTTP ${page.http_status}` : "Failed"}</span>}{page.noindex ? <div className="muted">noindex</div> : null}</td><td>{page.title ?? <span className="muted">none</span>}</td><td>{page.h1_count}</td><td>{page.word_count}</td><td>{page.internal_link_count} / {page.external_link_count}</td><td>{page.schema_types.length ? page.schema_types.join(", ") : <span className="muted">none</span>}</td><td>{formatDurationMs(page.response_ms)}</td></tr>)}</tbody></table></div> : null}
    </section></div><aside className="detail-side"><section className="panel detail-card"><h2>Source references</h2>{detail.sourceRefs.length === 0 ? <p className="muted">No source references recorded yet.</p> : <div className="source-list">{detail.sourceRefs.map((source) => <div className="source-item" key={source.id}><strong>{source.provider}</strong><span>{source.external_id} · first seen {formatDate(source.first_seen_at)}</span></div>)}</div>}</section><section className={suppressed ? "panel detail-card danger" : "panel detail-card"}>
      <h2>Compliance</h2>
      {!qualification ? <strong>Suppression check unavailable</strong> : suppressed ? <strong>Suppressed</strong> : <p>No matching suppression found.</p>}
      <p>For internal review only. No permission to contact is granted.</p>
    </section></aside></div>
  </main>;
}
