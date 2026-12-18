-- 013_research_drafts.sql. Disposable databases only. Roll back all fixtures.
begin;
do $$
declare tab text;
begin
  foreach tab in array array['public.prospect_research_drafts','public.prospect_draft_reviews'] loop
    if not (select relrowsecurity from pg_class where oid = tab::regclass)
       or has_table_privilege('anon',tab,'SELECT, INSERT, UPDATE, DELETE')
       or has_table_privilege('authenticated',tab,'SELECT, INSERT, UPDATE, DELETE')
       or has_table_privilege('service_role',tab,'UPDATE, DELETE, TRUNCATE, TRIGGER')
       or not has_table_privilege('service_role',tab,'SELECT')
       or not has_table_privilege('service_role',tab,'INSERT') then
      raise exception 'Check append-only grants for %', tab;
    end if;
  end loop;
  foreach tab in array array['public.research_snapshot(uuid,uuid,integer,text,text)','public.record_research(uuid,uuid,uuid,integer,text,text,text,uuid,text,jsonb)'] loop
    if has_function_privilege('anon',tab,'EXECUTE') or has_function_privilege('authenticated',tab,'EXECUTE')
       or not has_function_privilege('service_role',tab,'EXECUTE') then raise exception 'Unexpected RPC grant'; end if;
  end loop;
end
$$;
insert into public.workspaces (id,slug,name) values
 ('aaaa1111-1111-4111-8111-111111111111','research-test-a','Synthetic A'),
 ('bbbb2222-2222-4222-8222-222222222222','research-test-b','Synthetic B');
insert into public.workspace_users (workspace_id,user_id,role) values
 ('aaaa1111-1111-4111-8111-111111111111','cccc3333-3333-4333-8333-333333333333','owner'),
 ('aaaa1111-1111-4111-8111-111111111111','dddd4444-4444-4444-8444-444444444444','analyst');
insert into public.prospects (id,workspace_id,display_name,normalized_name,primary_phone,primary_email,website_state,website_verified_at) values
 ('eeee5555-5555-4555-8555-555555555555','aaaa1111-1111-4111-8111-111111111111','Example','example','01632 960101',' Owner@Example.invalid ','verified_no_website',now()),
 ('eeee6666-6666-4666-8666-666666666666','bbbb2222-2222-4222-8222-222222222222','Other','other','+441632960101','owner@example.invalid','verified_no_website',now());
insert into public.prospect_website_verifications (workspace_id,prospect_id,state,confidence,verifier_version,verified_at)
 values ('aaaa1111-1111-4111-8111-111111111111','eeee5555-5555-4555-8555-555555555555','verified_no_website',0.95,'v2',now());
insert into public.suppressions (workspace_id,scope,email_hash,reason)
 values ('bbbb2222-2222-4222-8222-222222222222','contact',public.qualification_hash('owner@example.invalid'),'opt_out');

-- The stubs use auth.uid() for workspace membership. Real Supabase service_role also has BYPASSRLS.
set local request.jwt.claim.sub = 'cccc3333-3333-4333-8333-333333333333';
set local role service_role;
do $$
declare
  w constant uuid := 'aaaa1111-1111-4111-8111-111111111111';
  p constant uuid := 'eeee5555-5555-4555-8555-555555555555';
  owner_id constant uuid := 'cccc3333-3333-4333-8333-333333333333';
  draft_id constant uuid := gen_random_uuid();
  candidate jsonb;
  rev text;
  old_revision text;
  item jsonb;
  facts jsonb := jsonb_build_object('entityType','limited_company','tradingStatus','active','establishedTrading','yes','clientStatus','prospect',
    'serviceFit','website','territoryFit','inside','contactRoute','phone','sourceType','operator','sourceReference','TEST-01',
    'observedOn',(now() at time zone 'UTC')::date);
  score jsonb := '{"version":"opportunity-score/v1","freshnessDays":90,"total":93,
    "components":{"commercial_strength":25,"digital_gap":35,"reachability":8,"service_fit":15,"timing":10},
    "contributions":[{},{},{},{},{}]}'::jsonb;
