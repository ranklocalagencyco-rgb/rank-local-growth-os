export type SendMode = "disabled" | "sandbox" | "live";
export type WorkflowStatus = "queued" | "running" | "completed" | "failed" | "dead_letter";
export type WebsiteState = "unknown" | "verified_website" | "unverified" | "likely_no_website" | "verified_no_website";
export type CandidateWebsiteHint = "present" | "absent" | "unknown";
export type CandidateStatus = "new" | "resolving" | "resolved" | "failed" | "expired";
export type CandidateResolutionStatus = "pending" | "created" | "matched" | "ambiguous" | "rejected" | "failed";

export type Workspace = {
	id: string;
	name: string;
	slug: string;
	timezone: string;
	country_code: string;
	send_mode: SendMode;
	created_at: string;
	updated_at: string;
};

export type WorkspaceUser = {
	workspace_id: string;
	user_id: string;
	role: "owner" | "operator" | "analyst";
	status: "active" | "disabled";
	created_at: string;
};

export type Campaign = {
	id: string;
	workspace_id: string;
	name: string;
	status: "draft" | "active" | "paused" | "completed";
	country_code: string;
	target_categories: string[];
	target_locations: string[];
	website_filter: string;
	minimum_score: number | null;
	entity_policy: string;
	daily_candidate_cap: number | null;
	daily_send_cap: number | null;
	approval_mode: string;
	settings_json: Record<string, unknown>;
	created_by: string | null;
	created_at: string;
	updated_at: string;
};

export type CampaignRun = {
	id: string;
	campaign_id: string;
	workspace_id: string;
	run_type: string;
	requested_by: string | null;
	job_id: string | null;
	provider: string | null;
	/** Provider execution mode used for the run (e.g. DataForSEO standard/priority/live), when the provider reports one. */
	provider_mode: string | null;
	provider_requests: number;
	/** Accumulated provider-reported cost for the run in USD. */
	provider_cost_usd: number;
	search_units_total: number;
	search_units_completed: number;
	status: "queued" | "running" | "completed" | "failed";
	started_at: string | null;
	finished_at: string | null;
	cursor_json: Record<string, unknown>;
	candidates_seen: number;
	prospects_created: number;
	qualified_count: number;
	error_summary: string | null;
	created_at: string;
};

export type Prospect = {
	id: string;
	workspace_id: string;
	display_name: string;
	normalized_name: string;
	canonical_domain: string | null;
	primary_phone: string | null;
	primary_email: string | null;
	company_number: string | null;
	entity_type: string;
	entity_confidence: number | null;
	country_code: string;
	region: string | null;
	city: string | null;
	postcode: string | null;
	status: "new" | "qualified" | "audited" | "outreach_ready" | "suppressed" | "archived";
	pipeline_stage: "new" | "qualified" | "opportunity" | "meeting" | "won" | "lost";
	owner_user_id: string | null;
	current_opportunity_score: number | null;
	current_score_version: string | null;
	recommended_offer_id: string | null;
	website_state: WebsiteState;
	website_url: string | null;
	website_verified_at: string | null;
	created_at: string;
	updated_at: string;
};

export type ProspectSourceRef = {
	id: string;
	workspace_id: string;
	prospect_id: string;
	provider: string;
	external_id: string;
	source_url: string | null;
	first_seen_at: string;
	last_seen_at: string;
	retention_class: string;
	metadata: Record<string, unknown>;
};

export type ProspectFieldEvidence = {
	id: string;
	workspace_id: string;
	prospect_id: string;
	field_name: string;
	value_hash: string;
	display_value: string | null;
	source_type: string;
	source_ref_id: string | null;
	observed_at: string;
	confidence: number | null;
	retention_class: string;
	is_current: boolean;
	created_at: string;
};

export type ProspectWebsiteVerification = {
	id: string;
	workspace_id: string;
	prospect_id: string;
	candidate_id: string | null;
	state: Exclude<WebsiteState, "unknown">;
	website_url: string | null;
	canonical_domain: string | null;
	confidence: number;
	signals_json: unknown[];
	verifier_version: string;
	verified_at: string;
	is_current: boolean;
	created_at: string;
};

