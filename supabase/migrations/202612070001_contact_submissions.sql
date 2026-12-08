begin;

create table public.contact_submissions (
  id uuid primary key,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  first_name text not null check (length(btrim(first_name)) between 1 and 80),
  last_name text not null check (length(btrim(last_name)) between 1 and 80),
  email text not null check (length(email) between 3 and 254),
  phone text check (length(phone) <= 40),
  company text check (length(company) <= 160),
  user_type text not null check (user_type in (
    'Insurance company', 'Licensed insurance agent', 'Job seeker', 'Business partner', 'Other'
  )),
  license_type text,
  npn text,
  subject text not null check (length(subject) between 1 and 160),
  message text not null check (length(btrim(message)) between 1 and 5000),
  payload_hash text not null check (payload_hash ~ '^[0-9a-f]{64}$'),
  email_status text not null default 'pending'
    check (email_status in ('pending', 'processing', 'accepted', 'failed')),
  email_attempts integer not null default 0,
  claim_token uuid,
  provider_message_id text,
  notification_error text,
  constraint contact_agent_details check (
    (user_type = 'Licensed insurance agent'
      and license_type is not null
      and license_type in ('Life and health', 'Property and casualty')
      and npn is not null and npn ~ '^[0-9]{1,32}$')
    or (user_type <> 'Licensed insurance agent' and license_type is null and npn is null)
  )
);

alter table public.contact_submissions enable row level security;
revoke all on public.contact_submissions from public, anon, authenticated;
grant select, insert, update on public.contact_submissions to service_role;
create index contact_submissions_created_at_idx on public.contact_submissions (created_at desc);

-- Turnstile replay detection is eventually consistent. Claim tokens atomically
-- here as well, so one verification cannot create several different inquiries.
create table public.contact_verifications (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  submission_id uuid not null references public.contact_submissions(id)
    on delete cascade deferrable initially deferred
);
alter table public.contact_verifications enable row level security;
revoke all on public.contact_verifications from public, anon, authenticated;
grant select, insert on public.contact_verifications to service_role;

-- One notification can be in flight for a submission. A retry reuses its ID.
create function public.claim_contact_submission(p_payload jsonb, p_payload_hash text, p_verification_hash text)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  submission public.contact_submissions%rowtype;
  token uuid;
  verification_owner uuid;
begin
  insert into public.contact_verifications (token_hash, submission_id)
    values (p_verification_hash, (p_payload->>'request_id')::uuid)
    on conflict (token_hash) do nothing;
  select submission_id into strict verification_owner
    from public.contact_verifications where token_hash = p_verification_hash;
  if verification_owner <> (p_payload->>'request_id')::uuid then
    return jsonb_build_object('state', 'verification_reused');
  end if;

  insert into public.contact_submissions (
    id, first_name, last_name, email, phone, company, user_type,
    license_type, npn, subject, message, payload_hash
  ) values (
    (p_payload->>'request_id')::uuid,
    p_payload->>'first_name', p_payload->>'last_name', p_payload->>'email',
    p_payload->>'phone', p_payload->>'company', p_payload->>'user_type',
    p_payload->>'license_type', p_payload->>'npn', p_payload->>'subject',
    p_payload->>'message', p_payload_hash
  ) on conflict (id) do nothing;

  select * into strict submission
    from public.contact_submissions
    where id = (p_payload->>'request_id')::uuid
    for update;

  if submission.payload_hash <> p_payload_hash then
    return jsonb_build_object('state', 'conflict');
  end if;
  if submission.email_status = 'accepted' then
    return jsonb_build_object('state', 'accepted');
  end if;
  -- Resend retains its duplicate-send protection for 24 hours.
  if submission.created_at < now() - interval '23 hours' then
    return jsonb_build_object('state', 'expired');
  end if;
  if submission.email_status = 'processing'
    and submission.updated_at > now() - interval '2 minutes' then
    return jsonb_build_object('state', 'processing');
  end if;

  token := gen_random_uuid();
  update public.contact_submissions
    set email_status = 'processing', claim_token = token,
      email_attempts = email_attempts + 1, updated_at = now(), notification_error = null
    where id = submission.id;
  return jsonb_build_object('state', 'claimed', 'claim_token', token);
end;
$$;

create function public.finish_contact_submission(
  p_request_id uuid, p_claim_token uuid, p_message_id text, p_error_code text
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  affected integer;
begin
  update public.contact_submissions
    set email_status = case when p_message_id is not null then 'accepted' else 'failed' end,
      provider_message_id = p_message_id, notification_error = p_error_code,
      claim_token = null, updated_at = now()
    where id = p_request_id and claim_token = p_claim_token and email_status = 'processing';
  get diagnostics affected = row_count;
  return affected = 1;
end;
$$;

revoke all on function public.claim_contact_submission(jsonb, text, text) from public, anon, authenticated;
revoke all on function public.finish_contact_submission(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.claim_contact_submission(jsonb, text, text) to service_role;
grant execute on function public.finish_contact_submission(uuid, uuid, text, text) to service_role;

commit;

