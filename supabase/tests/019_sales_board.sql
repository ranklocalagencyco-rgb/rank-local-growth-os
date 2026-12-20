-- 019_sales_board.sql. Reuse the 016 synthetic setup under rollback.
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
  state jsonb;
  pos jsonb;
  booking jsonb := '{"start":"2020-07-01T10:30","zone":"Europe/London","minutes":"30"}'::jsonb;
  summary jsonb := '{"goal":"Calls","notes":"Check service area","next":"Review scope","outcome":"won"}'::jsonb;
  answer jsonb:='{"body":"Edited","model":"reply-selector/v1","original":"Test"}';
  handoff jsonb:='{"budget":"","decision":"Owner","timing":"","transcript":"","due":"2027-02-03"}';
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
  begin
    if public.inbox_step(w,owner_id,'open',null,'{"since":"1"}',null,null,null) is null
      then raise exception 'Hold setup'; end if;
    if public.record_owner_action(w,owner_id,90,'plan',first_id,'{"days":"1"}') is distinct from 'blocked'
      then raise exception 'Plan submitted during inbox recovery'; end if;
    raise sqlstate 'ZX001';
  exception when sqlstate 'ZX001' then null; end;
  perform public.record_sandbox_mail(w,p,owner_id,draft_ref,'reply',first_id,'interested','positive',90);
  select id into strict reply_id from public.sandbox_mail_events where workspace_id=w and kind='reply';
  perform public.record_sandbox_mail(w,p,owner_id,draft_ref,'review',reply_id,null,'positive',90);
  select id into strict decision from public.sandbox_mail_events where workspace_id=w and kind='review';
  if has_function_privilege('authenticated','public.sandbox_sales_board(uuid,uuid,integer)','execute')
    or has_function_privilege('anon','public.sales_inbox_held(uuid)','execute')
    or public.sandbox_sales_board(w,'dddd4444-4444-4444-8444-444444444444',90) is not null
    or public.sandbox_sales_board('bbbb2222-2222-4222-8222-222222222222',owner_id,90) is not null
    or public.sandbox_sales_board(w,owner_id,0) is not null then raise exception 'Scope'; end if;
  begin
    perform public.mail_checkpoint(w,owner_id,'hold','{"since":"1"}',null,null,null,null);
    perform public.mail_checkpoint(w,owner_id,'advance','{"since":"1"}','{"since":"1","page":"more"}',null,null,null);
    if public.sales_inbox_held(w) is not true or public.sandbox_interest(w,p,90) is not null
      then raise exception 'Later page bypass'; end if;
    raise sqlstate 'ZX001';
  exception when sqlstate 'ZX001' then null; end;
  pos:=public.inbox_step(w,owner_id,'open',null,'{"since":"1"}',null,null,null);
  if pos is null or public.record_sandbox_pipeline(w,p,owner_id,decision,draft_ref,90,'open','{}')<>'blocked'
    or public.record_owner_action(w,owner_id,90,'answer',decision,answer)<>'blocked'
    then raise exception 'Stale reply above hold'; end if;
  pos:=public.inbox_step(w,owner_id,'checkpoint',(pos->>'revision')::uuid,'{"phase":"review","history":"8"}',null,null,null);
  state:=public.sandbox_sales_board(w,owner_id,90);
  if pos is null or state->>'held' is distinct from 'true' or state#>>'{snapshot,cards,0,interest}' is not null
    or public.record_sandbox_pipeline(w,p,owner_id,decision,draft_ref,90,'open','{}')<>'blocked'
    then raise exception 'Early release'; end if;
  perform public.inbox_step(w,owner_id,'accept',(pos->>'revision')::uuid,null,null,null,null);
  if public.record_owner_action(w,owner_id,90,'answer',decision,answer)<>'saved'
    then raise exception 'Release'; end if;
  state:=public.sandbox_sales_board(w,owner_id,90);
  if state->>'held' is distinct from 'false' or state#>'{actions,0,details}' is distinct from '{"body":"Edited"}'::jsonb
    then raise exception 'Answer projection'; end if;
  perform public.record_sandbox_pipeline(w,p,owner_id,decision,draft_ref,90,'open','{}');
  perform public.record_sandbox_pipeline(w,p,owner_id,decision,draft_ref,90,'meet',booking);
  select summary || jsonb_build_object('meeting',id,'outcome','proposal') into strict summary from public.sandbox_meetings where workspace_id=w;
  perform public.record_sandbox_pipeline(w,p,owner_id,decision,draft_ref,90,'result',summary);
  handoff:=handoff || '{"problem":"Lost enquiries","risks":"Access","transcript":"Fictional"}'::jsonb;
  if public.record_owner_action(w,owner_id,90,'handoff',decision,handoff||'{"risks":null}')<>'blocked'
    or public.record_owner_action(w,owner_id,90,'handoff',decision,handoff||jsonb_build_object('scope',repeat('x',401)))<>'blocked'
    or public.record_owner_action(w,owner_id,90,'handoff',decision,handoff)<>'saved'
    or public.record_owner_action(w,owner_id,90,'handoff',decision,handoff)<>'unchanged'
    or public.record_owner_action(w,owner_id,90,'handoff',decision,handoff||'{"scope":"Other"}')<>'conflict'
    then raise exception 'Handoff'; end if;
  begin
    perform public.inbox_step(w,owner_id,'open',null,'{"since":"8"}',null,null,null);
    if public.record_owner_action(w,owner_id,90,'won',decision,'{}')<>'blocked'
      or public.sandbox_sales_board(w,owner_id,90)->'actions' is distinct from '[]'::jsonb
      then raise exception 'Held proposal exposed'; end if;
    raise sqlstate 'ZX001';
  exception when sqlstate 'ZX001' then null; end;
  perform public.record_owner_action(w,owner_id,90,'won',decision,'{}');
  state:=public.sandbox_sales_board(w,owner_id,90);
  if state->>'won' is distinct from '1' or state#>>'{actions,0,details,problem}' is distinct from 'Lost enquiries'
    or jsonb_array_length(state->'actions')<>2 then raise exception 'Proposal rollup'; end if;
  perform public.record_sandbox_mail(w,p,owner_id,draft_ref,'reply',first_id,'remove','unsubscribe',90);
  state:=public.sandbox_sales_board(w,owner_id,90);
  if state->>'won' is distinct from '1' or state->'actions' is distinct from '[]'::jsonb
    or state#>>'{snapshot,cards,0,interest}' is not null
    or public.record_owner_action(w,owner_id,90,'done',decision,'{}')<>'blocked'
    then raise exception 'Opt-out'; end if;
end $$;
rollback;
