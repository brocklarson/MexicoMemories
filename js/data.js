// The ONLY module that reads or writes the database (Supabase). Everything else in the
// site asks for events and memories through these functions.
//
// Shapes returned to the rest of the site:
//   Event  { id, name, family|null, about|null, memoryCount, albumUrl|null, location: { label|null, lat|null, lng|null } | null }
//          label is null for a dropped pin with no place name; the UI shows coordinates instead.
//   Memory { id, eventId, authorId|null, authorName|null, editorNames, createdAt, text, runs|null }
//          authorName is null when the author's account was deleted.
//          runs splits the text by who wrote it: [{ text, tone|null }]. tone is the position of the
//          editor in editorNames (modulo TONE_COUNT), null for the author's own words. It is null
//          for a memory with no edit history, and for search results.
//
// The database enforces the real rules (who can read or write, length and count limits).
// The checks here only give friendlier messages before a request is sent.

import { supabase } from './supabase.js';
import { slugify } from './util.js';
import { attributeText } from './editDiff.js';

const NEEDS_REVIEW = 'MM001'; // error code from supabase/09: this change must go through the admin
export const MAX_MEMORY_LENGTH = 1000; // keep in sync with supabase/01-schema.sql
export const TONE_COUNT = 4; // editor colors before they repeat; keep in sync with --tone-* in styles.css

const EVENT_COLUMNS = 'id, name, family, about, album_url, location_label, lat, lng, memories(count)';
const MEMORY_COLUMNS = 'id, event_id, author_id, body, created_at, author:profiles(display_name), '
  + 'editors:memory_editors(editor_id, editor:profiles(display_name)), versions:memory_versions(editor_id, body)';

function unwrap({ data, error }) {
  if (error) throw error;
  return data;
}

function toEvent(row) {
  return {
    id: row.id,
    name: row.name,
    family: row.family,
    about: row.about,
    memoryCount: row.memories?.[0]?.count ?? 0,
    albumUrl: row.album_url,
    // A place name alone is fine (no map link); so are coordinates alone.
    location: row.lat == null && !row.location_label
      ? null
      : { label: row.location_label, lat: row.lat, lng: row.lng },
  };
}

function toMemory(row) {
  const editors = row.editors ?? [];
  return {
    id: row.id,
    eventId: row.event_id,
    authorId: row.author_id,
    authorName: row.author?.display_name ?? null,
    // Whose suggested edits were approved, in order. null = that person deleted their account.
    editorNames: editors.map((entry) => entry.editor?.display_name ?? null),
    createdAt: row.created_at,
    text: row.body,
    runs: toRuns(row, editors.map((entry) => entry.editor_id)),
  };
}

// Who wrote which words. Only possible when the saved versions end with the current text.
function toRuns(row, editorIds) {
  const versions = (row.versions ?? []).map((v) => ({ editorId: v.editor_id, body: v.body }));
  if (versions.length < 2 || versions.at(-1).body !== row.body) return null;
  return attributeText(versions).map(({ text, owner }) => {
    const position = owner === null ? -1 : editorIds.indexOf(owner);
    return { text, tone: position === -1 ? null : position % TONE_COUNT };
  });
}

/** The signed-in person's profile: { displayName, isAdmin }. */
export async function getMyProfile(userId) {
  const row = unwrap(
    await supabase.from('profiles').select('display_name, is_admin').eq('id', userId).single(),
  );
  return { displayName: row.display_name, isAdmin: row.is_admin };
}

/**
 * Change your own display name. Memories show the author's current name, so every
 * memory you've added updates too. Returns the saved name.
 */
export async function updateMyDisplayName(userId, name) {
  const trimmed = name.trim();
  if (!trimmed) throw new Error('Enter a display name.');
  if (trimmed.length > 40) throw new Error('Display names can be up to 40 characters.');

  const { data, error } = await supabase
    .from('profiles')
    .update({ display_name: trimmed })
    .eq('id', userId)
    .select('display_name');
  if (error || !data?.length) throw new Error('Couldn’t update your display name. Try again.');
  return data[0].display_name;
}

/** All events, sorted by name from Z to A (so "2026 …" comes before "2025 …"). */
export async function getEvents() {
  const rows = unwrap(
    await supabase.from('events').select(EVENT_COLUMNS),
  );
  // numeric: so "2026" sorts as a number, not letter by letter.
  return rows.map(toEvent).sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true }));
}

