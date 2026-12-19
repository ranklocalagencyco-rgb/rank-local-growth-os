-- 014_mail_sandbox.sql. Disposable databases only. All fixtures roll back.
begin;
do $$
declare
  fn text := 'public.record_sandbox_mail(uuid,uuid,uuid,uuid,text,uuid,text,text,integer)';
begin
  if has_function_privilege('anon',fn,'EXECUTE') or has_function_privilege('authenticated',fn,'EXECUTE')
    or not has_function_privilege('service_role',fn,'EXECUTE')
    or not (select relrowsecurity from pg_class where oid='public.sandbox_mail_events'::regclass)
    or has_table_privilege('anon','sandbox_mail_events','SELECT, INSERT, UPDATE, DELETE')
    or has_table_privilege('authenticated','sandbox_mail_events','SELECT, INSERT, UPDATE, DELETE')
    or has_table_privilege('service_role','sandbox_mail_events','UPDATE, DELETE, TRUNCATE')
    then raise exception 'Sandbox grants'; end if;
end
$$;
insert into public.workspaces (id,slug,name) values
 ('aaaa1111-1111-4111-8111-111111111111','sandbox-mail-a','Synthetic A'),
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
  draft_ref constant uuid := gen_random_uuid();
  first_id uuid;
  reply_id uuid;
  candidate jsonb;
  rev text;
  old_revision text;
  item jsonb;
  facts jsonb := jsonb_build_object('entityType','limited_company','tradingStatus','active','establishedTrading','yes','clientStatus','prospect',
    'serviceFit','website','territoryFit','inside','contactRoute','both','sourceType','operator','sourceReference','TEST-01',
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
    rev,draft_ref,'generate',candidate) <> 'blocked' then raise exception 'Non-owner draft'; end if;
  if public.record_research(w,p,owner_id,90,'opportunity-score/v1','research/v1',rev,draft_ref,'generate',candidate) <> 'saved'
    then raise exception 'Generation'; end if;
  if public.record_research(w,p,owner_id,90,'opportunity-score/v1','research/v1',rev,draft_ref,'generate',candidate) <> 'unchanged'
    then raise exception 'Generation replay'; end if;
  if public.record_research(w,p,owner_id,30,'opportunity-score/v1','research/v1',rev,draft_ref,'approve',candidate) <> 'stale'
    then raise exception 'Changed policy'; end if;
  if public.record_research(w,p,owner_id,90,'opportunity-score/v1','research/v1',rev,draft_ref,'approve',
    candidate || '{"body_text":"Unsupported copy"}') <> 'stale' then raise exception 'Tampered decision'; end if;
  if public.record_research(w,p,owner_id,90,'opportunity-score/v1','research/v1',rev,gen_random_uuid(),'approve',candidate) <> 'stale'
    then raise exception 'Different draft'; end if;
  if public.record_sandbox_mail(w,p,owner_id,draft_ref,'first',null,null,null,90) <> 'blocked'
    then raise exception 'Pending review permitted'; end if;
  if public.record_research(w,p,owner_id,90,'opportunity-score/v1','research/v1',rev,draft_ref,'approve',candidate) <> 'saved'
    then raise exception 'Unexpected write outcome'; end if;
  if exists(select from public.sandbox_mail_events where workspace_id=w)
    or exists(select from public.jobs where workspace_id=w) then raise exception 'Approval isolation'; end if;
  if public.record_sandbox_mail(w,p,'dddd4444-4444-4444-8444-444444444444',draft_ref,'first',null,null,null,90) <> 'blocked'
    or public.record_sandbox_mail(w,'eeee6666-6666-4666-8666-666666666666',owner_id,draft_ref,'first',null,null,null,90) <> 'blocked'
    or public.record_sandbox_mail(w,p,owner_id,draft_ref,'first',null,null,null,30) <> 'blocked'
    or public.record_sandbox_mail(w,p,owner_id,draft_ref,'follow',gen_random_uuid(),null,null,90) <> 'blocked'
    then raise exception 'Scope, policy or parent bypass'; end if;
  begin
    insert into public.suppressions(workspace_id,scope,email_hash,reason)
      values(w,'contact',public.qualification_hash('owner@example.invalid'),'opt_out');
    if public.record_sandbox_mail(w,p,owner_id,draft_ref,'first',null,null,null,90) <> 'blocked'
      then raise exception 'Late suppression bypass'; end if;
    raise sqlstate 'ZX001';
  exception when sqlstate 'ZX001' then null; end;
  if public.record_sandbox_mail(w,p,owner_id,draft_ref,'first',null,null,null,90) <> 'saved'
    then raise exception 'First touch'; end if;
  select id into strict first_id from public.sandbox_mail_events where workspace_id=w and kind='first';
  if public.record_sandbox_mail(w,p,owner_id,draft_ref,'first',null,null,null,90) <> 'unchanged'
    or public.record_sandbox_mail(w,p,owner_id,draft_ref,'reply',first_id,'remove','positive',90) <> 'blocked'
    or public.record_sandbox_mail(w,p,owner_id,gen_random_uuid(),'reply',first_id,'interested','positive',90) <> 'blocked'
    then raise exception 'Retry, forged intent or bad thread'; end if;
  begin
    perform public.record_sandbox_mail(w,p,owner_id,draft_ref,'reply',first_id,'away','system',90);
    if public.record_sandbox_mail(w,p,owner_id,draft_ref,'follow',first_id,null,null,90) <> 'saved'
      or public.record_sandbox_mail(w,p,owner_id,draft_ref,'follow',first_id,null,null,90) <> 'unchanged'
      then raise exception 'Manual follow-up or replay'; end if;
    raise sqlstate 'ZX001';
  exception when sqlstate 'ZX001' then null; end;
  begin
    if public.record_sandbox_mail(w,p,owner_id,draft_ref,'reply',first_id,'failed','bounce',90) <> 'saved'
      or public.record_sandbox_mail(w,p,owner_id,draft_ref,'follow',first_id,null,null,90) <> 'stopped'
      then raise exception 'Bounce stop'; end if;
    raise sqlstate 'ZX001';
  exception when sqlstate 'ZX001' then null; end;
  if public.record_sandbox_mail(w,p,owner_id,draft_ref,'reply',first_id,'interested','positive',90) <> 'saved'
    or public.record_sandbox_mail(w,p,owner_id,draft_ref,'reply',first_id,'interested','positive',90) <> 'unchanged'
    or public.record_sandbox_mail(w,p,owner_id,draft_ref,'follow',first_id,null,null,90) <> 'stopped'
    then raise exception 'Reply or immediate stop'; end if;
  select id into strict reply_id from public.sandbox_mail_events where workspace_id=w and kind='reply';
  if public.record_sandbox_mail(w,p,owner_id,draft_ref,'review',reply_id,null,'question',90) <> 'saved'
    or public.record_sandbox_mail(w,p,owner_id,draft_ref,'review',reply_id,null,'question',90) <> 'unchanged'
    then raise exception 'Unexpected write outcome'; end if;
  if not exists(select from public.activity_events where workspace_id=w and actor_id=owner_id
      and metadata->>'previousIntent'='positive' and metadata->>'intent'='question')
    or public.record_sandbox_mail(w,p,owner_id,draft_ref,'follow',first_id,null,null,90) <> 'stopped'
    then raise exception 'Correction trail'; end if;
  begin
    if public.record_sandbox_mail(w,p,owner_id,draft_ref,'review',reply_id,null,'unsubscribe',90) <> 'saved'
      or public.record_sandbox_mail(w,p,owner_id,draft_ref,'review',reply_id,null,'unsubscribe',90) <> 'unchanged'
      or public.record_sandbox_mail(w,p,owner_id,draft_ref,'review',reply_id,null,'positive',90) <> 'blocked'
      then raise exception 'Stale-tab correction lost or reversed'; end if;
    if (select count(*) from public.suppressions where workspace_id=w) <> 1 then raise exception 'Lost opt-out'; end if;
    raise sqlstate 'ZX001';
  exception when sqlstate 'ZX001' then null; end;
  update public.prospects set primary_email='changed@example.invalid' where id=p;
  if public.record_sandbox_mail(w,p,owner_id,draft_ref,'reply',first_id,'remove','unsubscribe',90) <> 'saved'
    or public.record_sandbox_mail(w,p,owner_id,draft_ref,'reply',first_id,'remove','unsubscribe',90) <> 'unchanged'
    then raise exception 'Unexpected write outcome'; end if;
  if (select count(*) from public.suppressions where workspace_id=w and public.qualification_hash('owner@example.invalid')=any(identity_keys)) <> 1
    or (select count(*) from public.sandbox_mail_events where workspace_id=w) <> 4
    or (select count(*) from public.jobs where workspace_id=w and status='completed') <> 1
    or exists(select from public.jobs where workspace_id=w and status<>'completed')
    then raise exception 'Opt-out, replay or job receipt'; end if;
  insert into public.prospects(workspace_id,display_name,normalized_name,primary_email)
    values(w,'Reimport','reimport','OWNER@EXAMPLE.INVALID') returning id into reply_id;
  if (select snapshot->>'suppressed' from public.qualification_snapshot(w,reply_id)) is distinct from 'true'
    then raise exception 'Suppression did not propagate'; end if;
end
$$;
reset role;
rollback;
