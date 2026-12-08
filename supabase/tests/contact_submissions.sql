-- Run after the migration. All fixture rows are rolled back; no email is sent.
begin;
set local role service_role;

do $$
declare
  payload jsonb := '{
    "request_id":"11111111-1111-4111-8111-111111111111",
    "first_name":"Test", "last_name":"Visitor", "email":"test@example.com",
    "phone":null, "company":null, "user_type":"Licensed insurance agent",
    "license_type":"Life and health", "npn":"00654321",
    "subject":"Test inquiry", "message":"Database verification only."
  }'::jsonb;
  fingerprint text := repeat('a', 64);
  result jsonb;
  first_token uuid;
  second_token uuid;
begin
  if has_table_privilege('anon', 'public.contact_submissions', 'SELECT')
    or has_table_privilege('authenticated', 'public.contact_submissions', 'SELECT')
    or has_table_privilege('anon', 'public.contact_verifications', 'SELECT')
    or has_table_privilege('authenticated', 'public.contact_verifications', 'SELECT') then
    raise exception 'Public roles must not read inquiries';
  end if;
  if has_function_privilege('anon', 'public.claim_contact_submission(jsonb,text,text)', 'EXECUTE')
    or has_function_privilege('authenticated', 'public.finish_contact_submission(uuid,uuid,text,text)', 'EXECUTE') then
    raise exception 'Public roles must not execute the backend RPCs';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.contact_submissions'::regclass) then
    raise exception 'Row level security must be enabled';
  end if;

  result := public.claim_contact_submission(payload, fingerprint, repeat('c', 64));
  if result->>'state' <> 'claimed' then raise exception 'First submission must be claimed'; end if;
  first_token := (result->>'claim_token')::uuid;
  if (select npn from public.contact_submissions where id = (payload->>'request_id')::uuid) <> '00654321' then
    raise exception 'NPN leading zeros were lost';
  end if;
  if public.claim_contact_submission(
    jsonb_set(payload, '{request_id}', '"44444444-4444-4444-8444-444444444444"'),
    fingerprint, repeat('c', 64)
  )->>'state' <> 'verification_reused' then
    raise exception 'Replaying one verification must not create a second inquiry';
  end if;
  if (select count(*) from public.contact_submissions where id = '44444444-4444-4444-8444-444444444444') <> 0 then
    raise exception 'A replayed verification created an inquiry';
  end if;
  if public.claim_contact_submission(payload, fingerprint, repeat('c', 64))->>'state' <> 'processing' then
    raise exception 'An in-flight submission must not be claimed twice';
  end if;
  if public.claim_contact_submission(payload, repeat('b', 64), repeat('c', 64))->>'state' <> 'conflict' then
    raise exception 'An ID cannot be reused for different content';
  end if;
  if not public.finish_contact_submission((payload->>'request_id')::uuid, first_token, null, 'email_provider') then
    raise exception 'Failure could not be recorded';
  end if;
  if (select email_status from public.contact_submissions where id = (payload->>'request_id')::uuid) <> 'failed' then
    raise exception 'The inquiry must survive a notification failure';
  end if;

  result := public.claim_contact_submission(payload, fingerprint, repeat('c', 64));
  second_token := (result->>'claim_token')::uuid;
  if result->>'state' <> 'claimed' or second_token = first_token then raise exception 'Failure must allow a new claim'; end if;
  if public.finish_contact_submission((payload->>'request_id')::uuid, first_token, 'stale-email-id', null) then
    raise exception 'An old worker must not complete a newer claim';
  end if;
  if not public.finish_contact_submission((payload->>'request_id')::uuid, second_token, 'accepted-email-id', null) then
    raise exception 'Acceptance could not be recorded';
  end if;
  if public.claim_contact_submission(payload, fingerprint, repeat('c', 64))->>'state' <> 'accepted' then
    raise exception 'Accepted inquiries must not be sent again';
  end if;
  if (select count(*) from public.contact_submissions where id = (payload->>'request_id')::uuid) <> 1 then
    raise exception 'A retry created a duplicate inquiry';
  end if;

  update public.contact_submissions set email_status = 'processing', updated_at = now() - interval '3 minutes'
    where id = (payload->>'request_id')::uuid;
  if public.claim_contact_submission(payload, fingerprint, repeat('c', 64))->>'state' <> 'claimed' then
    raise exception 'A stale claim must be recoverable';
  end if;
  update public.contact_submissions set created_at = now() - interval '25 hours', email_status = 'failed'
    where id = (payload->>'request_id')::uuid;
  if public.claim_contact_submission(payload, fingerprint, repeat('c', 64))->>'state' <> 'expired' then
    raise exception 'Retries outside provider deduplication window must expire';
  end if;

  payload := jsonb_set(payload, '{request_id}', '"33333333-3333-4333-8333-333333333333"');
  payload := jsonb_set(payload, '{npn}', 'null');
  begin
    perform public.claim_contact_submission(payload, fingerprint, repeat('d', 64));
    raise exception 'A licensed-agent inquiry without NPN was accepted';
  exception when check_violation then null;
  end;
  raise notice 'Contact inquiry storage, access control, and retry checks passed.';
end;
$$;

set constraints all immediate;
rollback;
