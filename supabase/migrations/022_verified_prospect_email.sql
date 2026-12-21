-- 022_verified_prospect_email.sql
-- Fill an empty primary email and record its dated owner verification together.
-- ---------------------------------------------------------------------------
create or replace function public.record_email_verification(
  p_workspace_id uuid, p_prospect_id uuid, p_owner_id uuid, p_revision text,
  p_entry_id uuid, p_email text, p_values jsonb, p_freshness_days integer
)
returns text language plpgsql security invoker set search_path = '' as $$
declare
  person public.prospects;
  facts jsonb;
  address text := lower(btrim(p_email));
  today date := (statement_timestamp() at time zone 'UTC')::date;
  outcome text;
begin
  -- Share the lock used by verification, suppression, draft review and simulated mail.
  perform pg_advisory_xact_lock(hashtextextended('qualification:' || p_workspace_id::text, 0));
  perform 1 from public.workspace_users where workspace_id=p_workspace_id and user_id=p_owner_id
    and role='owner' and status='active';
  if not found then return 'blocked'; end if;
  select * into person from public.prospects where workspace_id=p_workspace_id and id=p_prospect_id for update;
  if not found then return 'blocked'; end if;

  select snapshot into facts from public.qualification_snapshot(p_workspace_id,p_prospect_id);
  if facts is null or p_revision is distinct from facts->>'revision' then return 'stale'; end if;
  if person.status in ('archived','suppressed') or person.pipeline_stage='won'
    or nullif(btrim(person.primary_email),'') is not null
    or facts->>'suppressed' is distinct from 'false' or facts->>'duplicate' is distinct from 'false'
    or exists (select from public.prospect_draft_reviews where workspace_id=p_workspace_id and prospect_id=p_prospect_id)
  then return 'blocked'; end if;

  if address is null or length(address)>254 or length(split_part(address,'@',1))>64
    or address !~ '^[a-z0-9_+-]+([.][a-z0-9_+-]+)*@[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?([.][a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*[.][a-z]{2,63}$'
    or p_values->>'sourceType' is distinct from 'operator'
    or coalesce(p_values->>'contactRoute','') not in ('email','both')
    or (p_values->>'contactRoute'='both' and facts->>'has_phone' is distinct from 'true')
    or coalesce(p_values->>'sourceReference','') !~ '^[A-Za-z0-9][A-Za-z0-9 ._-]{2,79}$'
    or coalesce(p_values->>'observedOn','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or coalesce(p_freshness_days,0) not between 1 and 365
    or (p_values->>'observedOn')::date not between today-p_freshness_days and today
  then return 'invalid'; end if;

  -- The exception block rolls back both changes on conflict. Use the canonical
  -- snapshot for the proposed identity, including domain and retained opt-out keys.
  update public.prospects set primary_email=address where workspace_id=p_workspace_id and id=p_prospect_id;
  select snapshot into facts from public.qualification_snapshot(p_workspace_id,p_prospect_id);
  if facts->>'suppressed' is distinct from 'false' or facts->>'duplicate' is distinct from 'false'
    then raise sqlstate 'P2201'; end if;

  outcome := public.record_qualification(p_workspace_id,p_prospect_id,p_owner_id,facts->>'revision',
    'verify',p_entry_id,p_values);
  if outcome is distinct from 'saved' then raise sqlstate 'P2202'; end if;

  -- The same submission can also add a company number. Check the final identity.
  select snapshot into facts from public.qualification_snapshot(p_workspace_id,p_prospect_id);
  if facts->>'suppressed' is distinct from 'false' or facts->>'duplicate' is distinct from 'false'
    or facts->>'identity_current' is distinct from 'true' or facts #>> '{review,id}' is distinct from p_entry_id::text
    then raise sqlstate 'P2201'; end if;
  -- Link field provenance to the append-only qualification and its event by ID.
  insert into public.prospect_field_evidence(id,workspace_id,prospect_id,field_name,value_hash,source_type,observed_at)
    values (p_entry_id,p_workspace_id,p_prospect_id,'primary_email',public.qualification_hash(address),'operator',
      (p_values->>'observedOn')::date::timestamp at time zone 'UTC');
  return 'saved';
exception
  when sqlstate 'P2201' then return 'conflict';
  when sqlstate 'P2202' then return coalesce(outcome,'blocked');
  when invalid_datetime_format or datetime_field_overflow then return 'invalid';
end
$$;

-- ---------------------------------------------------------------------------
revoke all on function public.record_email_verification(uuid,uuid,uuid,text,uuid,text,jsonb,integer)
  from public,anon,authenticated;
grant execute on function public.record_email_verification(uuid,uuid,uuid,text,uuid,text,jsonb,integer)
  to service_role;