/** One event by id, or null if it doesn't exist. */
export async function getEvent(id) {
  const row = unwrap(await supabase.from('events').select(EVENT_COLUMNS).eq('id', id).maybeSingle());
  return row ? toEvent(row) : null;
}

// ---- Events (only the admin can change these; the database enforces it) ----

// `fields` is { name, family|null, about|null, albumUrl|null, location: { label|null, lat|null, lng|null } | null }
function eventRow(fields) {
  return {
    name: fields.name,
    family: fields.family,
    about: fields.about,
    album_url: fields.albumUrl,
    location_label: fields.location?.label ?? null,
    lat: fields.location?.lat ?? null,
    lng: fields.location?.lng ?? null,
  };
}

function eventError(error) {
  if (error.code === '42501') return new Error('Only the admin can add or edit events.');
  if (error.code === '23505') return new Error('An event with this name already exists.');
  if (error.code === '23514') return new Error('Check the name, link and coordinates, then try again.');
  return new Error('Couldn’t save the event. Try again.');
}

/** Add an event. Its page address comes from the name. Returns the new event's id. */
export async function createEvent(fields) {
  const base = slugify(fields.name);
  if (!base) throw new Error('Use some letters or numbers in the event name.');

  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const id = attempt === 1 ? base : `${base}-${attempt}`;
    const { error } = await supabase.from('events').insert({ id, ...eventRow(fields) });
    if (!error) return id;
    // Two different names can make the same address. Try -2, -3, ... for that case only.
    if (!(error.code === '23505' && error.message.includes('events_pkey'))) throw eventError(error);
  }
  throw new Error('Couldn’t find a free page address for this event. Try a different name.');
}

/** Save changes to an event. The id (page address) never changes. Returns the id. */
export async function updateEvent(id, fields) {
  const { data, error } = await supabase
    .from('events')
    .update(eventRow(fields))
    .eq('id', id)
    .select('id');
  if (error) throw eventError(error);
  // Without permission the database changes nothing and reports no error.
  if (!data.length) throw new Error('Only the admin can add or edit events.');
  return id;
}

/** Memories for an event, newest first. */
export async function getMemories(eventId) {
  const rows = unwrap(
    await supabase
      .from('memories')
      .select(MEMORY_COLUMNS)
      .eq('event_id', eventId)
      .order('created_at', { ascending: false })
      .order('id', { referencedTable: 'memory_editors', ascending: true })
      .order('id', { referencedTable: 'memory_versions', ascending: true }),
  );
  return rows.map(toMemory);
}

/**
 * Search memory text and author names, newest first. Every word in `query` must appear.
 * Pass `eventId` to search one event; omit it to search all events.
 * The matching itself is the search_memories() function in the database.
 */
export async function searchMemories({ query, eventId = null }) {
  const rows = unwrap(
    await supabase.rpc('search_memories', { search_query: query, in_event_id: eventId }),
  );
  return rows.map((row) => ({
    id: row.id,
    eventId: row.event_id,
    authorName: row.author_name,
    editorNames: row.editor_names ?? [],
    authorId: row.author_id,
    createdAt: row.created_at,
    text: row.body,
    runs: null,
  }));
}

/** Add a memory as the signed-in person. Throws an Error with a friendly message. */
export async function addMemory({ eventId, text }) {
  const trimmed = text.trim();
  if (!trimmed) throw new Error('Write something before adding your memory.');
  if (trimmed.length > MAX_MEMORY_LENGTH) {
    throw new Error(`Memories can be up to ${MAX_MEMORY_LENGTH} characters.`);
  }

  // author_id fills in automatically from the signed-in user.
  const { error } = await supabase.from('memories').insert({ event_id: eventId, body: trimmed });
  if (error) {
    // P0001 is a limit message we wrote in the database (e.g. "memory limit reached").
    throw new Error(error.code === 'P0001' ? error.message : 'Couldn’t add your memory. Try again.');
  }
}

// ---- Requests: edit suggestions and deletion requests ----
// Any member can file one. Only the admin can see everyone's and approve or deny them.

export const MAX_REASON_LENGTH = 300; // keep in sync with supabase/04-requests.sql
export const MAX_ABOUT_LENGTH = 200; // keep in sync with supabase/06-event-about-and-suggestions.sql

/**
 * File a request for a memory. kind is 'edit' (text = the suggested wording) or
 * 'delete' (text = an optional reason).
 */
