// The event dialog, in three modes:
//   add      the admin adds an event
//   edit     the admin edits an event
//   suggest  anyone else asks for changes (no place name field); the admin approves them
// The database enforces who may do what; hiding things here is only for convenience.

import {
  createEvent, updateEvent, createEventEditRequest, MAX_ABOUT_LENGTH,
} from './data.js';
import { parseCoordinates, showToast } from './util.js';

const dialog = document.getElementById('event-dialog');
const form = document.getElementById('event-form');
const title = document.getElementById('event-dialog-title');
const nameInput = document.getElementById('event-name');
const family = document.getElementById('event-family');
const about = document.getElementById('event-about');
const aboutCounter = document.getElementById('event-about-counter');
const subtitle = document.getElementById('event-dialog-sub');
const album = document.getElementById('event-album');
const coords = document.getElementById('event-coords');
const place = document.getElementById('event-place');
const error = document.getElementById('event-error');
const submit = document.getElementById('event-submit');
const cancel = document.getElementById('event-cancel');

let current = null; // { event, suggest, onSaved } while the dialog is open. event is null when adding.

export function initEventDialog() {
  cancel.addEventListener('click', () => dialog.close());
  about.maxLength = MAX_ABOUT_LENGTH;
  about.addEventListener('input', updateAboutCounter);
  form.addEventListener('submit', handleSubmit);
}

/**
 * event:   the event to edit, or omit to add a new one
 * suggest: true when the person isn't the admin: changes are sent as a suggestion
 * onSaved: called with the event's id after the admin saves it (not used for suggestions)
 */
export function openEventDialog({ event = null, suggest = false, onSaved }) {
  current = { event, suggest, onSaved };
  form.reset();
  error.textContent = '';
  title.textContent = suggest ? 'Suggest changes' : event ? 'Edit event' : 'Add event';
  submit.textContent = suggest ? 'Send suggestion' : event ? 'Save changes' : 'Add event';
  subtitle.hidden = !suggest;
  place.closest('.field').hidden = suggest; // only the admin sees the place name

  if (event) {
    nameInput.value = event.name;
    family.value = event.family ?? '';
    about.value = event.about ?? '';
    album.value = event.albumUrl ?? '';
    coords.value = event.location?.lat == null ? '' : `${event.location.lat}, ${event.location.lng}`;
    place.value = event.location?.label ?? '';
  }

  updateAboutCounter();
  dialog.showModal();
  nameInput.focus();
}

function updateAboutCounter() {
  aboutCounter.textContent = `${about.value.length} / ${MAX_ABOUT_LENGTH}`;
}

// Reads and checks the form. Throws an Error with a message the admin can act on.
function readFields() {
  const coordsText = coords.value.trim();
  const label = place.value.trim();
  const point = coordsText ? parseCoordinates(coordsText) : { lat: null, lng: null };
  if (!point) throw new Error('Enter coordinates like 39.7392, -104.9903.');
  // Coordinates make the place a Google Maps link. A place name alone is just shown as text.
  const location = label || coordsText ? { label: label || null, ...point } : null;

  return {
    name: nameInput.value.trim(),
    family: family.value.trim() || null,
    about: about.value.trim() || null,
    albumUrl: album.value.trim() || null,
    location,
  };
}

// For a suggestion: only the fields that differ from the event, named like the database columns.
function findChanges(fields, event) {
  const changes = {};
  if (fields.name !== event.name) changes.name = fields.name;
  if (fields.family !== (event.family ?? null)) changes.family = fields.family;
  if (fields.about !== (event.about ?? null)) changes.about = fields.about;
  if (fields.albumUrl !== (event.albumUrl ?? null)) changes.album_url = fields.albumUrl;
  const lat = fields.location?.lat ?? null;
  const lng = fields.location?.lng ?? null;
  if (lat !== (event.location?.lat ?? null) || lng !== (event.location?.lng ?? null)) {
    changes.lat = lat;
    changes.lng = lng;
  }
  if (!Object.keys(changes).length) throw new Error('Change something before sending your suggestion.');
  return changes;
}

async function handleSubmit(event) {
  event.preventDefault();
  error.textContent = '';
  submit.disabled = true;
  try {
    const fields = readFields();
    if (current.suggest) {
      await createEventEditRequest({ eventId: current.event.id, changes: findChanges(fields, current.event) });
      dialog.close();
      showToast('Sent to the admin for review.');
      return;
    }
    const editing = Boolean(current.event);
    const id = editing ? await updateEvent(current.event.id, fields) : await createEvent(fields);
    dialog.close();
    showToast(editing ? 'Event updated.' : 'Event added.');
    await current.onSaved(id);
  } catch (err) {
    error.textContent = err.message;
  } finally {
    submit.disabled = false;
  }
}
