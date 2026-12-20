-- Isolated owner, held inbox and replacement consent regression tests.
begin;
insert into public.workspaces(id,slug,name) values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','sandbox-018','Synthetic');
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
 newer uuid;
 role_name text;
 c jsonb:='{"since":"1"}';
 batch jsonb:='{"phase":"batch","remaining":[{"thread":"fake","message":"1"},{"thread":"other","message":"2"}],"after":{"phase":"review","history":"3"}}';
begin
 foreach role_name in array array['anon','authenticated'] loop
   if has_function_privilege(role_name,'public.inbox_step(uuid,uuid,text,uuid,jsonb,uuid,text,text)','execute')
     or has_table_privilege(role_name,'public.inbox_recovery','select,insert,update,delete')
     then raise exception 'Browser grant'; end if;
 end loop;
 perform mailbox_transition(w,u,'begin',null,h,b);
 r:=(mailbox_transition(w,u,'consume',null,h,null)->>'revision')::uuid;
 if mailbox_transition(w,u,'verify',r,null,null) is distinct from jsonb_build_object('revision',r)
   then raise exception 'Verification metadata'; end if;
 r:=(mailbox_transition(w,u,'store',r,null,b)->>'revision')::uuid;
 perform mailbox_transition(w,u,'begin',null,h,b);
 if mailbox_transition(w,u,'verify',r,null,null) is not null then raise exception 'Stale verify'; end if;
 newer:=(mailbox_transition(w,u,'consume',null,h,null)->>'revision')::uuid;
 if mailbox_transition(w,u,'load',null,null,null) is not null or mailbox_transition(w,u,'store',r,null,b) is not null
   then raise exception 'Old grant reused'; end if;
 if mailbox_transition(w,u,'store',newer,null,b) is null then raise exception 'Replacement'; end if;
 perform mailbox_transition(w,u,'begin',null,h,b);
 update mailbox_connections set expires_at=now()-interval '1 hour' where workspace_id=w;
 if mailbox_transition(w,u,'load',null,null,null) is not null then raise exception 'Expired fallback'; end if;
 perform mailbox_transition(w,u,'disconnect',null,null,null);
 if mailbox_transition(w,u,'verify',newer,null,null) is not null then raise exception 'Disconnected'; end if;
 if inbox_step(w,'cccccccc-cccc-4ccc-8ccc-cccccccccccc','open',null,c,null,null,null) is not null
   or inbox_step(gen_random_uuid(),u,'open',null,c,null,null,null) is not null then raise exception 'Scope'; end if;
 r:=(inbox_step(w,u,'open',null,c,null,null,null)->>'revision')::uuid;
 newer:=(inbox_step(w,u,'checkpoint',r,batch,null,null,null)->>'revision')::uuid;
 if r is null or newer is null or r=newer or inbox_step(w,u,'open',null,'{"since":"99"}',null,null,null)->'position' is distinct from batch
   then raise exception 'Durable batch'; end if;
 if inbox_step(w,u,'checkpoint',r,batch,null,null,null) is not null
   or inbox_step(w,u,'checkpoint',newer,batch->'after',null,null,null) is not null
   or inbox_step(w,u,'accept',newer,null,null,null,null) is not null
   or inbox_step(w,u,'ingest',newer,null,w,'2','unsubscribe') is not null then raise exception 'Bypass'; end if;
 begin
   perform mail_checkpoint(w,u,'advance',c,'{"since":"3"}',null,null,null);
   raise exception 'Legacy bypass';
 exception when sqlstate 'P7014' then null; end;
 r:=(inbox_step(w,u,'checkpoint',newer,batch #- '{remaining,0}',null,null,null)->>'revision')::uuid;
 newer:=(inbox_step(w,u,'checkpoint',r,batch->'after',null,null,null)->>'revision')::uuid;
 if inbox_step(w,u,'accept',r,null,null,null,null) is not null
   or inbox_step(w,u,'accept',newer,null,null,null,null) is distinct from '{"accepted":true}'::jsonb
   or inbox_step(w,u,'accept',newer,null,null,null,null) is not null
   then raise exception 'Review acknowledgement'; end if;
 if inbox_step(w,u,'open',null,c,null,null,null)#>>'{position,cursor,since}' is distinct from '3'
   then raise exception 'Wrong resumed history'; end if;
end $$;
rollback;
