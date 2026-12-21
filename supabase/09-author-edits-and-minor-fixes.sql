-- Run once in the Supabase SQL Editor, after 08-memory-versions.sql.
--
-- 1. Authors can edit or delete their own memory right away, as long as nobody else has
--    edited it and no request is waiting on it. Otherwise they go through the admin.
-- 2. The admin can approve an edit as a "minor fix": the text changes, but nobody is
--    listed as an editor and no words are tinted (for typos and the like).
-- 3. Search results carry the author's id, so the site knows which results are the viewer's own.

-- 1. Changing your own memory ---------------------------------------------------------------

-- Both functions refuse with the error code MM001 when the change has to be reviewed. The
-- site then sends the same change as an ordinary request instead.
create function public.edit_my_memory(target_id uuid, new_body text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  m public.memories;
begin
  select * into m from public.memories where id = target_id for update;
  if not found or m.author_id is distinct from auth.uid() then
    raise exception 'You can only change your own memories.' using errcode = '42501';
  end if;
  if exists (select 1 from public.memory_editors where memory_id = m.id)
     or exists (select 1 from public.requests where memory_id = m.id and status = 'pending') then
    raise exception 'This memory needs the admin''s approval to change.' using errcode = 'MM001';
  end if;

  update public.memories set body = btrim(new_body) where id = m.id; -- the table's check keeps it to 1-1000 characters

  -- If this memory keeps a history, keep it in step so the next editor's words are measured from here.
  insert into public.memory_versions (memory_id, editor_id, body)
  select m.id, m.author_id, btrim(new_body)
  where exists (select 1 from public.memory_versions v where v.memory_id = m.id);
end;
$$;

create function public.delete_my_memory(target_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  m public.memories;
begin
  select * into m from public.memories where id = target_id for update;
  if not found or m.author_id is distinct from auth.uid() then
    raise exception 'You can only change your own memories.' using errcode = '42501';
  end if;
  if exists (select 1 from public.memory_editors where memory_id = m.id)
     or exists (select 1 from public.requests where memory_id = m.id and status = 'pending') then
    raise exception 'This memory needs the admin''s approval to change.' using errcode = 'MM001';
  end if;

  delete from public.memories where id = m.id;
end;
$$;

revoke execute on function public.edit_my_memory(uuid, text) from public, anon;
grant  execute on function public.edit_my_memory(uuid, text) to authenticated;
revoke execute on function public.delete_my_memory(uuid)     from public, anon;
grant  execute on function public.delete_my_memory(uuid)     to authenticated;

-- 2. Approving a minor fix -------------------------------------------------------------------

-- Same as before, plus `credit`. With credit = false an approved edit changes the text but
-- adds no editor name; its words are recorded with no editor, so they show untinted.
drop function public.resolve_request(uuid, boolean);
create function public.resolve_request(request_id uuid, approve boolean, credit boolean default true)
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
    values (r.memory_id, case when credit then r.requester_id end, btrim(r.new_text));

    if credit then
      insert into public.memory_editors (memory_id, editor_id)
      select r.memory_id, r.requester_id
      where r.requester_id is distinct from (select author_id from public.memories where id = r.memory_id)
      on conflict do nothing;
    end if;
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

revoke execute on function public.resolve_request(uuid, boolean, boolean) from public, anon;
grant  execute on function public.resolve_request(uuid, boolean, boolean) to authenticated;

-- 3. Search results include the author's id (a new column, so the function is recreated) ------

drop function public.search_memories(text, text);
create function public.search_memories(search_query text, in_event_id text default null)
returns table (
  id uuid, event_id text, author_name text, created_at timestamptz, body text, editor_names text[], author_id uuid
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
         ),
         m.author_id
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
