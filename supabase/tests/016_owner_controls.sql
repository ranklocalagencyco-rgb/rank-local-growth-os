-- 016_owner_controls.sql. Disposable fixture, never retained.
begin;
do $$
begin
 if has_table_privilege('anon','public.owner_actions','select,insert,update,delete')
  or has_table_privilege('authenticated','public.owner_actions','select,insert,update,delete')
  or has_table_privilege('service_role','public.owner_actions','update,delete') then raise exception 'Excess privileges'; end if;
end $$;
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
  last_action uuid;
  booking jsonb := '{"start":"2026-07-01T10:30","zone":"Europe/London","minutes":"30"}'::jsonb;
  summary jsonb := '{"goal":"Calls","notes":"Check service area","next":"Review scope","outcome":"won"}'::jsonb;
  answer jsonb:='{"body":"Edited","model":"reply-selector/v1","original":"Test"}';
  handoff jsonb:='{"budget":"","decision":"Owner","timing":"","transcript":"","due":"2027-02-03"}';
  first_id uuid;
  touch text;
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
  -- Test migration 020 with only the recovery row. A sync_hold would also
  -- trip the older 016 trigger and could hide a missing recovery_touch guard.
  foreach touch in array array['first','follow'] loop
    begin
      insert into public.inbox_recovery(workspace_id,owner_id,initial_cursor,position_json)
        values(w,owner_id,'{"since":"1"}','{"phase":"review","history":"2"}');
      if public.owner_health(w,owner_id)->>'held' is distinct from 'true'
        or exists(select from public.owner_actions where workspace_id=w and kind in ('sync_hold','sync_cursor'))
        then raise exception 'Expected recovery alone to hold %',touch; end if;
      begin
        perform public.record_sandbox_mail(w,p,owner_id,draft_ref,touch,first_id,null,null,90);
        raise exception 'Missing recovery veto for %',touch;
      exception when sqlstate 'P7014' then null; end;
      raise sqlstate 'ZX001';
    exception when sqlstate 'ZX001' then null; end;

    -- The same request must succeed without recovery. Retain just the first
    -- receipt for the follow-up and the campaign checks below.
    begin
      if public.record_sandbox_mail(w,p,owner_id,draft_ref,touch,first_id,null,null,90) is distinct from 'saved'
        then raise exception 'Unheld % should succeed',touch; end if;
      if touch='follow' then raise sqlstate 'ZX001'; end if;
      select id into strict first_id from public.sandbox_mail_events where workspace_id=w and kind='first';
    exception when sqlstate 'ZX001' then null; end;
  end loop;
  begin
    insert into public.campaigns(workspace_id,name,daily_send_cap,status) values(w,'Local test',1,'active') returning id into last_action;
    insert into public.discovery_candidates(workspace_id,campaign_id,provider,provider_ref,resolved_prospect_id)
      values(w,last_action,'fixture','one',p);
    begin
      perform public.record_sandbox_mail(w,p,owner_id,draft_ref,'follow',first_id,null,null,90);
      raise exception 'Daily limit bypass';
    exception when sqlstate 'P7012' then null; end;
    update public.campaigns set status='paused' where id=last_action;
    begin
      perform public.record_sandbox_mail(w,p,owner_id,draft_ref,'follow',first_id,null,null,90);
      raise exception 'Inactive campaign bypass';
    exception when sqlstate 'P7013' then null; end;
    raise sqlstate 'ZX001';
  exception when sqlstate 'ZX001' then null; end;
  begin
    if public.mail_checkpoint(w,owner_id,'hold','{"since":"12"}',null,null,null,null)<>'saved'
      or public.mail_checkpoint(w,owner_id,'hold','{"since":"13"}',null,null,null,null)<>'conflict'
      then raise exception 'Cursor claim'; end if;
    begin
      perform public.record_sandbox_mail(w,p,owner_id,draft_ref,'follow',first_id,null,null,90);
      raise exception 'Incomplete sync bypass';
    exception when sqlstate 'P7014' then null; end;
    if public.mail_checkpoint(w,owner_id,'ingest','{"since":"12"}',null,draft_ref,'msg1','unsubscribe')<>'saved'
      or public.mail_checkpoint(w,owner_id,'ingest','{"since":"12"}',null,draft_ref,'msg1','unsubscribe')<>'unchanged'
      or public.mail_checkpoint(w,owner_id,'ingest','{"since":"12"}',null,draft_ref,'msg1','positive')<>'conflict'
      or public.mail_checkpoint(w,owner_id,'advance','{"since":"12"}','{"since":"10"}',null,null,null)<>'blocked'
      or public.mail_checkpoint(w,owner_id,'advance','{"since":"12"}','{"since":"13"}',null,null,null)<>'saved'
      then raise exception 'Cursor advance'; end if;
    if (select count(*) from public.suppressions where workspace_id=w)<>1 then raise exception 'Duplicate objection'; end if;
    raise sqlstate 'ZX001';
  exception when sqlstate 'ZX001' then null; end;
  if public.record_owner_action(w,'dddd4444-4444-4444-8444-444444444444',90,'pause',null,'{}')<>'blocked'
   or public.owner_metrics(w,'dddd4444-4444-4444-8444-444444444444') is not null
   or public.record_owner_action('bbbb2222-2222-4222-8222-222222222222',owner_id,90,'plan',first_id,'{"days":"3"}')<>'blocked'
   then raise exception 'Scope'; end if;
  if public.record_owner_action(w,owner_id,90,'pause',null,'{}')<>'saved' then raise exception 'Pause'; end if;
  begin
    perform public.record_sandbox_mail(w,p,owner_id,draft_ref,'follow',first_id,null,null,90);
    raise exception 'Pause bypass';
  exception when sqlstate 'P7010' then null; end;
  select id into strict last_action from public.owner_actions where workspace_id=w and kind='pause';
  if public.record_owner_action(w,owner_id,90,'resume',null,'{}')<>'conflict'
    or public.record_owner_action(w,owner_id,90,'resume',last_action,'{}')<>'saved' then raise exception 'Stale resume'; end if;
  if public.record_owner_action(w,owner_id,90,'plan',first_id,'{"days":"3"}')<>'saved'
    or public.record_owner_action(w,owner_id,90,'plan',first_id,'{"days":"3"}')<>'unchanged'
    or public.record_owner_action(w,owner_id,90,'plan',first_id,'{"days":"4"}')<>'conflict'
    then raise exception 'Plan replay'; end if;
  if exists(select from public.owner_actions where kind='plan' and
    (extract(isodow from due_at at time zone 'Europe/London')>5 or (due_at at time zone 'Europe/London')::time<>'09:00' or due_at<now()))
    then raise exception 'London follow-up'; end if;
  begin
    perform public.record_sandbox_mail(w,p,owner_id,draft_ref,'follow',first_id,null,null,90);
    raise exception 'Window bypass';
  exception when sqlstate 'P7011' then null; end;
  if (select count(*) from public.jobs where workspace_id=w)<>1 then raise exception 'Orphan receipt'; end if;
  perform public.record_sandbox_mail(w,p,owner_id,draft_ref,'reply',first_id,'interested','positive',90);
  select id into strict reply_id from public.sandbox_mail_events where workspace_id=w and kind='reply';
  perform public.record_sandbox_mail(w,p,owner_id,draft_ref,'review',reply_id,null,'positive',90);
  select id into strict decision from public.sandbox_mail_events where workspace_id=w and kind='review';
  begin
    perform public.mail_checkpoint(w,owner_id,'hold','{"since":"42"}',null,null,null,null);
    if public.mail_checkpoint(w,owner_id,'ingest','{"since":"42"}',null,draft_ref,'new-id','positive')<>'saved'
      or public.mail_checkpoint(w,owner_id,'ingest','{"since":"42"}',null,draft_ref,'new-id','positive')<>'unchanged'
      then raise exception 'Distinct message repeated wording'; end if;
    if public.sandbox_interest(w,p,90) is not null or public.record_owner_action(w,owner_id,90,'answer',decision,answer)<>'blocked'
      then raise exception 'Stale earlier review'; end if;
    if public.mail_checkpoint(w,owner_id,'ingest','{"since":"42"}',null,draft_ref,'late-id','unsubscribe')<>'saved'
      then raise exception 'Late objection after duplicate'; end if;
    raise sqlstate 'ZX001';
  exception when sqlstate 'ZX001' then null; end;
  if public.record_owner_action(w,owner_id,90,'answer',reply_id,answer)<>'blocked'
   or public.record_owner_action(w,owner_id,90,'answer',decision,answer)<>'saved'
   or public.record_owner_action(w,owner_id,90,'answer',decision,answer)<>'unchanged'
   or public.record_owner_action(w,owner_id,90,'handoff',decision,handoff)<>'blocked'
   then raise exception 'Approval boundaries'; end if;
  perform public.record_sandbox_pipeline(w,p,owner_id,decision,draft_ref,90,'open','{}');
  perform public.record_sandbox_pipeline(w,p,owner_id,decision,draft_ref,90,'meet',booking);
  select summary || jsonb_build_object('meeting',id,'outcome','proposal') into strict summary from public.sandbox_meetings where workspace_id=w;
  perform public.record_sandbox_pipeline(w,p,owner_id,decision,draft_ref,90,'result',summary);
  if public.record_owner_action(w,owner_id,90,'handoff',decision,handoff)<>'saved'
   or public.record_owner_action(w,owner_id,90,'done',decision,'{}')<>'saved'
   or public.record_owner_action(w,owner_id,90,'won',decision,'{}')<>'saved'
   or public.record_owner_action(w,owner_id,90,'lost',decision,'{}')<>'conflict'
   then raise exception 'Proposal decisions'; end if;
  if not (public.owner_metrics(w,owner_id)->'groups' @> '[{"dimension":"Score","won":1,"meetings":1,"sent":1}]')
   then raise exception 'Proposal workflow'; end if;
  perform public.record_sandbox_mail(w,p,owner_id,draft_ref,'reply',first_id,'remove','unsubscribe',90);
  if public.record_owner_action(w,owner_id,90,'answer',decision,answer)<>'blocked'
    or public.owner_metrics(w,owner_id)->>'objections' is distinct from '1' then raise exception 'Opt out priority'; end if;
end $$;
rollback;
