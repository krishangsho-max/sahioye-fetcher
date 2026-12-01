import labels from "../ref/labels.json" with { type: "json" };

export function normalizeLabel(value) {
  return value.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
}

export function matchLabel(section, label) {
  const key = normalizeLabel(label);
  return Object.entries(labels[section] ?? {}).find(([, aliases]) =>
    aliases.some(alias => normalizeLabel(alias) === key))?.[0];
}

function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 0; i < a.length; i++) {
    const previous = row;
    row = [i + 1];
    for (let j = 0; j < b.length; j++) {
      row.push(Math.min(row[j] + 1, previous[j + 1] + 1, previous[j] + Number(a[i] !== b[j])));
    }
  }
  return row.at(-1);
}

export function suggestField(section, label) {
  const key = normalizeLabel(label);
  const candidates = Object.entries(labels[section] ?? {}).map(([field, aliases]) => [
    field, Math.min(...aliases.map(alias => distance(key, normalizeLabel(alias))))
  ]).sort((a, b) => a[1] - b[1]);
  const [first, second] = candidates;
  return first && first[1] <= Math.min(2, Math.floor(key.length / 4)) &&
    first[1] !== second?.[1] ? first[0] : null;
}
