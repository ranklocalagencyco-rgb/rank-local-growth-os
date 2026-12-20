-- 017_mailbox_connection.sql | RL-110. Disconnected, read-only OAuth candidate.
-- ---------------------------------------------------------------------------
-- At most one pending flow and one active grant. Never persist an access token.
create table if not exists public.mailbox_connections (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  owner_id uuid not null,
  revision uuid not null default gen_random_uuid(),
  state_hash text,
  pending_box text,
  expires_at timestamptz,
  grant_box text,
  foreign key(workspace_id,owner_id) references public.workspace_users(workspace_id,user_id),
  check ((state_hash is null) = (pending_box is null) and (expires_at is null) = (pending_box is null)),
  check (state_hash ~ '^[a-f0-9]{64}$'),
  check (length(pending_box) between 43 and 8195 and pending_box ~ '^v1[.][A-Za-z0-9_-]+$'),
  check (length(grant_box) between 43 and 8195 and grant_box ~ '^v1[.][A-Za-z0-9_-]+$')
);
alter table public.mailbox_connections enable row level security;
drop policy if exists mailbox_connections_workspace_access on public.mailbox_connections;
create policy mailbox_connections_workspace_access on public.mailbox_connections to service_role
  using (public.is_workspace_member(workspace_id)) with check (public.is_workspace_member(workspace_id));
revoke all on public.mailbox_connections from public,anon,authenticated,service_role;
grant select,insert,update,delete on public.mailbox_connections to service_role;

-- ---------------------------------------------------------------------------
-- Serialise against disconnect, replacement and duplicate callbacks. A stale
-- provider response can never resurrect a disconnected grant.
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
      expires_at=excluded.expires_at,revision=gen_random_uuid() returning * into r;
 elsif p_op='consume' and r.state_hash=p_hash then
   output_box:=r.pending_box;
   update public.mailbox_connections set pending_box=null,state_hash=null,expires_at=null,revision=gen_random_uuid()
     where workspace_id=p_workspace_id returning * into r;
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