export type DiscoveryCandidate = {
	id: string;
	workspace_id: string;
	campaign_id: string;
	campaign_run_id: string | null;
	provider: string;
	provider_ref: string;
	status: CandidateStatus;
	candidate_name: string | null;
	candidate_category: string | null;
	candidate_location: string | null;
	candidate_website_state: CandidateWebsiteHint;
	candidate_summary_json: Record<string, unknown>;
	dedupe_key: string | null;
	source_query_json: Record<string, unknown>;
	retention_class: string;
	first_seen_at: string;
	last_seen_at: string;
	expires_at: string | null;
	content_purged_at: string | null;
	resolution_status: CandidateResolutionStatus;
	resolution_confidence: number | null;
	resolution_notes_json: Record<string, unknown>;
	resolved_prospect_id: string | null;
	created_at: string;
	updated_at: string;
};

/** One observation of where a listing ranked in a provider's local search results for a campaign search unit. Retained; not provider content. */
export type LocalRankObservation = {
	id: string;
	workspace_id: string;
	campaign_id: string;
	campaign_run_id: string | null;
	candidate_id: string | null;
	prospect_id: string | null;
	provider: string;
	provider_ref: string;
	search_category: string;
	search_location: string;
	country_code: string;
	rank_position: number;
	rank_absolute: number | null;
	rating: number | null;
	review_count: number | null;
	observed_at: string;
	created_at: string;
};

/** `blocked` (migration 009): the homepage was a bot-challenge / interstitial document, so the website itself was never crawled. Terminal, and not a failure. */
export type WebsiteAuditStatus = "queued" | "running" | "completed" | "blocked" | "failed";
/** Deterministic page role. `gallery` and `blog` were added in migration 007 (audit-crawler/v3). */
export type AuditPageRole = "homepage" | "service" | "location" | "about" | "contact" | "testimonials" | "gallery" | "blog" | "other";
export type AuditDiscoveredVia = "homepage" | "sitemap" | "link";
export type AuditFindingSeverity = "info" | "low" | "medium" | "high";

/** One bounded crawl of a prospect's verified website. Evidence, not interpretation. */
export type WebsiteAuditRun = {
	id: string;
	workspace_id: string;
	prospect_id: string;
	job_id: string | null;
	requested_by: string | null;
	status: WebsiteAuditStatus;
	website_url: string;
	canonical_domain: string;
	crawler_version: string;
	rules_version: string;
	started_at: string | null;
	completed_at: string | null;
	failed_at: string | null;
	/** Set when status becomes `blocked` (migration 009). */
	blocked_at: string | null;
	pages_attempted: number;
	pages_succeeded: number;
	pages_failed: number;
	error_summary: string | null;
	site_summary_json: Record<string, unknown>;
	crawl_state_json: Record<string, unknown>;
	retention_class: string;
	created_at: string;
	updated_at: string;
};

/** Parsed deterministic evidence for one fetched URL. Never stores HTML. */
export type WebsiteAuditPage = {
	id: string;
	workspace_id: string;
	audit_run_id: string;
	prospect_id: string;
	requested_url: string;
	final_url: string | null;
	path: string | null;
	discovered_via: AuditDiscoveredVia;
	discovered_from: string | null;
	page_role: AuditPageRole;
	fetch_ok: boolean;
	fetch_error: string | null;
	http_status: number | null;
	content_type: string | null;
	redirect_count: number;
	response_ms: number | null;
	response_bytes: number | null;
	title: string | null;
	meta_description: string | null;
	h1_count: number;
	h1_text: string[];
	h2_count: number;
	canonical_url: string | null;
	meta_robots: string | null;
	noindex: boolean;
	nofollow: boolean;
	lang: string | null;
	has_viewport: boolean;
	word_count: number;
	internal_link_count: number;
	external_link_count: number;
	tel_link_count: number;
	mailto_link_count: number;
	form_count: number;
	cta_count: number;
	json_ld_count: number;
	schema_types: string[];
	has_structured_data: boolean;
	evidence_json: Record<string, unknown>;
	fetched_at: string;
	created_at: string;
};

export type WebsiteAuditFinding = {
	id: string;
	workspace_id: string;
	audit_run_id: string;
	prospect_id: string;
	page_id: string | null;
	scope: "site" | "page";
	code: string;
	severity: AuditFindingSeverity;
	evidence_json: Record<string, unknown>;
	rule_version: string;
	created_at: string;
};

export type PerformanceStrategy = "mobile" | "desktop";
export type PerformanceObservationStatus = "pending" | "succeeded" | "failed";

