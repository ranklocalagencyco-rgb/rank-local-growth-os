begin;
insert into public.workspaces(id,slug,name) values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','test-017','Synthetic');
insert into public.workspace_users(workspace_id,user_id,role) values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','owner'),
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','cccccccc-cccc-4ccc-8ccc-cccccccccccc','analyst');
set local request.jwt.claim.sub = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
set local role service_role;
do $$
declare
 w uuid:='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
 u uuid:='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
 h text:=repeat('a',64);
 b text:='v1.'||repeat('k',64);
 r uuid;
 role_name text;
begin
 foreach role_name in array array['anon','authenticated'] loop
   if has_function_privilege(role_name,'public.mailbox_transition(uuid,uuid,text,uuid,text,text)','execute')
     or has_table_privilege(role_name,'public.mailbox_connections','select,insert,update,delete')
     then raise exception 'Browser grant'; end if;
 end loop;
 if mailbox_transition(w,'cccccccc-cccc-4ccc-8ccc-cccccccccccc','begin',null,h,b) is not null
   or mailbox_transition(gen_random_uuid(),u,'begin',null,h,b) is not null then raise exception 'Access'; end if;
 perform mailbox_transition(w,u,'begin',null,h,b);
 if mailbox_transition(w,u,'consume',null,'bad',null) is not null then raise exception 'Bad state'; end if;
 r:=(mailbox_transition(w,u,'consume',null,h,null)->>'revision')::uuid;
 if r is null or mailbox_transition(w,u,'consume',null,h,null) is not null then raise exception 'Replay'; end if;
 perform mailbox_transition(w,u,'store',r,null,b);
 if mailbox_transition(w,u,'load',null,null,null)->>'box' is distinct from b then raise exception 'Grant'; end if;
 if mailbox_transition(w,u,'store',r,null,b) is not null then raise exception 'Stale revision'; end if;
 perform mailbox_transition(w,u,'begin',null,h,b);
 update mailbox_connections set expires_at=now()-interval '1 hour' where workspace_id=w;
 if mailbox_transition(w,u,'consume',null,h,null) is not null then raise exception 'Expiry'; end if;
 r:=(mailbox_transition(w,u,'load',null,null,null)->>'revision')::uuid;
 perform mailbox_transition(w,u,'disconnect',null,null,null);
 if mailbox_transition(w,u,'store',r,null,b) is not null or exists(select from mailbox_connections where workspace_id=w)
   then raise exception 'Resurrected'; end if;
end $$;
rollback;
