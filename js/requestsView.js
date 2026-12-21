// The admin's review page (#/requests): each open request with Approve and Deny.

import { el, splitSpaces } from './util.js';
import { resolveRequest } from './data.js';
import { diffText } from './editDiff.js';

const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const DELETED_PERSON = '[deleted]';

/**
 * requests:        open requests from getPendingRequests(), oldest first
 * onCountChange(n): called with how many are left after each decision
 * onRefresh():      reload this page. Used when an approval changes a memory that another
 *                   request is also about, so that request is shown against the new text.
 */
export function renderRequests(allRequests, { onCountChange, onRefresh }) {
  const requests = groupByMemory(allRequests);
  const list = el('ul', { class: 'request-list' });
  const page = el('article', { class: 'requests' },
    el('h1', { class: 'account-title', text: 'Review requests' }),
    list,
  );

  const empty = el('p', { class: 'empty', text: 'No requests waiting. You’re all caught up.' });
  const refresh = () => {
    const left = list.children.length;
    empty.hidden = left > 0;
    onCountChange(left);
  };

  for (const request of requests) {
    const sameMemory = requests.filter((other) => request.memoryId !== null && other.memoryId === request.memoryId);
    const sharesMemory = sameMemory.length > 1
      ? `Request ${sameMemory.indexOf(request) + 1} of ${sameMemory.length} for this memory, oldest first.`
        + ' After you approve one, this page reloads so the next shows against the new text.'
      : null;
    const item = el('li', {}, renderRequest(request, sharesMemory, async (approve, options) => {
      await resolveRequest(request.id, approve, options);
      item.remove();
      refresh();
      if (approve && sharesMemory !== null) onRefresh();
    }));
    list.append(item);
  }
  page.append(empty);
  empty.hidden = requests.length > 0;
  return page;
}

// Requests about the same memory sit together, oldest first, because each approval changes what
// the next one is compared with. Groups are ordered by their oldest request.
function groupByMemory(requests) {
  const groups = new Map();
  for (const request of requests) {
    const key = request.memoryId ?? request.id; // event suggestions stand alone
    groups.set(key, [...(groups.get(key) ?? []), request]);
  }
  return [...groups.values()].flat();
}

const EVENT_FIELDS = [
  ['name', 'Name'],
  ['family', 'Family'],
  ['about', 'About'],
  ['album_url', 'Photo album link'],
];
const NOTHING = '(nothing)';

// The fields an event suggestion would change, as [label, current value, suggested value].
function eventChangeRows({ changes, event }) {
  const rows = EVENT_FIELDS
    .filter(([key]) => key in changes)
    .map(([key, label]) => [label, event?.[key] || NOTHING, changes[key] || NOTHING]);
  if ('lat' in changes) {
    const point = (lat, lng) => (lat == null ? NOTHING : `${lat}, ${lng}`);
    rows.push(['Map location', point(event?.lat, event?.lng), point(changes.lat, changes.lng)]);
  }
  return rows;
}

// `sharesMemory` is a note when other requests are waiting on the same memory, else null.
function renderRequest(request, sharesMemory, decide) {
  const kinds = {
    edit: { title: 'Edit suggestion', approve: 'Approve edit', approveClass: 'btn primary' },
    delete: { title: 'Deletion request', approve: 'Delete memory', approveClass: 'btn danger' },
    event_edit: { title: 'Event suggestion', approve: 'Approve changes', approveClass: 'btn primary' },
  };
  const kind = kinds[request.kind];
  const error = el('p', { class: 'form-error', role: 'alert' });

  const buttons = [
    el('button', { type: 'button', class: 'btn ghost', text: 'Deny', onclick: () => run(false) }),
    // For small fixes like typos: changes the text without an "edited by" name or color.
    request.kind === 'edit' && el('button', {
      type: 'button',
      class: 'btn',
      text: 'Approve quietly',
      title: 'Changes the text without adding an “edited by” name or color',
      onclick: () => run(true, { credit: false }),
    }),
    el('button', { type: 'button', class: kind.approveClass, text: kind.approve, onclick: () => run(true) }),
  ].filter(Boolean);

  async function run(approve, options) {
    error.textContent = '';
    buttons.forEach((button) => { button.disabled = true; });
    try {
      await decide(approve, options);
    } catch (err) {
      error.textContent = err.message;
      buttons.forEach((button) => { button.disabled = false; });
    }
  }

  const meta = [request.requesterName ?? DELETED_PERSON, request.eventName, date.format(new Date(request.createdAt))]
    .filter(Boolean).join(' · ');

  return el('article', { class: 'request' },
    el('header', { class: 'request-head' },
      el('h2', { text: kind.title }),
      el('p', { class: 'request-meta', text: meta }),
    ),
    ...renderDetails(request),
    sharesMemory && el('p', { class: 'request-was', text: sharesMemory }),
    error,
    el('div', { class: 'request-actions' }, ...buttons),
  );
}

function renderDetails(request) {
  if (request.kind === 'event_edit') {
    return eventChangeRows(request).map(([label, current, suggested]) =>
      el('div', { class: 'request-block is-new' },
        el('h3', { text: label }),
        el('p', { class: 'request-was', text: `Now: ${current}` }),
        el('p', { class: 'memory-text', text: suggested }),
      ));
  }
  if (request.kind === 'edit') return [changesBlock(request)];
  return [
    block('Memory', request.memoryText, request.memoryAuthor ?? DELETED_PERSON),
    request.reason && block('Reason', request.reason),
  ];
}

// The memory with the suggested edit marked on it: added words highlighted, removed words crossed out.
function changesBlock(request) {
  const marked = diffText(request.memoryText, request.newText).map(({ text, change }) => {
    if (change === 'same') return text;
    const [lead, core, trail] = splitSpaces(text);
    return [lead, el(change === 'added' ? 'ins' : 'del', { text: core }), trail];
  });
  return el('div', { class: 'request-block is-new' },
    el('h3', { text: `Changes to ${request.memoryAuthor ?? DELETED_PERSON}’s memory` }),
    el('p', { class: 'memory-text' }, ...marked),
  );
}

function block(heading, text, byline = null, highlighted = false) {
  return el('div', { class: highlighted ? 'request-block is-new' : 'request-block' },
    el('h3', { text: byline ? `${heading} (by ${byline})` : heading }),
    el('p', { class: 'memory-text', text }),
  );
}