/** One normalized performance-provider result for one URL and strategy. Also the cursor of the audit.performance job. Never stores Lighthouse JSON. */
export type WebsitePerformanceObservation = {
	id: string;
	workspace_id: string;
	prospect_id: string;
	audit_run_id: string;
	provider: string;
	provider_version: string | null;
	strategy: PerformanceStrategy;
	page_role: string;
	requested_url: string;
	final_url: string | null;
	status: PerformanceObservationStatus;
	attempts: number;
	error_code: string | null;
	error_summary: string | null;
	performance_score: number | null;
	accessibility_score: number | null;
	best_practices_score: number | null;
	seo_score: number | null;
	fcp_ms: number | null;
	lcp_ms: number | null;
	cls: number | null;
	tbt_ms: number | null;
	speed_index_ms: number | null;
	tti_ms: number | null;
	field_data_available: boolean;
	field_scope: "url" | "origin" | null;
	field_lcp_ms: number | null;
	field_inp_ms: number | null;
	field_cls: number | null;
	field_overall_category: string | null;
	run_warnings: string[];
	observed_at: string | null;
	retention_class: string;
	created_at: string;
	updated_at: string;
};

export type AuditScoreStatus = "complete" | "provisional" | "insufficient_evidence";

/** Immutable deterministic score for one audit run under one scoring version. Reproducible from `breakdown_json`. */
export type WebsiteAuditScore = {
	id: string;
	workspace_id: string;
	prospect_id: string;
	audit_run_id: string;
	scoring_version: string;
	score_status: AuditScoreStatus;
	overall_score: number | null;
	technical_score: number | null;
	local_seo_score: number | null;
	content_structure_score: number | null;
	performance_score: number | null;
	crawl_score: number | null;
	evaluated_weight: number;
	evidence_coverage: number;
	breakdown_json: Record<string, unknown>;
	calculated_at: string;
	retention_class: string;
	created_at: string;
};

export type JobRow = {
	id: string;
	workspace_id: string;
	type: string;
	idempotency_key: string;
	payload: Record<string, unknown>;
	status: WorkflowStatus;
	attempts: number;
	max_attempts: number;
	run_after: string;
	locked_at: string | null;
	locked_by: string | null;
	last_error: string | null;
	trace_id: string;
	created_at: string;
	updated_at: string;
	finished_at: string | null;
};

export type DomainEventRow = {
	id: string;
	workspace_id: string;
	aggregate_type: string;
	aggregate_id: string;
	event_type: string;
	idempotency_key: string;
	payload: Record<string, unknown>;
	occurred_at: string;
	published_at: string | null;
	attempts: number;
};

export type ActivityEvent = {
	id: string;
	workspace_id: string;
	prospect_id: string | null;
	campaign_id: string | null;
	event_type: string;
	actor_type: string;
	actor_id: string | null;
	summary: string;
	metadata: Record<string, unknown>;
	created_at: string;
};

export type Suppression = {
	id: string;
	workspace_id: string;
	scope: "contact" | "prospect" | "domain" | "global_identity";
	email_hash: string | null;
	domain_hash: string | null;
	phone_hash: string | null;
	identity_keys: string[];
	prospect_id: string | null;
	reason: string;
	source: string;
	created_at: string;
	created_by: string | null;
};

export type ProspectQualification = {
	id: string;
	workspace_id: string;
	prospect_id: string;
	verified_by: string;
	entity_type: "limited_company" | "llp" | "scottish_partnership" | "sole_trader" | "unincorporated_partnership" | "public_body" | "unknown";
	trading_status: "active" | "inactive" | "unknown";
	established_trading: "yes" | "no" | "unknown";
	client_status: "prospect" | "active_client" | "unknown";
	service_fit: "website" | "local_seo" | "none" | "unknown";
	territory_fit: "inside" | "outside" | "unknown";
	contact_route: "phone" | "email" | "both" | "none" | "unknown";
	source_type: "operator" | "companies_house";
	source_reference: string;
	observed_on: string;
	identity_signature: string;
	created_at: string;
};

export type OpportunityScore = {
	id: string;
	workspace_id: string;
	prospect_id: string;
	qualification_id: string;
	verification_id: string;
	audit_run_id: string | null;
	audit_score_id: string | null;
	score_version: string;
	input_revision: string;
	freshness_days: number;
	total_score: number;
	commercial_strength: number;
	digital_gap: number;
	reachability: number;
	service_fit: number;
	timing: number;
	explanation_json: Record<string, unknown>;
	created_by: string;
	created_at: string;
};

