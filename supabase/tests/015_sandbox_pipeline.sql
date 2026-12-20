-- 015_sandbox_pipeline.sql. Rollback-only assertions for a disposable database.
begin;
do $$
declare
  t text;
  fn text;
begin
  foreach t in array array['sandbox_opportunities','sandbox_meetings','sandbox_call_results'] loop
    if not (select relrowsecurity from pg_class where oid=t::regclass)
      or has_table_privilege('anon',t,'SELECT,INSERT,UPDATE,DELETE')
      or has_table_privilege('authenticated',t,'SELECT,INSERT,UPDATE,DELETE')
      or has_table_privilege('service_role',t,'UPDATE,DELETE,TRUNCATE')
      then raise exception 'Pipeline grants %',t; end if;
  end loop;
  foreach fn in array array['public.sandbox_interest(uuid,uuid,integer)','public.sandbox_board(uuid,uuid,integer)',
    'public.record_sandbox_pipeline(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb)'] loop
    if has_function_privilege('anon',fn,'EXECUTE') or has_function_privilege('authenticated',fn,'EXECUTE')
      or not has_function_privilege('service_role',fn,'EXECUTE') then raise exception 'Routine permissions %',fn; end if;
  end loop;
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
  decision uuid;
  newer uuid;
  sample text;
  booking jsonb := '{"start":"2026-07-01T10:30","zone":"Europe/London","minutes":"30"}'::jsonb;
  summary jsonb := '{"goal":"Calls","notes":"Check service area","next":"Review scope","outcome":"won"}'::jsonb;
  board jsonb;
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
  if public.record_research(w,p,owner_id,90,'opportunity-score/v1','research/v1',rev,draft_ref,'generate',candidate) <> 'saved'
    or public.record_research(w,p,owner_id,90,'opportunity-score/v1','research/v1',rev,draft_ref,'approve',candidate) <> 'saved'
    then raise exception 'Fixture preparation'; end if;
  perform public.record_sandbox_mail(w,p,owner_id,draft_ref,'first',null,null,null,90);
  select id into strict first_id from public.sandbox_mail_events where workspace_id=w and kind='first';
  foreach sample in array array['away','decline','timing'] loop
    begin
      perform public.record_sandbox_mail(w,p,owner_id,draft_ref,'reply',first_id,sample,
        case sample when 'away' then 'system' when 'decline' then 'negative' else 'later' end,90);
      select id into strict reply_id from public.sandbox_mail_events where workspace_id=w and kind='reply';
      perform public.record_sandbox_mail(w,p,owner_id,draft_ref,'review',reply_id,null,'positive',90);
      if public.sandbox_board(w,owner_id,90) #>> '{metrics,positive}' is distinct from '0'
        or public.sandbox_interest(w,p,90) is not null then raise exception 'Invalid positive %',sample; end if;
      raise sqlstate 'ZX001';
    exception when sqlstate 'ZX001' then null; end;
  end loop;
  perform public.record_sandbox_mail(w,p,owner_id,draft_ref,'reply',first_id,'interested','positive',90);
  select id into strict reply_id from public.sandbox_mail_events where workspace_id=w and kind='reply';
  if public.record_sandbox_pipeline(w,p,owner_id,reply_id,draft_ref,90,'open','{}') <> 'blocked'
    or public.sandbox_board(w,'dddd4444-4444-4444-8444-444444444444',90) is not null
    or public.sandbox_board('bbbb2222-2222-4222-8222-222222222222',owner_id,90) is not null
    then raise exception 'Unreviewed reply or foreign board'; end if;
  perform public.record_sandbox_mail(w,p,owner_id,draft_ref,'review',reply_id,null,'positive',90);
  select id into strict decision from public.sandbox_mail_events where workspace_id=w and kind='review';
  if public.record_sandbox_pipeline(w,p,owner_id,decision,draft_ref,90,'meet',booking) <> 'blocked'
    or public.record_sandbox_pipeline(w,p,owner_id,reply_id,draft_ref,90,'open','{}') <> 'blocked'
    or public.record_sandbox_pipeline(w,p,owner_id,decision,draft_ref,30,'open','{}') <> 'blocked'
    or public.record_sandbox_pipeline(w,p,owner_id,decision,gen_random_uuid(),90,'open','{}') <> 'blocked'
    or public.record_sandbox_pipeline(w,p,'dddd4444-4444-4444-8444-444444444444',decision,draft_ref,90,'open','{}') <> 'blocked'
    then raise exception 'Skipped step, forged ID, wrong policy or analyst'; end if;
  if public.record_sandbox_pipeline(w,p,owner_id,decision,draft_ref,90,'open','{}') <> 'saved'
    or public.record_sandbox_pipeline(w,p,owner_id,decision,draft_ref,90,'open','{}') <> 'unchanged'
    then raise exception 'Opportunity replay'; end if;
  begin
    perform public.record_sandbox_mail(w,p,owner_id,draft_ref,'reply',first_id,'details','question',90);
    select id into strict newer from public.sandbox_mail_events where workspace_id=w and event_key='reply:details';
    if public.sandbox_interest(w,p,90) is not null then raise exception 'Unreviewed newer reply'; end if;
    perform public.record_sandbox_mail(w,p,owner_id,draft_ref,'review',newer,null,'positive',90);
    select id into strict newer from public.sandbox_mail_events where workspace_id=w and parent_id=newer;
    if public.record_sandbox_pipeline(w,p,owner_id,decision,draft_ref,90,'meet',booking) <> 'blocked'
      then raise exception 'Old review permitted'; end if;
    if public.record_sandbox_pipeline(w,p,owner_id,newer,draft_ref,90,'meet',booking) <> 'saved'
      then raise exception 'Latest review rejected'; end if;
    if public.sandbox_board(w,owner_id,90) #>> '{metrics,positive}' is distinct from '1'
      or not exists(select from public.sandbox_opportunities where workspace_id=w and review_id=decision)
      or not exists(select from public.sandbox_meetings where workspace_id=w and review_id=newer)
      then raise exception 'Latest review, frozen history or duplicate person'; end if;
    raise sqlstate 'ZX001';
  exception when sqlstate 'ZX001' then null; end;
  begin
    perform public.record_sandbox_mail(w,p,owner_id,draft_ref,'reply',first_id,'decline','negative',90);
    if public.record_sandbox_pipeline(w,p,owner_id,decision,draft_ref,90,'meet',booking) <> 'blocked'
      then raise exception 'Ignored latest reply'; end if;
    raise sqlstate 'ZX001';
  exception when sqlstate 'ZX001' then null; end;
  begin
    insert into public.suppressions(workspace_id,scope,email_hash,reason)
      values(w,'contact',public.qualification_hash('owner@example.invalid'),'opt_out');
    if public.record_sandbox_pipeline(w,p,owner_id,decision,draft_ref,90,'meet',booking) <> 'blocked'
      then raise exception 'Ignored matching suppression'; end if;
    raise sqlstate 'ZX001';
  exception when sqlstate 'ZX001' then null; end;
  if public.record_sandbox_pipeline(w,p,owner_id,decision,draft_ref,90,'meet',booking || '{"start":"2026-03-29T01:30"}') <> 'time'
    or public.record_sandbox_pipeline(w,p,owner_id,decision,draft_ref,90,'meet',booking || '{"start":"2026-10-25T01:30"}') <> 'time'
    or public.record_sandbox_pipeline(w,p,owner_id,decision,draft_ref,90,'meet',booking || '{"start":"2026-02-30T12:00"}') <> 'blocked'
    or public.record_sandbox_pipeline(w,p,owner_id,decision,draft_ref,90,'meet',booking || '{"minutes":"10"}') <> 'blocked'
    then raise exception 'Invalid booking'; end if;
  begin
    perform public.record_sandbox_pipeline(w,p,owner_id,decision,draft_ref,90,'meet',booking || '{"start":"2099-07-01T10:30"}');
    if public.record_sandbox_pipeline(w,p,owner_id,decision,draft_ref,90,'result',summary) <> 'future'
      then raise exception 'Premature result'; end if;
    raise sqlstate 'ZX001';
  exception when sqlstate 'ZX001' then null; end;
  if public.record_sandbox_pipeline(w,p,owner_id,decision,draft_ref,90,'meet',booking) <> 'saved'
    or public.record_sandbox_pipeline(w,p,owner_id,decision,draft_ref,90,'meet',booking) <> 'unchanged'
    or public.record_sandbox_pipeline(w,p,owner_id,decision,draft_ref,90,'meet',booking || '{"minutes":"45"}') <> 'conflict'
    then raise exception 'Meeting replay'; end if;
  select summary || jsonb_build_object('meeting',id) into strict summary from public.sandbox_meetings
    where workspace_id=w and start_at='2026-07-01T09:30Z' and brief_version='brief/v1';
  if public.record_sandbox_pipeline(w,p,owner_id,decision,draft_ref,90,'result',summary || '{"notes":" "}') <> 'blocked'
    or public.record_sandbox_pipeline(w,p,owner_id,decision,draft_ref,90,'result',summary) <> 'saved'
    or public.record_sandbox_pipeline(w,p,owner_id,decision,draft_ref,90,'result',summary) <> 'unchanged'
    or public.record_sandbox_pipeline(w,p,owner_id,decision,draft_ref,90,'result',summary || '{"outcome":"lost"}') <> 'conflict'
    then raise exception 'Call result replay'; end if;
  board := public.sandbox_board(w,owner_id,90);
  if board #>> '{cards,0,goal}' is distinct from 'Calls'
    or not (board->'metrics' @> '{"sent":1,"replied":1,"positive":1,"opened":1,"meetings":1,"won":1,"lost":0}'::jsonb)
    or (select count(*) from public.activity_events where workspace_id=w and event_type like 'sandbox.pipeline.%') <> 3
    or (select count(*) from public.jobs where workspace_id=w) <> 1 then raise exception 'Counts or duplicate event'; end if;
  perform public.record_sandbox_mail(w,p,owner_id,draft_ref,'review',reply_id,null,'unsubscribe',90);
  board := public.sandbox_board(w,owner_id,90);
  if board #> '{cards,0}' is distinct from jsonb_build_object('prospect_id',p)
    or board #>> '{metrics,won}' is distinct from '1'
    or public.record_sandbox_pipeline(w,p,owner_id,decision,draft_ref,90,'result',summary) <> 'blocked'
    then raise exception 'Late opt-out or historical counts'; end if;
end
$$;
reset role;
rollback;
