-- 012_qualification_ranking.sql. Disposable databases only. Roll back all fixtures.
begin;
do $$
declare tab text;
begin
  foreach tab in array array['public.prospect_qualifications','public.opportunity_scores'] loop
    if not (select relrowsecurity from pg_class where oid = tab::regclass)
       or has_table_privilege('anon',tab,'SELECT, INSERT, UPDATE, DELETE')
       or has_table_privilege('authenticated',tab,'SELECT, INSERT, UPDATE, DELETE')
       or has_table_privilege('service_role',tab,'UPDATE, DELETE, TRUNCATE, TRIGGER')
       or not has_table_privilege('service_role',tab,'SELECT')
       or not has_table_privilege('service_role',tab,'INSERT') then
      raise exception 'Check append-only grants for %', tab;
    end if;
  end loop;
  foreach tab in array array['public.qualification_snapshot(uuid,uuid,uuid,integer,text)','public.record_qualification(uuid,uuid,uuid,text,text,uuid,jsonb)'] loop
    if has_function_privilege('anon',tab,'EXECUTE') or has_function_privilege('authenticated',tab,'EXECUTE')
       or not has_function_privilege('service_role',tab,'EXECUTE') then raise exception 'Unexpected RPC grant'; end if;
  end loop;
end
$$;
insert into public.workspaces (id,slug,name) values
 ('aaaa1111-1111-4111-8111-111111111111','qualification-test-a','Synthetic A'),
 ('bbbb2222-2222-4222-8222-222222222222','qualification-test-b','Synthetic B');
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
  old_revision text;
  item jsonb;
  result text;
  facts jsonb := jsonb_build_object('entityType','limited_company','tradingStatus','active','establishedTrading','yes','clientStatus','prospect',
    'serviceFit','website','territoryFit','inside','contactRoute','phone','sourceType','operator','sourceReference','TEST-01',
    'observedOn',(now() at time zone 'UTC')::date);
  score jsonb := '{"version":"opportunity-score/v1","freshnessDays":90,"total":93,
    "components":{"commercial_strength":25,"digital_gap":35,"reachability":8,"service_fit":15,"timing":10},
    "contributions":[{},{},{},{},{}]}'::jsonb;
begin
  select snapshot into strict item from public.qualification_snapshot(w,p);
  if item->>'suppressed' <> 'false' or item->>'duplicate' <> 'false' then raise exception 'Cross-workspace collision'; end if;
  if exists(select from public.qualification_snapshot(w,'eeee6666-6666-4666-8666-666666666666')) then raise exception 'Foreign parent'; end if;
  old_revision := item->>'revision';
  if public.record_qualification(w,p,'dddd4444-4444-4444-8444-444444444444',old_revision,'verify',gen_random_uuid(),facts) <> 'unavailable'
    then raise exception 'Non-owner mutation'; end if;
  if public.record_qualification(w,p,owner_id,old_revision,'verify',gen_random_uuid(),facts) <> 'saved'
    then raise exception 'Owner verification'; end if;
  if public.record_qualification(w,p,owner_id,old_revision,'verify',gen_random_uuid(),facts) <> 'stale'
    then raise exception 'Stale verification'; end if;
  select snapshot into strict item from public.qualification_snapshot(w,p);
  old_revision := item->>'revision';
  if item #>> '{review,established_trading}' is distinct from 'yes' then raise exception 'Missing duration evidence'; end if;
  result := public.record_qualification(w,p,owner_id,old_revision,'score',gen_random_uuid(),score);
  if result <> 'saved' then raise exception 'Score insert %',result; end if;
  if public.record_qualification(w,p,owner_id,old_revision,'score',gen_random_uuid(),score) <> 'unchanged'
    then raise exception 'Duplicate score'; end if;
  if (select count(*) from public.opportunity_scores where workspace_id=w and prospect_id=p) <> 1
    or (select count(*) from public.activity_events where workspace_id=w and prospect_id=p) <> 2
    then raise exception 'Incorrect score or activity count'; end if;
  if public.record_qualification(w,p,owner_id,old_revision,'score',gen_random_uuid(),score || '{"freshnessDays":30}') <> 'saved'
    then raise exception 'New freshness policy'; end if;
  select snapshot into strict item from public.qualification_snapshot(w,p,null,30);
  if item #>> '{score,freshness_days}' is distinct from '30' then raise exception 'Missing 30-day score'; end if;
  select snapshot into strict item from public.qualification_snapshot(w,p,null,90);
  if item #>> '{score,freshness_days}' is distinct from '90' then raise exception 'Missing earlier 90-day score'; end if;
  if public.record_qualification(w,p,owner_id,old_revision,'suppress',gen_random_uuid(),'{"reason":"opt_out"}') <> 'saved'
    then raise exception 'Suppression'; end if;
  if public.record_qualification(w,p,owner_id,old_revision,'score',gen_random_uuid(),score) <> 'stale'
    then raise exception 'Stale scoring'; end if;
  select snapshot into strict item from public.qualification_snapshot(w,p);
  if item->>'suppressed' <> 'true' or item->>'score' is not null then raise exception 'Score remained visible'; end if;
  if public.record_qualification(w,p,owner_id,item->>'revision','verify',gen_random_uuid(),facts) <> 'suppressed'
    then raise exception 'Suppression bypass'; end if;
  if public.qualification_phone('+44 (0)1632 960101','GB') <> public.qualification_phone('01632 960101','GB')
    or public.qualification_domain('https://WWW.EXAMPLE.invalid/start') <> 'example.invalid' then raise exception 'Normalisation'; end if;
  insert into public.prospects(workspace_id,display_name,normalized_name,primary_phone,primary_email)
    values (w,'A','a','+441632960101',null),(w,'B','b',null,'owner@example.invalid'),(w,'C','c',null,'hello@private.invalid');
  insert into public.suppressions(workspace_id,scope,reason,domain_hash)
    values (w,'domain','do_not_contact',public.qualification_hash('private.invalid'));
  if (select count(*) from public.qualification_snapshot(w) where snapshot->>'suppressed' = 'true') <> 4
    then raise exception 'Identity reimport or domain suppression'; end if;
end
$$;
reset role;
rollback;
