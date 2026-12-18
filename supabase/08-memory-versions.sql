-- Keeps every approved wording of a memory, so the card can tint the words each editor
-- added. Run once in the Supabase SQL Editor, after 07-memory-editors.sql.
--
-- The first row for a memory is its starting text (nobody is credited for it). Every
-- later row is the full text after one approved edit, credited to whoever suggested it.
-- The site compares each row with the one before it to find the words that were added.

create table public.memory_versions (
  id         bigint generated always as identity primary key,
  memory_id  uuid not null references public.memories (id) on delete cascade,
  editor_id  uuid references public.profiles (id) on delete set null, -- null = deleted account
  body       text not null,
  created_at timestamptz not null default now()
);
create index memory_versions_by_memory on public.memory_versions (memory_id, id);

alter table public.memory_versions enable row level security;
revoke all on public.memory_versions from anon, authenticated;
grant select on public.memory_versions to authenticated;
create policy "members read memory versions" on public.memory_versions
  for select to authenticated using (true);
-- No insert/update/delete for anyone: only resolve_request() below writes here.

-- Edits that were approved before this existed. Their original wording wasn't kept, so
-- the first approved edit becomes the starting text and only later edits are tinted.
insert into public.memory_versions (memory_id, editor_id, body, created_at)
select r.memory_id, r.requester_id, btrim(r.new_text), r.resolved_at
from public.requests r
where r.kind = 'edit' and r.status = 'approved'
order by r.resolved_at, r.id;

-- Same as before, plus: approving an edit saves the wording before and after it.
create or replace function public.resolve_request(request_id uuid, approve boolean)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  r public.requests;
begin
  if not public.is_admin() then
    raise exception 'Only the admin can review requests.' using errcode = '42501';
  end if;

  select * into r from public.requests where id = request_id and status = 'pending' for update;
  if not found then
    raise exception 'This request was already handled.';
  end if;

  if approve and r.kind = 'edit' then
    -- The first time a memory is edited, keep its current wording as the starting text.
    insert into public.memory_versions (memory_id, editor_id, body)
    select m.id, m.author_id, m.body
    from public.memories m
    where m.id = r.memory_id
      and not exists (select 1 from public.memory_versions v where v.memory_id = m.id);

    update public.memories set body = btrim(r.new_text) where id = r.memory_id;

    insert into public.memory_versions (memory_id, editor_id, body)
    values (r.memory_id, r.requester_id, btrim(r.new_text));

    insert into public.memory_editors (memory_id, editor_id)
    select r.memory_id, r.requester_id
    where r.requester_id is distinct from (select author_id from public.memories where id = r.memory_id)
    on conflict do nothing;
  elsif approve and r.kind = 'delete' then
    delete from public.memories where id = r.memory_id;
  elsif approve then
    begin
      update public.events set
        name      = case when r.changes ? 'name'      then btrim(r.changes ->> 'name')                  else name end,
        family    = case when r.changes ? 'family'    then nullif(btrim(r.changes ->> 'family'), '')    else family end,
        about     = case when r.changes ? 'about'     then nullif(btrim(r.changes ->> 'about'), '')     else about end,
        album_url = case when r.changes ? 'album_url' then nullif(btrim(r.changes ->> 'album_url'), '') else album_url end,
        lat       = case when r.changes ? 'lat'       then (r.changes ->> 'lat')::double precision      else lat end,
        lng       = case when r.changes ? 'lng'       then (r.changes ->> 'lng')::double precision      else lng end
      where id = r.event_id;
    exception
      when unique_violation then
        raise exception 'Another event already has that name. Deny this suggestion.';
      when check_violation or invalid_text_representation or numeric_value_out_of_range then
        raise exception 'These changes break the event rules (name, link, about or coordinates). Deny this suggestion.';
    end;
  end if;

  update public.requests
  set status = case when approve then 'approved' else 'denied' end, resolved_at = now()
  where id = request_id;
end;
$$;
