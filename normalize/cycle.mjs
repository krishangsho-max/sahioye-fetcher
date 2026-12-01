import { createHash } from "node:crypto";
import * as sarkariresult from "../adapters/sarkariresult.mjs";
import { matchLabel, suggestField } from "./labels.mjs";

const { canonicalUrl } = sarkariresult;

export class InvalidRecord extends Error {}

const dateLabels = {
  notification: "Notification date", "apply-start": "Application start",
  "apply-end": "Application deadline", "fee-end": "Fee payment deadline",
  exam: "Exam date", "admit-card": "Admit card date"
};

const months = ["january", "february", "march", "april", "may", "june", "july", "august",
  "september", "october", "november", "december"];

export function day(raw) {
  const written = raw.match(/^(\d{1,2})(?:st|nd|rd|th)? ([a-z]+) (\d{4})$/i);
  if (written) {
    const month = months.indexOf(written[2].toLowerCase()) + 1;
    if (month) raw = `${written[1]}/${month}/${written[3]}`;
  }
  const parts = raw.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})$/);
  const iso = parts ? [parts[3], parts[2].padStart(2, "0"), parts[1].padStart(2, "0")].join("-") : raw;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || new Date(iso).toJSON()?.slice(0, 10) !== iso) {
    throw new InvalidRecord("Expected a real calendar date");
  }
  return iso;
}

function number(raw, limit) {
  const clean = raw.replace(/^(?:₹|Rs\.?)\s*/i, "").replace(/\s*(?:\/-|rupees?|years?)$/i, "").trim();
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3})(?:\.00)?$/.test(clean)) {
    throw new InvalidRecord("Expected a whole number");
  }
  const value = Number(clean.replaceAll(",", ""));
  if (value < 0 || value > limit) throw new InvalidRecord("Value outside allowed range");
  return value;
}

export function assertEvidence(snapshotText, rawValues) {
  for (const raw of Object.values(rawValues)) {
    if (!raw || !snapshotText.includes(raw)) throw Error("Value missing from snapshot");
  }
}

function cycleIdentity(item, found, noticeNumber) {
  const years = [...new Set(item.title.match(/\b20\d{2}\b/g))];
  if (found.board === "ssc" && years.length === 1) return {
    id: `${found.exam_id}-${years[0]}`, year: Number(years[0]), rawYear: years[0]
  };
  const cenPattern = /\bCEN\s+(?:No\.?\s*)?(\d{2})\s*[/\-]\s*(20\d{2})\b/i;
  const titleCen = item.title.match(cenPattern);
  const tableCen = noticeNumber?.match(cenPattern);
  if (titleCen && tableCen && (titleCen[1] !== tableCen[1] || titleCen[2] !== tableCen[2])) {
    throw new InvalidRecord("Cycle year or CEN is ambiguous");
  }
  const cen = titleCen ?? tableCen;
  if (found.board === "rrb" && cen) return {
    id: `${found.exam_id}-cen-${cen[1]}-${cen[2]}`, year: Number(cen[2]), rawYear: cen[2], rawCen: cen[0]
  };
  throw new InvalidRecord("Cycle year or CEN is ambiguous");
}

