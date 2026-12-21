-- 022_verified_prospect_email.sql. Roll back all synthetic fixtures.
begin;
do $$
declare
  fn text := 'public.record_email_verification(uuid,uuid,uuid,text,uuid,text,jsonb,integer)';
begin
  if has_function_privilege('anon',fn,'EXECUTE') or has_function_privilege('authenticated',fn,'EXECUTE')
    or not has_function_privilege('service_role',fn,'EXECUTE') then raise exception 'RPC grants'; end if;
end $$;

insert into public.workspaces (id,slug,name) values
 ('aaaa1111-1111-4111-8111-111111111111','email-a','Synthetic A'),
 ('bbbb2222-2222-4222-8222-222222222222','email-b','Synthetic B');
insert into public.workspace_users (workspace_id,user_id,role) values
 ('aaaa1111-1111-4111-8111-111111111111','cccc3333-3333-4333-8333-333333333333','owner'),
 ('aaaa1111-1111-4111-8111-111111111111','dddd4444-4444-4444-8444-444444444444','analyst');
insert into public.prospects (id,workspace_id,display_name,normalized_name,primary_email,company_number) values
 ('eeee5555-5555-4555-8555-555555555555','aaaa1111-1111-4111-8111-111111111111','Test','test',null,null),
 ('eeee6666-6666-4666-8666-666666666666','bbbb2222-2222-4222-8222-222222222222','Other','other','hello@example.invalid',null),
 ('eeee7777-7777-4777-8777-777777777777','aaaa1111-1111-4111-8111-111111111111','Taken','taken',' Taken@Example.invalid ','01234567');
insert into public.suppressions (workspace_id,scope,email_hash,domain_hash,reason) values
 ('aaaa1111-1111-4111-8111-111111111111','contact',public.qualification_hash('stop@example.invalid'),null,'opt_out'),
 ('aaaa1111-1111-4111-8111-111111111111','domain',null,public.qualification_hash('blocked.invalid'),'do_not_contact'),
 ('bbbb2222-2222-4222-8222-222222222222','contact',public.qualification_hash('hello@example.invalid'),null,'opt_out');

set local request.jwt.claim.sub = 'cccc3333-3333-4333-8333-333333333333';
set local role service_role;
do $$
declare
  w constant uuid := 'aaaa1111-1111-4111-8111-111111111111';
  p constant uuid := 'eeee5555-5555-4555-8555-555555555555';
  actor constant uuid := 'cccc3333-3333-4333-8333-333333333333';
  entry constant uuid := gen_random_uuid();
  proof jsonb := jsonb_build_object('entityType','limited_company','tradingStatus','active','clientStatus','prospect',
    'serviceFit','website','territoryFit','inside','contactRoute','email','sourceType','operator','sourceReference','WEB-01',
    'observedOn',(now() at time zone 'UTC')::date);
  rev text;
  address text;
  current_facts jsonb;
begin
  select snapshot->>'revision' into strict rev from public.qualification_snapshot(w,p);
  if public.record_email_verification(w,p,'dddd4444-4444-4444-8444-444444444444',rev,entry,'a@example.invalid',proof,90)<>'blocked'
    or public.record_email_verification(w,'eeee6666-6666-4666-8666-666666666666',actor,rev,entry,'a@example.invalid',proof,90)<>'blocked'
    or public.record_email_verification(w,p,actor,'old',entry,'a@example.invalid',proof,90)<>'stale'
    then raise exception 'Scope or stale record'; end if;
  foreach address in array array['x@bad','a..b@example.invalid','a@-x.invalid','a@x..invalid',null] loop
    if public.record_email_verification(w,p,actor,rev,entry,address,proof,90)<>'invalid' then raise exception 'Email validation'; end if;
  end loop;
  if public.record_email_verification(w,p,actor,rev,entry,'a@example.invalid',proof || '{"observedOn":"2020-01-01"}',90)<>'invalid'
    or public.record_email_verification(w,p,actor,rev,entry,'a@example.invalid',proof || '{"contactRoute":"both"}',90)<>'invalid'
    or public.record_email_verification(w,p,actor,rev,entry,'a@example.invalid',proof || '{"companyNumber":"invalid"}',90)<>'invalid'
    then raise exception 'Evidence validation'; end if;
  foreach address in array array[' STOP@Example.invalid ','mail@www.blocked.invalid','taken@example.invalid'] loop
    if public.record_email_verification(w,p,actor,rev,entry,address,proof,90)<>'conflict' then raise exception 'Identity checks'; end if;
  end loop;
  if public.record_email_verification(w,p,actor,rev,entry,'hello@example.invalid',proof || '{"companyNumber":"01234567"}',90)<>'conflict'
    then raise exception 'Final identity collision'; end if;
  if exists(select from public.prospects where id=p and (primary_email is not null or company_number is not null))
    or exists(select from public.prospect_qualifications where prospect_id=p)
    or exists(select from public.prospect_field_evidence where prospect_id=p)
    or exists(select from public.activity_events where prospect_id=p) then raise exception 'Partial save'; end if;
  if public.record_email_verification(w,p,actor,rev,entry,' HELLO@Example.invalid ',proof,90)<>'saved'
    then raise exception 'Fresh verified address'; end if;
  select snapshot into strict current_facts from public.qualification_snapshot(w,p);
  if current_facts->>'identity_current' is distinct from 'true' or current_facts->>'has_email' is distinct from 'true'
    or not exists(select from public.prospects where id=p and primary_email='hello@example.invalid')
    or not exists(select from public.prospect_field_evidence where id=entry and workspace_id=w and prospect_id=p and field_name='primary_email'
        and value_hash=public.qualification_hash('hello@example.invalid') and source_type='operator' and display_value is null)
    or not exists(select from public.prospect_qualifications where id=entry and verified_by=actor and source_reference='WEB-01'
        and observed_on=(now() at time zone 'UTC')::date and contact_route='email')
    then raise exception 'Evidence linkage'; end if;
  if public.record_email_verification(w,p,actor,rev,entry,'hello@example.invalid',proof,90)<>'stale'
    or public.record_email_verification(w,p,actor,current_facts->>'revision',gen_random_uuid(),'other@example.invalid',proof,90)<>'blocked'
    or (select count(*) from public.activity_events where prospect_id=p and id=entry and metadata::text not like '%@%')<>1
    then raise exception 'Replay or overwrite'; end if;
end $$;
rollback;
