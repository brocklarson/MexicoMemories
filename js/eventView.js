// Main content area: the event header and its memory cards.

import {
  el, mapsUrl, locationLabel, highlight, safeUrl,
} from './util.js';
import { icon } from './icons.js';
import { openRequestDialog } from './requestDialog.js';

const DELETED_AUTHOR = '[deleted]';

/** onEditEvent is only passed for the admin; without it there is no Edit button. */
export function renderEventView(event, memories, { onAddMemory, onEditEvent }) {
  return el('article', { class: 'event' },
    renderHeader(event, onEditEvent),
    renderMemories(memories, onAddMemory),
  );
}

export function renderMessage(title, body) {
  return el('div', { class: 'empty-state' },
    el('h1', { text: title }),
    el('p', { text: body }),
  );
}

function renderHeader(event, onEditEvent) {
  const albumUrl = safeUrl(event.albumUrl);
  const mapHref = mapsUrl(event.location);
  return el('header', { class: 'event-head' },
    el('div', { class: 'event-head-top' },
      el('h1', { class: 'event-title', text: event.name }),
      onEditEvent && el('button', { type: 'button', class: 'btn ghost', onclick: onEditEvent }, icon('edit'), 'Edit event'),
    ),
    event.family && el('p', { class: 'event-family', text: event.family }),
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
      el('p', { class: 'memory-text' }, highlight(memory.text, terms)),
      el('footer', { class: 'memory-foot' },
        memory.authorName
          ? el('span', { class: 'memory-author' }, highlight(memory.authorName, terms))
          : el('span', { class: 'memory-author is-deleted', text: DELETED_AUTHOR }),
        renderMenu(memory),
      ),
    ),
  );
}

// "More options": suggest an edit or request deletion (the admin reviews both).
function renderMenu(memory) {
  const menu = el('details', { class: 'menu' });
  const item = (label, kind) => el('button', {
    type: 'button',
    text: label,
    onclick: () => {
      menu.open = false;
      openRequestDialog(kind, memory);
    },
  });

  menu.append(
    el('summary', { class: 'icon-btn', 'aria-label': 'More options' }, icon('more')),
    el('div', { class: 'menu-list' }, item('Suggest an edit', 'edit'), item('Request deletion', 'delete')),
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