export function normalize(page, item, exams, run, adapter = sarkariresult) {
  const parsed = adapter.parse(page);
  run.snapshot_hash = createHash("sha256").update(page.html).digest("hex");
  const found = adapter.match(item, exams);
  const values = new Map();
  const suggestions = new Map();
  for (const { section, label, raw_value } of parsed.triples) {
    const field = matchLabel(section, label);
    if (!field) {
      run.unmapped_labels.push(label);
      const suggested_field = suggestField(section, label);
      const key = JSON.stringify([section, label]);
      const suggestion = suggestions.get(key) ?? {
        label_seen: label, sample_values: [], source_urls: [page.url], suggested_field
      };
      if (!suggestion.sample_values.includes(raw_value)) suggestion.sample_values.push(raw_value);
      suggestions.set(key, suggestion);
      continue;
    }
    if (/^(?:to be announced|not announced|available soon|जल्द जारी)$/i.test(raw_value)) continue;
    if (values.has(field) && values.get(field) !== raw_value) throw new InvalidRecord(`Ambiguous field ${field}`);
    values.set(field, raw_value);
  }
  run.unmapped_labels = [...new Set(run.unmapped_labels)];
  if (!found || found.board !== item.board) {
    run.unmapped_labels.push(item.title);
    throw new InvalidRecord("Exam requires a catalog match");
  }
  const exam = exams.find(entry => entry.id === found.exam_id);
  const { id, year, rawYear, rawCen } = cycleIdentity(item, found, values.get("notice-number"));
  const dateValue = values.get("notification") ?? (new Set(parsed.timestamps).size === 1 ? parsed.timestamps[0] : undefined);
  if (!dateValue) throw new InvalidRecord("Source date is missing from snapshot");
  const evidence = { "cycle.year": rawYear, "documents[0].pdf_date": dateValue };
  if (rawCen) evidence["cycle.id"] = rawCen;
  const document = {
    pdf_url: canonicalUrl(page.url), pdf_title: `${exam.name.en} ${year} source`,
    pdf_date: day(/^\d{4}-\d{2}-\d{2}T/.test(dateValue) ? dateValue.slice(0, 10) : dateValue), dates: []
  };
  const age = {};
  for (const [field, raw] of values) {
    if (Object.hasOwn(dateLabels, field)) {
      document.dates.push({ kind: field, label_en: dateLabels[field], start: day(raw) });
      evidence[`documents[0].dates.${field}.start`] = raw;
    } else if (field === "vacancies.total") {
      document.vacancies = { total: number(raw, 200000) };
      evidence[`documents[0].${field}`] = raw;
    } else if (field === "fee.general") {
      document.fee = { general: number(raw, 5000) };
      evidence[`documents[0].${field}`] = raw;
    } else if (field.startsWith("age.")) {
      const key = field.slice(4);
      age[key] = key === "as_on" ? day(raw) : number(raw, 200);
    }
  }
  if (Object.keys(age).length === 3) {
    document.age = age;
    for (const key of Object.keys(age)) evidence[`documents[0].age.${key}`] = values.get(`age.${key}`);
  }
  const start = document.dates.find(date => date.kind === "apply-start")?.start;
  const end = document.dates.find(date => date.kind === "apply-end")?.start;
  if (start && end && end < start) throw new InvalidRecord("Application deadline precedes application start");
  assertEvidence(parsed.snapshotText, evidence);
  for (const [field, raw] of Object.entries(evidence)) {
    const at = parsed.snapshotText.indexOf(raw);
    run.snippets[field] = parsed.snapshotText.slice(Math.max(0, at - 20), at + Math.min(raw.length, 100) + 20);
    run.field_sources[field] = page.url;
  }
  run.fields_found = document.dates.length + Number(!!document.fee) +
    Number(!!document.vacancies) + (document.age ? 3 : 0);
  if (!run.fields_found) throw new InvalidRecord("No publishable fields");
  const file = {
    version: 1, source_type: "competitor", exam: null,
    cycle: { id, exam: exam.id, year, name_en: `${exam.name.en} ${year}`, name_hi: `${exam.name.hi} ${year}` },
    documents: [document], notices: [], extra_facts: [], tables: [], pattern: [], syllabus: null
  };
  const official = found.board === "ssc" ? /(^|\.)(ssc\.gov\.in|nic\.in)$/ : /(^|\.)(rrb[a-z0-9-]*\.gov\.in|indianrailways\.gov\.in|nic\.in)$/;
  const official_links = Object.fromEntries(Object.entries(parsed.links)
    .filter(([, url]) => url && official.test(new URL(url).hostname)));
  return { file, suggestions: [...suggestions.values()], official_links };
}
