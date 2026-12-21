// Main content area: the event header and its memory cards.

import {
  el, mapsUrl, locationLabel, highlight, safeUrl, splitSpaces,
} from './util.js';
import { icon } from './icons.js';
import { openRequestDialog } from './requestDialog.js';
import { TONE_COUNT } from './data.js';

const DELETED_AUTHOR = '[deleted]';

/** onEditEvent opens the event dialog; editLabel names the button for screen readers and tooltips. */
export function renderEventView(event, memories, { onAddMemory, onEditEvent, editLabel }) {
  return el('article', { class: 'event' },
    renderHeader(event, onEditEvent, editLabel),
    renderMemories(memories, onAddMemory),
  );
}

export function renderMessage(title, body) {
  return el('div', { class: 'empty-state' },
    el('h1', { text: title }),
    el('p', { text: body }),
  );
}

function renderHeader(event, onEditEvent, editLabel) {
  const albumUrl = safeUrl(event.albumUrl);
  const mapHref = mapsUrl(event.location);
  return el('header', { class: 'event-head' },
    el('div', { class: 'event-head-top' },
      el('h1', { class: 'event-title', text: event.name }),
      onEditEvent && el('button', {
        type: 'button', class: 'icon-btn', 'aria-label': editLabel, title: editLabel, onclick: onEditEvent,
      }, icon('edit')),
    ),
    event.family && el('p', { class: 'event-family', text: event.family }),
    event.about && el('p', { class: 'event-about', text: event.about }),
    el('ul', { class: 'event-links' },
      event.location && el('li', {}, mapHref
        ? externalLink(mapHref, 'pin', locationLabel(event.location))
        : el('span', { class: 'event-place' }, icon('pin'), locationLabel(event.location))),
      albumUrl && el('li', {}, externalLink(albumUrl, 'photos', 'Photo album')),
    ),
  );
}

function externalLink(href, iconName, label) {
  return el('a', { href, target: '_blank', rel: 'noopener noreferrer' }, icon(iconName), label);
}

function renderMemories(memories, onAddMemory) {
  return el('section', { 'aria-labelledby': 'memories-heading' },
    el('div', { class: 'memories-bar' },
      el('h2', { id: 'memories-heading', text: 'Memories' }),
      el('button', { type: 'button', class: 'btn primary', onclick: onAddMemory }, icon('plus'), 'Add memory'),
    ),
    memories.length
      ? renderMemoryGrid(memories)
      : el('p', { class: 'empty', text: 'No memories yet. Add the first one.' }),
  );
}

/** A grid of memory cards. Pass search `terms` to highlight matches. Also used by search results. */
export function renderMemoryGrid(memories, terms = []) {
  return el('ul', { class: 'memory-grid' }, memories.map((memory) => renderMemory(memory, terms)));
}

function renderMemory(memory, terms) {
  return el('li', {},
    el('article', { class: 'memory' },
      el('p', { class: 'memory-text' }, renderText(memory, terms)),
      el('footer', { class: 'memory-foot' },
        renderAuthor(memory, terms),
        renderMenu(memory),
      ),
    ),
  );
}

// The memory text. When we know who wrote what, each editor's words get that editor's color.
function renderText(memory, terms) {
  if (!memory.runs) return highlight(memory.text, terms);
  return memory.runs.flatMap(({ text, tone }) => {
    if (tone === null) return [highlight(text, terms)];
    const [lead, core, trail] = splitSpaces(text);
    return [lead, core && el('span', { class: `edit tone-${tone}` }, highlight(core, terms)), trail];
  });
}

// "Priya (edited by Sam, Lee)". Names wear the color of their words in the text above, and
// wrap onto more lines if there are many.
function renderAuthor(memory, terms) {
  const author = memory.authorName
    ? highlight(memory.authorName, terms)
    : el('span', { class: 'is-deleted', text: DELETED_AUTHOR });

  // A deleted account's words can't be matched to a color, so its name stays plain.
  const editors = memory.editorNames.map((name, index) => el('span', {
    class: memory.runs && name !== null ? `edit tone-${index % TONE_COUNT}` : null,
    text: name ?? DELETED_AUTHOR,
  }));
  if (!editors.length) return el('span', { class: 'memory-author' }, author);

  const list = editors.flatMap((editor, index) => (index ? [', ', editor] : [editor]));
  return el('span', { class: 'memory-author' }, author, ' (edited by ', ...list, ')');
}

let viewerId = null; // who is signed in, set by main.js

export function setViewerId(id) {
  viewerId = id;
}

// "More options". The author of a memory nobody else has edited can edit or delete it right away
// (the database refuses if a request is waiting on it, and the change goes to the admin instead).
// Everyone else suggests an edit or requests deletion, and the admin reviews it.
function renderMenu(memory) {
  const direct = memory.authorId !== null && memory.authorId === viewerId && memory.editorNames.length === 0;
  const menu = el('details', { class: 'menu' });
  const item = (label, kind) => el('button', {
    type: 'button',
    text: label,
    onclick: () => {
      menu.open = false;
      openRequestDialog(kind, memory, { direct });
    },
  });

  menu.append(
    el('summary', { class: 'icon-btn', 'aria-label': 'More options' }, icon('more')),
    el('div', { class: 'menu-list' },
      item(direct ? 'Edit' : 'Suggest an edit', 'edit'),
      item(direct ? 'Delete' : 'Request deletion', 'delete'),
    ),
  );
  return menu;
}

// Close any open "More options" menu when clicking elsewhere or pressing Escape.
document.addEventListener('click', (event) => {
  for (const menu of document.querySelectorAll('.menu[open]')) {
    if (!menu.contains(event.target)) menu.open = false;
  }
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  for (const menu of document.querySelectorAll('.menu[open]')) menu.open = false;
});
