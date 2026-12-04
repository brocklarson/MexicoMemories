-- Remembers who had an approved edit on a memory, so the card can say
-- "Priya (edited by Sam and Lee)". Run once in the Supabase SQL Editor,
-- after 06-event-about-and-suggestions.sql.

create table public.memory_editors (
  id        bigint generated always as identity primary key,
  memory_id uuid not null references public.memories (id) on delete cascade,
  editor_id uuid references public.profiles (id) on delete set null, -- shown as "[deleted]"
  edited_at timestamptz not null default now()
);
-- Each person is listed once per memory, in the order of their first approved edit.
create unique index memory_editors_once on public.memory_editors (memory_id, editor_id);

alter table public.memory_editors enable row level security;
revoke all on public.memory_editors from anon, authenticated;
grant select on public.memory_editors to authenticated;
create policy "members read memory editors" on public.memory_editors
  for select to authenticated using (true);
-- No insert/update/delete for anyone: only resolve_request() below writes here.

-- Edits that were approved before this existed. A person editing their own memory isn't listed.
insert into public.memory_editors (memory_id, editor_id, edited_at)
select r.memory_id, r.requester_id, r.resolved_at
from public.requests r
join public.memories m on m.id = r.memory_id
where r.kind = 'edit' and r.status = 'approved' and r.requester_id is distinct from m.author_id
order by r.resolved_at
on conflict do nothing;

-- Same as before, plus: approving an edit records who suggested it.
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
    update public.memories set body = btrim(r.new_text) where id = r.memory_id;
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

-- Search results carry the editors' names too (a new column, so the function is recreated).
drop function public.search_memories(text, text);
create function public.search_memories(search_query text, in_event_id text default null)
returns table (
  id uuid, event_id text, author_name text, created_at timestamptz, body text, editor_names text[]
)
language sql stable set search_path = ''
as $$
  select m.id, m.event_id, p.display_name, m.created_at, m.body,
         array(
           select ep.display_name
           from public.memory_editors me
           left join public.profiles ep on ep.id = me.editor_id
           where me.memory_id = m.id
           order by me.id
         )
  from public.memories m
  left join public.profiles p on p.id = m.author_id
  where char_length(btrim(search_query)) >= 1
    and (in_event_id is null or m.event_id = in_event_id)
    and not exists (
      select 1
      from unnest(regexp_split_to_array(btrim(search_query), '\s+')) as term
      where term <> ''
        and (m.body || ' ' || coalesce(p.display_name, ''))
            not ilike '%' || replace(replace(replace(term, '\', '\\'), '%', '\%'), '_', '\_') || '%'
    )
  order by m.created_at desc
  limit 200;
$$;
revoke execute on function public.search_memories(text, text) from public, anon;
grant  execute on function public.search_memories(text, text) to authenticated;