begin
  select snapshot into strict item from public.qualification_snapshot(w,p);
  if public.record_qualification(w,p,owner_id,item->>'revision','verify',gen_random_uuid(),facts) <> 'saved'
    then raise exception 'Owner verification'; end if;
  select snapshot into strict item from public.qualification_snapshot(w,p);
  old_revision := item->>'revision';
  if public.record_qualification(w,p,owner_id,old_revision,'score',gen_random_uuid(),score) <> 'saved'
    or public.record_qualification(w,p,owner_id,old_revision,'score',gen_random_uuid(),score || '{"freshnessDays":30}') <> 'saved'
    then raise exception 'Owner scoring'; end if;
  if exists(select 1 from public.research_snapshot(w,'eeee6666-6666-4666-8666-666666666666',90,'opportunity-score/v1','research/v1'))
    then raise exception 'Cross-workspace leak'; end if;
  select snapshot into strict item from public.research_snapshot(w,p,90,'opportunity-score/v1','research/v1');
  rev := item->>'revision';
  if item->>'draft' is not null or item->>'review' is not null or item->>'previous' <> 'false'
    then raise exception 'Initial draft state'; end if;
  -- Test the database contract only. The application separately validates complete generated copy and evidence.
  candidate := jsonb_build_object('input_revision',rev,'input_hash',repeat('a',64),
    'score_id',item #>> '{qualification,score,id}','provider','local','model','mock-selector/v1',
    'research_version','research/v1','prompt_version','first-touch/v1','validation_status','pass',
    'research_json','{"offer":"first_website"}'::jsonb,'subject','A simple website outline',
    'body_text','Synthetic draft','claims_json','[{"text":"Synthetic draft"}]'::jsonb);
  if public.record_research(w,p,'dddd4444-4444-4444-8444-444444444444',90,'opportunity-score/v1','research/v1',
    rev,draft_id,'generate',candidate) <> 'blocked' then raise exception 'Non-owner draft'; end if;
  if public.record_research(w,p,owner_id,90,'opportunity-score/v1','research/v1',rev,draft_id,'generate',candidate) <> 'saved'
    then raise exception 'Generation'; end if;
  if public.record_research(w,p,owner_id,90,'opportunity-score/v1','research/v1',rev,draft_id,'generate',candidate) <> 'unchanged'
    then raise exception 'Generation replay'; end if;
  if public.record_research(w,p,owner_id,30,'opportunity-score/v1','research/v1',rev,draft_id,'approve',candidate) <> 'stale'
    then raise exception 'Changed policy'; end if;
  if public.record_research(w,p,owner_id,90,'opportunity-score/v1','research/v1',rev,draft_id,'approve',
    candidate || '{"body_text":"Unsupported copy"}') <> 'stale' then raise exception 'Tampered decision'; end if;
  if public.record_research(w,p,owner_id,90,'opportunity-score/v1','research/v1',rev,gen_random_uuid(),'approve',candidate) <> 'stale'
    then raise exception 'Different draft'; end if;
  if public.record_research(w,p,owner_id,90,'opportunity-score/v1','research/v1',rev,draft_id,'reject',candidate) <> 'saved'
    then raise exception 'Rejection'; end if;
  if public.record_research(w,p,owner_id,90,'opportunity-score/v1','research/v1',rev,draft_id,'approve',candidate) <> 'closed'
    then raise exception 'Second review'; end if;
  select snapshot into strict item from public.research_snapshot(w,p,30,'opportunity-score/v1','research/v1');
  if item->>'draft' is not null or item #>> '{review,decision}' is distinct from 'rejected' or item->>'previous' <> 'true'
    then raise exception 'Previous review was lost'; end if;
  if public.record_research(w,p,owner_id,30,'opportunity-score/v1','research/v1',item->>'revision',gen_random_uuid(),'generate',
    candidate || jsonb_build_object('score_id',item #>> '{qualification,score,id}','input_revision',item->>'revision')) <> 'closed'
    then raise exception 'Repeat first touch'; end if;
  if (select count(*) from public.prospect_research_drafts where workspace_id=w and prospect_id=p) <> 1
    or (select count(*) from public.prospect_draft_reviews where workspace_id=w and prospect_id=p) <> 1
    or (select count(*) from public.activity_events where workspace_id=w and prospect_id=p and event_type like 'prospect.draft_%') <> 2
    or (select pipeline_stage from public.prospects where id=p) <> 'new'
    then raise exception 'Unexpected write or status'; end if;
  if public.record_qualification(w,p,owner_id,old_revision,'suppress',gen_random_uuid(),'{"reason":"opt_out"}') <> 'saved'
    then raise exception 'Suppression'; end if;
  select snapshot into strict item from public.research_snapshot(w,p,90,'opportunity-score/v1','research/v1');
  if item->>'draft' is not null or item #>> '{qualification,suppressed}' is distinct from 'true'
    then raise exception 'Suppressed draft exposed'; end if;
  if public.record_research(w,p,owner_id,90,'opportunity-score/v1','research/v1',rev,draft_id,'approve',candidate) <> 'stale'
    then raise exception 'Suppression bypass'; end if;
end
$$;
reset role;
rollback;
