// The dialog behind a memory's "More options" menu. For most people it sends a request to the
// admin ("Suggest an edit", "Request deletion"). For the author of a memory nobody else has
// edited, it changes the memory right away ("Edit", "Delete").

import {
  createRequest, editMyMemory, deleteMyMemory, MAX_MEMORY_LENGTH, MAX_REASON_LENGTH,
} from './data.js';
import { showToast } from './util.js';

const dialog = document.getElementById('request-dialog');
const form = document.getElementById('request-form');
const title = document.getElementById('request-dialog-title');
const note = document.getElementById('request-note');
const original = document.getElementById('request-original');
const label = document.getElementById('request-label');
const textarea = document.getElementById('request-text');
const counter = document.getElementById('request-counter');
const error = document.getElementById('request-error');
const submit = document.getElementById('request-submit');
const cancel = document.getElementById('request-cancel');

const REVIEW_NOTE = note.textContent;

let current = null; // { kind, memory, direct } while the dialog is open
let onChanged = () => {}; // runs after a memory is edited or deleted, to redraw the page

export function initRequestDialog({ onChanged: changed } = {}) {
  if (changed) onChanged = changed;
  cancel.addEventListener('click', () => dialog.close());
  textarea.addEventListener('input', updateCounter);
  form.addEventListener('submit', handleSubmit);
}

/**
 * kind: 'edit' or 'delete'. memory: { id, text } as shown on the card.
 * direct: the author changes the memory right away instead of sending a request.
 */
export function openRequestDialog(kind, memory, { direct = false } = {}) {
  current = { kind, memory, direct };
  const editing = kind === 'edit';
  error.textContent = '';

  const wording = direct
    ? (editing ? ['Edit your memory', 'Save changes'] : ['Delete your memory', 'Delete memory'])
    : (editing ? ['Suggest an edit', 'Send suggestion'] : ['Request deletion', 'Send request']);
  [title.textContent, submit.textContent] = wording;
  submit.classList.toggle('danger', direct && !editing);
  submit.classList.toggle('primary', !(direct && !editing));

  // Your own edit needs no explanation, and deleting your own memory needs no reason.
  note.hidden = direct && editing;
  note.textContent = direct ? 'This can’t be undone.' : REVIEW_NOTE;
  const asksForText = editing || !direct;
  label.hidden = textarea.hidden = counter.hidden = !asksForText;

  label.textContent = editing ? (direct ? 'Your memory' : 'Your suggested text') : 'Reason (optional)';
  textarea.required = editing;
  textarea.rows = editing ? 6 : 3;
  textarea.maxLength = editing ? MAX_MEMORY_LENGTH : MAX_REASON_LENGTH;
  textarea.value = editing ? memory.text : '';

  // Deleting shows the memory so it's clear which one is meant.
  original.hidden = editing;
  original.textContent = editing ? '' : memory.text;

  updateCounter();
  dialog.showModal();
  if (asksForText) textarea.focus();
}

function updateCounter() {
  counter.textContent = `${textarea.value.length} / ${textarea.maxLength}`;
}

async function handleSubmit(event) {
  event.preventDefault();
  error.textContent = '';
  submit.disabled = true;
  try {
    const { kind, memory, direct } = current;
    if (kind === 'edit' && textarea.value.trim() === memory.text.trim()) {
      throw new Error(direct ? 'Change the text before saving.' : 'Change the text before sending your suggestion.');
    }
    if (!direct) {
      await createRequest({ memoryId: memory.id, kind, text: textarea.value });
      dialog.close();
      showToast('Sent to the admin for review.');
      return;
    }

    const result = kind === 'edit' ? await editMyMemory(memory.id, textarea.value) : await deleteMyMemory(memory.id);
    dialog.close();
    showToast(result === 'sent'
      ? 'Someone else has a change waiting on this memory, so yours was sent to the admin for review.'
      : kind === 'edit' ? 'Saved.' : 'Memory deleted.');
    await onChanged();
  } catch (err) {
    error.textContent = err.message;
  } finally {
    submit.disabled = false;
  }
}