export async function createRequest({ memoryId, kind, text }) {
  const trimmed = text.trim();
  if (kind === 'edit' && !trimmed) throw new Error('Write the text you’d like to see instead.');
  if (kind === 'edit' && trimmed.length > MAX_MEMORY_LENGTH) {
    throw new Error(`Memories can be up to ${MAX_MEMORY_LENGTH} characters.`);
  }
  if (kind === 'delete' && trimmed.length > MAX_REASON_LENGTH) {
    throw new Error(`Reasons can be up to ${MAX_REASON_LENGTH} characters.`);
  }

  const { error } = await supabase.from('requests').insert({
    memory_id: memoryId,
    kind,
    new_text: kind === 'edit' ? trimmed : null,
    reason: kind === 'delete' ? trimmed || null : null,
  });
  if (!error) return;
  if (error.code === '23505') throw new Error('You already have an open request like this for this memory.');
  if (error.code === 'P0001') throw new Error(error.message); // e.g. too many open requests
  if (error.code === '23503') throw new Error('This memory no longer exists.');
  throw new Error('Couldn’t send your request. Try again.');
}

// Authors change their own memory straight away, unless someone else has edited it or a request
// is waiting on it. Then the same change goes to the admin as a request instead.
// Both functions return 'done' (changed now) or 'sent' (sent to the admin).
export async function editMyMemory(memoryId, text) {
  const trimmed = text.trim();
  if (!trimmed) throw new Error('Write the text you’d like to see instead.');
  if (trimmed.length > MAX_MEMORY_LENGTH) throw new Error(`Memories can be up to ${MAX_MEMORY_LENGTH} characters.`);

  const { error } = await supabase.rpc('edit_my_memory', { target_id: memoryId, new_body: trimmed });
  if (!error) return 'done';
  if (error.code === NEEDS_REVIEW) {
    await createRequest({ memoryId, kind: 'edit', text: trimmed });
    return 'sent';
  }
  throw new Error(error.code === '42501' ? error.message : 'Couldn’t save your change. Try again.');
}

export async function deleteMyMemory(memoryId) {
  const { error } = await supabase.rpc('delete_my_memory', { target_id: memoryId });
  if (!error) return 'done';
  if (error.code === NEEDS_REVIEW) {
    await createRequest({ memoryId, kind: 'delete', text: '' });
    return 'sent';
  }
  throw new Error(error.code === '42501' ? error.message : 'Couldn’t delete the memory. Try again.');
}

/**
 * Suggest changes to an event (for anyone who isn't the admin). `changes` holds only the
 * fields to change, named like the database columns: name, family, about, album_url, lat, lng.
 */
export async function createEventEditRequest({ eventId, changes }) {
  const { error } = await supabase.from('requests').insert({
    event_id: eventId,
    kind: 'event_edit',
    changes,
  });
  if (!error) return;
  if (error.code === '23505') throw new Error('You already have a suggestion waiting for this event. The admin needs to review it first.');
  if (error.code === 'P0001') throw new Error(error.message); // e.g. too many open requests
  throw new Error('Couldn’t send your suggestion. Try again.');
}

/** Open requests, oldest first (admin only; anyone else gets just their own). */
export async function getPendingRequests() {
  const rows = unwrap(
    await supabase
      .from('requests')
      .select(`
        id, kind, new_text, reason, changes, created_at,
        requester:profiles(display_name),
        memory:memories(id, body, author:profiles(display_name), event:events(name)),
        event:events(name, family, about, album_url, lat, lng)
      `)
      .eq('status', 'pending')
      .order('created_at', { ascending: true }),
  );
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    newText: row.new_text,
    reason: row.reason,
    changes: row.changes,
    event: row.event,
    createdAt: row.created_at,
    requesterName: row.requester?.display_name ?? null,
    memoryId: row.memory?.id ?? null,
    memoryText: row.memory?.body ?? '',
    memoryAuthor: row.memory?.author?.display_name ?? null,
    eventName: row.memory?.event?.name ?? row.event?.name ?? '',
  }));
}

/** How many requests are waiting for the admin. */
export async function countPendingRequests() {
  const { count, error } = await supabase
    .from('requests')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'pending');
  if (error) throw error;
  return count ?? 0;
}

/**
 * Approve (applies the edit or deletes the memory) or deny a request. Admin only.
 * `credit: false` approves an edit as a minor fix: no "edited by" name and no tint.
 */
export async function resolveRequest(id, approve, { credit = true } = {}) {
  const { error } = await supabase.rpc('resolve_request', { request_id: id, approve, credit });
  if (error) {
    throw new Error(error.code === 'P0001' || error.code === '42501'
      ? error.message
      : 'Couldn’t save your decision. Try again.');
  }
}
