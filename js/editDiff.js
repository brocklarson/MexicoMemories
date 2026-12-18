// Works out which words of a memory each editor added.
//
// A memory's versions are its wordings in order: the first is the starting text, and each
// later one is the text after one approved edit. Comparing neighbours word by word shows
// which words an edit added; every other word keeps the owner it already had.

const words = (text) => text.match(/\S+/g) ?? [];

/** For each word of `next`, the index of the matching word in `prev` (longest common subsequence). */
function matchWords(prev, next) {
  const width = next.length + 1;
  const table = new Uint16Array((prev.length + 1) * width);
  for (let i = prev.length - 1; i >= 0; i--) {
    for (let j = next.length - 1; j >= 0; j--) {
      table[i * width + j] = prev[i] === next[j]
        ? table[(i + 1) * width + j + 1] + 1
        : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
  }
  const matches = new Map();
  let i = 0;
  let j = 0;
  while (i < prev.length && j < next.length) {
    if (prev[i] === next[j]) matches.set(j++, i++);
    else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) i++;
    else j++;
  }
  return matches;
}

/** The editor id that added each word of the last version (null = part of the starting text). */
function wordOwners(versions) {
  let before = words(versions[0].body);
  let owners = before.map(() => null);
  for (const { body, editorId } of versions.slice(1)) {
    const after = words(body);
    const matches = matchWords(before, after);
    owners = after.map((_, index) => (matches.has(index) ? owners[matches.get(index)] : editorId));
    before = after;
  }
  return owners;
}

/**
 * Split the memory's text into runs: [{ text, owner }]. `owner` is an editor id, or null
 * for words from the starting text. Spaces between two words of one owner join that run.
 * `versions` is [{ editorId, body }], oldest first, ending with the current text.
 */
export function attributeText(versions) {
  const text = versions.at(-1).body;
  const owners = wordOwners(versions);
  const tokens = text.match(/\s+|\S+/g) ?? [];

  let wordIndex = 0;
  const wordOwner = tokens.map((token) => (/\s/.test(token[0]) ? undefined : owners[wordIndex++]));

  const runs = [];
  tokens.forEach((token, index) => {
    let owner = wordOwner[index];
    if (owner === undefined) {
      // A space belongs to an owner only when the words on both sides do.
      const before = wordOwner.slice(0, index).findLast((o) => o !== undefined);
      const after = wordOwner.slice(index + 1).find((o) => o !== undefined);
      owner = before === after ? before ?? null : null;
    }
    const last = runs.at(-1);
    if (last && last.owner === owner) last.text += token;
    else runs.push({ text: token, owner });
  });
  return runs;
}