export type ResearchDraft = {
	id: string;
	workspace_id: string;
	prospect_id: string;
	score_id: string;
	input_revision: string;
	input_hash: string;
	provider: "local";
	model: "mock-selector/v1";
	research_version: string;
	prompt_version: string;
	research_json: Record<string, unknown>;
	subject: string;
	body_text: string;
	claims_json: Record<string, unknown>[];
	validation_status: "pass";
	created_by: string;
	created_at: string;
};

export type DraftReview = {
	id: string;
	workspace_id: string;
	prospect_id: string;
	draft_id: string;
	decision: "approved_internal" | "rejected";
	reviewed_by: string;
	created_at: string;
};

export type SandboxMailEvent = {
	id: string;
	workspace_id: string;
	prospect_id: string;
	draft_id: string;
	event_key: string;
	kind: "first" | "follow" | "reply" | "review" | "stop";
	parent_id: string | null;
	job_id: string | null;
	actor_id: string;
	policy_version: "fixture/v1";
	intent: import("@/mail/sandbox").Intent | null;
	identity_keys: string[];
	created_at: string;
};

type SandboxEntry = {
	id: string;
	workspace_id: string;
	prospect_id: string;
	owner_id: string;
	created_at: string;
};

export type SandboxOpportunity = SandboxEntry & { draft_id: string; review_id: string };
export type SandboxMeeting = SandboxEntry & {
	opportunity_id: string;
	draft_id: string;
	review_id: string;
	start_at: string;
	minutes: 15 | 30 | 45 | 60;
	timezone: "UTC" | "Europe/London" | "Asia/Bangkok";
	brief_version: "brief/v1";
};
export type SandboxCallResult = SandboxEntry & {
	meeting_id: string;
	goal: string;
	notes: string;
	next_step: string;
	outcome: "proposal" | "won" | "lost";
};
type BoardScope = { p_workspace_id: string; p_owner_id: string; p_freshness_days: number };

type ResearchScope = {
	p_workspace_id: string;
	p_prospect_id: string;
	p_freshness_days: number;
	p_score_version: string;
	p_research_version: string;
};

type TableDefinition<Row> = {
	Row: Row;
	Insert: Partial<Row>;
	Update: Partial<Row>;
	Relationships: [];
};

