-- 1) An optional "about" blurb (up to 200 characters) on each event.
-- 2) Any member can suggest changes to an event; the admin approves or denies them in the
--    same review queue as memory edits and deletions.
-- Run once in the Supabase SQL Editor, after 04-requests.sql.

alter table public.events
  add column if not exists about text check (char_length(about) <= 200);

-- A request is now about a memory (kind edit/delete) or an event (kind event_edit).
-- For event_edit, `changes` holds only the fields the person wants changed, for example
-- {"name": "2026 Moab", "family": null, "lat": 38.5, "lng": -109.5}.
alter table public.requests
  drop constraint requests_kind_check,
  drop constraint requests_check,
  alter column memory_id drop not null,
  add column event_id text references public.events (id) on delete cascade,
  add column changes  jsonb;

alter table public.requests
  add constraint requests_kind_check check (kind in ('edit', 'delete', 'event_edit')),
  add constraint requests_shape check (
    (kind = 'edit' and memory_id is not null and event_id is null and changes is null
       and char_length(btrim(new_text)) between 1 and 1000) or
    (kind = 'delete' and memory_id is not null and event_id is null and changes is null
       and new_text is null) or
    (kind = 'event_edit' and memory_id is null and event_id is not null and new_text is null
       and jsonb_typeof(changes) = 'object' and changes <> '{}'::jsonb
       and (changes - array['name', 'family', 'about', 'album_url', 'lat', 'lng']) = '{}'::jsonb
       and length(changes::text) < 2000)
  );

-- One open suggestion per person per event.
create unique index requests_one_pending_event
  on public.requests (event_id, requester_id) where kind = 'event_edit' and status = 'pending';

grant insert (event_id, changes) on public.requests to authenticated;

-- Approve or deny a request (admin only). Approving applies the change.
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
