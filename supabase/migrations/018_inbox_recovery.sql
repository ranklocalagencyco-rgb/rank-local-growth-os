-- 018_inbox_recovery.sql | Sprint 8, disconnected rehearsal only.
-- ---------------------------------------------------------------------------
-- A replacement invalidates the previous grant immediately. Never fall back on
-- expiry or a failed exchange. Also clear mixed pending rows left by 017.
update public.mailbox_connections set grant_box=null,revision=gen_random_uuid()
 where pending_box is not null and grant_box is not null;
create or replace function public.mailbox_transition(
 p_workspace_id uuid,p_owner_id uuid,p_op text,p_revision uuid,p_hash text,p_box text
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
 r public.mailbox_connections;
 output_box text;
begin
 perform pg_advisory_xact_lock(hashtextextended('mailbox:'||p_workspace_id::text,0));
 if not exists(select from public.workspace_users u join public.workspaces w on w.id=u.workspace_id
   where u.user_id=p_owner_id and u.workspace_id=p_workspace_id and u.role='owner'
     and u.status='active' and w.send_mode='disabled') then return null; end if;
 select * into r from public.mailbox_connections where workspace_id=p_workspace_id for update;
 if found and r.owner_id<>p_owner_id then return null; end if;
 if r.expires_at<=clock_timestamp() then
   update public.mailbox_connections set pending_box=null,state_hash=null,expires_at=null,revision=gen_random_uuid()
    where workspace_id=p_workspace_id returning * into r;
 end if;
 if p_op='disconnect' then
   delete from public.mailbox_connections where workspace_id=p_workspace_id;
   return jsonb_build_object('revision',gen_random_uuid());
 elsif p_op='begin' and p_hash is not null and p_box is not null then
   insert into public.mailbox_connections(workspace_id,owner_id,state_hash,pending_box,expires_at)
    values(p_workspace_id,p_owner_id,p_hash,p_box,clock_timestamp()+interval '5 minutes')
    on conflict(workspace_id) do update set state_hash=excluded.state_hash,pending_box=excluded.pending_box,
      expires_at=excluded.expires_at,grant_box=null,revision=gen_random_uuid() returning * into r;
 elsif p_op='consume' and r.state_hash=p_hash then
   output_box:=r.pending_box;
   update public.mailbox_connections set pending_box=null,state_hash=null,expires_at=null,revision=gen_random_uuid()
     where workspace_id=p_workspace_id returning * into r;
 elsif p_op='verify' and r.revision=p_revision and r.pending_box is null then
   -- Return only the revision. No refresh material is required to check access.
   return jsonb_build_object('revision',r.revision);
 elsif p_op='store' and r.revision=p_revision and p_box is not null and r.pending_box is null then
   update public.mailbox_connections set grant_box=p_box,revision=gen_random_uuid()
     where workspace_id=p_workspace_id returning * into r;
 elsif p_op='load' and r.grant_box is not null and r.pending_box is null then
   output_box:=r.grant_box;
 else return null;
 end if;
 return jsonb_strip_nulls(jsonb_build_object('revision',r.revision,'box',output_box));
end $$;
revoke execute on function public.mailbox_transition(uuid,uuid,text,uuid,text,text) from public,anon,authenticated;
grant execute on function public.mailbox_transition(uuid,uuid,text,uuid,text,text) to service_role;

-- ---------------------------------------------------------------------------
-- One synthetic inbox per sandbox workspace, as in 016. Store references
-- and cursor only. Never persist provider bodies or sender details.
create table if not exists public.inbox_recovery (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  owner_id uuid not null,
  revision uuid not null default gen_random_uuid(),
  initial_cursor jsonb not null default '{}'::jsonb,
  position_json jsonb not null default '{}'::jsonb,
  foreign key(workspace_id,owner_id) references public.workspace_users(workspace_id,user_id),
  check (jsonb_typeof(initial_cursor)='object' and initial_cursor ? 'since'),
  check (jsonb_typeof(position_json)='object' and position_json ? 'phase'
    and position_json->>'phase' in ('full','delta','batch','review') and length(position_json::text)<=24000)
);
alter table public.inbox_recovery enable row level security;
drop policy if exists inbox_recovery_workspace_access on public.inbox_recovery;
create policy inbox_recovery_workspace_access on public.inbox_recovery to service_role
 using (public.is_workspace_member(workspace_id)) with check (public.is_workspace_member(workspace_id));
revoke all on public.inbox_recovery from public,anon,authenticated,service_role;
grant select,insert,update,delete on public.inbox_recovery to service_role;

-- An old worker must not clear the 016 hold by advancing a cursor mid-scan.
create or replace function public.guard_inbox_cursor() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 if new.kind='sync_cursor' and exists(select from public.inbox_recovery where workspace_id=new.workspace_id)
   then raise exception 'Inbox review pending' using errcode='P7014'; end if;
 return new;
end $$;
revoke execute on function public.guard_inbox_cursor() from public,anon,authenticated;
grant execute on function public.guard_inbox_cursor() to service_role;
drop trigger if exists guard_inbox_cursor on public.owner_actions;
create trigger guard_inbox_cursor before insert on public.owner_actions
 for each row when (new.kind='sync_cursor') execute function public.guard_inbox_cursor();

-- ---------------------------------------------------------------------------
-- open acquires the same transaction lock as delivery and preserves the hold.
-- Check the page revision on every mutation. Ingest before removing an ID.
-- If the response is lost, 016 deduplicates by message and verifies the thread.
create or replace function public.inbox_step(
  p_workspace_id uuid,p_owner_id uuid,p_op text,p_expected uuid,p_next jsonb,p_thread uuid,p_message text,p_intent text
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
 r public.inbox_recovery;
 c jsonb;
 status text;
 head jsonb;
 rest jsonb;
 first_event public.sandbox_mail_events;
begin
 perform pg_advisory_xact_lock(hashtextextended('qualification:'||p_workspace_id::text,0));
 if not exists(select from public.workspace_users u join public.workspaces w on w.id=u.workspace_id
   where u.user_id=p_owner_id and u.workspace_id=p_workspace_id and u.role='owner'
     and u.status='active' and w.slug like 'sandbox-%' and w.send_mode='disabled') then return null; end if;
 select * into r from public.inbox_recovery where workspace_id=p_workspace_id for update;
 if found and r.owner_id<>p_owner_id then return null; end if;
 if p_op='open' then
   if r.workspace_id is null then
     select details into c from public.owner_actions where workspace_id=p_workspace_id
       and kind in ('sync_hold','sync_cursor') order by seq desc limit 1;
     c:=coalesce(c,p_next);
     if public.mail_checkpoint(p_workspace_id,p_owner_id,'hold',c,null,null,null,null)
        not in ('saved','unchanged') then return null; end if;
     insert into public.inbox_recovery(workspace_id,owner_id,initial_cursor,position_json)
       values(p_workspace_id,p_owner_id,c,jsonb_build_object('phase','delta','cursor',c)) returning * into r;
   end if;
 elsif r.revision is null or r.revision is distinct from p_expected then return null;
 elsif p_op='accept' and r.position_json->>'phase'='review' then
   -- Explicit local owner acknowledgement only. Delete and advance together.
   c:=jsonb_build_object('since',r.position_json->>'history');
   delete from public.inbox_recovery where workspace_id=p_workspace_id;
   if public.mail_checkpoint(p_workspace_id,p_owner_id,'advance',r.initial_cursor,c,null,null,null)<>'saved'
     then raise exception 'Stale recovery' using errcode='P7014'; end if;
   return jsonb_build_object('accepted',true);
 elsif r.position_json->>'phase'='review' then return null;
 elsif p_op='ingest' then
   if r.position_json->>'phase'<>'batch' or p_message is null or p_thread is null
     or r.position_json#>>'{remaining,0,message}' is distinct from p_message
     or r.position_json#>>'{remaining,0,thread}' is distinct from p_thread::text then return null; end if;
   status:=public.mail_checkpoint(p_workspace_id,p_owner_id,'ingest',r.initial_cursor,null,p_thread,p_message,p_intent);
   if status not in ('saved','unchanged') then return null; end if;
   -- Rescans may deliver old interest after a refusal. Without verified
   -- chronology, a conflicting ordinary response requires a manual stop.
   if status='saved' and p_intent in ('positive','question','pricing','ambiguous','negative','later')
     and exists(select from public.sandbox_mail_events where workspace_id=p_workspace_id
       and draft_id=p_thread and kind='reply' and intent in ('negative','later'))
     and exists(select from public.sandbox_mail_events where workspace_id=p_workspace_id
       and draft_id=p_thread and kind='reply' and intent in ('positive','question','pricing','ambiguous')) then
     select * into strict first_event from public.sandbox_mail_events where workspace_id=p_workspace_id
       and draft_id=p_thread and kind='first';
     perform public.record_sandbox_mail(p_workspace_id,first_event.prospect_id,p_owner_id,p_thread,
       'stop',first_event.id,null,null,90);
   end if;
 elsif p_op='checkpoint' then
   if p_next is null or coalesce(p_next->>'phase','') not in ('full','delta','batch','review') then return null; end if;
   if r.position_json->>'phase'='batch' then
     head:=r.position_json#>'{remaining,0}';
     rest:=r.position_json #- '{remaining,0}';
     if p_intent is not null and (p_intent not in ('defer','outgoing')
        or head->>'message' is distinct from p_message or head->>'thread' is distinct from p_thread::text)
        then return null; end if;
     if p_intent='defer' then
       -- Rotate an unreadable item once. No item or hold can be removed.
       if jsonb_array_length(rest->'remaining')=0 or p_next is distinct from
         jsonb_set(rest,'{remaining}',(rest->'remaining')||jsonb_build_array(head)) then return null; end if;
     else
       if p_next is distinct from (case when jsonb_array_length(rest->'remaining')=0
          then r.position_json->'after' else rest end) then return null; end if;
       select * into first_event from public.sandbox_mail_events where workspace_id=p_workspace_id
         and draft_id::text=lower(head->>'thread') and kind='first';
       if found and p_intent is distinct from 'outgoing' and not exists(
          select from public.owner_actions where workspace_id=p_workspace_id
            and action_key='inbound:'||(head->>'message') and draft_id=first_event.draft_id and kind='inbound'
       ) then return null; end if;
     end if;
   elsif p_next->>'phase'='batch' and (jsonb_typeof(p_next->'remaining') is distinct from 'array'
       or jsonb_array_length(p_next->'remaining') not between 1 and 50) then return null;
   end if;
   update public.inbox_recovery set revision=gen_random_uuid(),position_json=p_next
     where workspace_id=p_workspace_id returning * into r;
 else return null;
 end if;
 return jsonb_build_object('revision',r.revision,'position',r.position_json);
end $$;
revoke execute on function public.inbox_step(uuid,uuid,text,uuid,jsonb,uuid,text,text) from public,anon,authenticated;
grant execute on function public.inbox_step(uuid,uuid,text,uuid,jsonb,uuid,text,text) to service_role;