export type Database = {
	public: {
		Tables: {
			workspaces: TableDefinition<Workspace>;
			workspace_users: TableDefinition<WorkspaceUser>;
			campaigns: TableDefinition<Campaign>;
			campaign_runs: TableDefinition<CampaignRun>;
			prospects: TableDefinition<Prospect>;
			prospect_source_refs: TableDefinition<ProspectSourceRef>;
			prospect_field_evidence: TableDefinition<ProspectFieldEvidence>;
			prospect_website_verifications: TableDefinition<ProspectWebsiteVerification>;
			discovery_candidates: TableDefinition<DiscoveryCandidate>;
			local_rank_observations: TableDefinition<LocalRankObservation>;
			website_audit_runs: TableDefinition<WebsiteAuditRun>;
			website_audit_pages: TableDefinition<WebsiteAuditPage>;
			website_audit_findings: TableDefinition<WebsiteAuditFinding>;
			website_performance_observations: TableDefinition<WebsitePerformanceObservation>;
			website_audit_scores: TableDefinition<WebsiteAuditScore>;
			jobs: TableDefinition<JobRow>;
			domain_events: TableDefinition<DomainEventRow>;
			activity_events: TableDefinition<ActivityEvent>;
			suppressions: TableDefinition<Suppression>;
			prospect_qualifications: TableDefinition<ProspectQualification>;
			opportunity_scores: TableDefinition<OpportunityScore>;
			prospect_research_drafts: TableDefinition<ResearchDraft>;
			sandbox_opportunities: TableDefinition<SandboxOpportunity>;
			sandbox_meetings: TableDefinition<SandboxMeeting>;
			sandbox_call_results: TableDefinition<SandboxCallResult>;
			mailbox_connections: TableDefinition<{
        workspace_id:string; owner_id:string; revision:string; state_hash:string|null;
        pending_box:string|null; expires_at:string|null; grant_box:string|null;
      }>;
      inbox_recovery: TableDefinition<{
        workspace_id:string; owner_id:string; revision:string;
        initial_cursor:import("@/mail/provider").Cursor; position_json:import("@/mail/recovery").Position;
      }>;
      owner_actions: TableDefinition<import("@/pipeline/controls").OwnerAction>;
			sandbox_mail_events: TableDefinition<SandboxMailEvent>;
			prospect_draft_reviews: TableDefinition<DraftReview>;
		};
		Views: Record<string, never>;
		Functions: {
      enqueue_run_request: {
        Args: {
          p_workspace_id: string; p_owner_id: string; p_kind: "discovery.run" | "audit.run";
          p_target_id: string; p_run_id: string; p_activity_id: string; p_trace_id: string;
          p_details: Record<string, unknown>;
        };
        Returns: { job: JobRow; deduplicated: boolean };
      };
      inbox_step: {
        Args: { p_workspace_id:string; p_owner_id:string; p_op:string; p_expected:string|null;
          p_next:import("@/mail/recovery").Position|import("@/mail/provider").Cursor|null;
          p_thread:string|null; p_message:string|null; p_intent:string|null };
        Returns: {revision:string; position:import("@/mail/recovery").Position}|{accepted:true}|null;
      };
      mailbox_transition: {
        Args: { p_workspace_id:string; p_owner_id:string; p_op:string; p_revision:string|null; p_hash:string|null; p_box:string|null };
        Returns: {revision:string; box?:string}|null;
      };
      mail_checkpoint: { Args: { p_workspace_id:string; p_owner_id:string; p_op:string; p_cursor:import("@/mail/provider").Cursor; p_next:import("@/mail/provider").Cursor|null; p_thread:string|null; p_message:string|null; p_intent:string|null }; Returns:string };
      owner_operations: { Args: BoardScope; Returns: Record<string, unknown> | null };
      owner_health: { Args: Omit<BoardScope, "p_freshness_days">; Returns: Record<string, unknown> | null };
      release_score_retry: { Args: Omit<BoardScope, "p_freshness_days"> & {
        p_job: string; p_attempt: number; p_due: string;
      }; Returns: string };
      owner_metrics: { Args: { p_workspace_id:string; p_owner_id:string }; Returns:Record<string,unknown>|null };
			record_owner_action: {
        Args: BoardScope & {p_kind:string; p_anchor:string|null; p_values:Record<string,string>}; Returns:string;
      };
      sandbox_sales_board: { Args: BoardScope; Returns: Record<string, unknown> | null };
      sandbox_board: { Args: BoardScope; Returns: Record<string, unknown> | null };
			sandbox_interest: {
				Args: { p_workspace_id: string; p_prospect_id: string; p_freshness_days: number };
				Returns: Record<string, unknown> | null;
			};
			record_sandbox_pipeline: {
				Args: BoardScope & {
					p_prospect_id: string; p_review_id: string; p_draft_id: string; p_kind: string; p_values: Record<string, string>;
				};
				Returns: string;
			};
			record_sandbox_mail: {
				Args: {
					p_workspace_id: string; p_prospect_id: string; p_owner_id: string; p_draft_id: string;
					p_kind: string; p_parent_id: string | null; p_fixture: string | null; p_intent: string | null; p_freshness_days: number;
				};
				Returns: string;
			};
			research_snapshot: {
				Args: ResearchScope;
				Returns: { snapshot: Record<string, unknown> }[];
			};
			record_research: {
				Args: ResearchScope & { p_owner_id: string; p_revision: string; p_draft_id: string; p_operation: string; p_values: Record<string, unknown> };
				Returns: string;
			};
			qualification_snapshot: {
				Args: { p_workspace_id: string; p_prospect_id?: string; p_after?: string; p_freshness_days?: number; p_score_version?: string };
				Returns: { snapshot: Record<string, unknown> }[];
			};
			record_email_verification: {
				Args: { p_workspace_id: string; p_prospect_id: string; p_owner_id: string; p_revision: string; p_entry_id: string; p_email: string; p_values: Record<string, unknown>; p_freshness_days: number };
				Returns: string;
			};
			record_qualification: {
				Args: { p_workspace_id: string; p_prospect_id: string; p_owner_id: string; p_revision: string; p_operation: string; p_entry_id: string; p_values: Record<string, unknown> };
				Returns: string;
			};
			is_active_owner_session: {
				Args: { p_user_id: string; p_workspace_id: string; p_session_id: string };
				Returns: boolean;
			};
			pending_performance_recoveries: {
				Args: { p_scoring_version: string; p_limit?: number };
				Returns: { workspace_id: string; job_id: string }[];
			};
			claim_jobs: {
				Args: { p_worker_id: string; p_limit?: number; p_stale_after?: string };
				Returns: JobRow[];
			};
			purge_expired_discovery_content: {
				Args: Record<string, never>;
				Returns: number;
			};
		};
		Enums: Record<string, never>;
		CompositeTypes: Record<string, never>;
	};
};
