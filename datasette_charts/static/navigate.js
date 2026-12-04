// datasette-charts: turning what was picked on a chart into table filters.
//
// A chart type's compile() says what each channel's marks stand for, as
// `dimensions` (datasette_charts/navigation.py). A renderer says what was
// picked, as a selection keyed by channel:
//
//   {x: "Solar"}                      one value of a category
//   {x: null}                         the rows with no value
//   {x: {not: ["Solar", "Hydro"]}}    "Other": every value but these
//   {x: "2024-03"}                    one time bucket, by label or Date
//   {x: [from, to]}                   a run of time buckets, both included
//   {x: 4} or {x: [2, 6]}             a numbered bin, or a run of them
//   {latitude: [50.1, 53.4]}          a range of a column's own numbers
//   {start: [from, to]}               the rows active in a run of time buckets
//   {x: "Solar", series: "China"}     several at once: all must hold
//
// Everything here is pure: no DOM, nothing fetched. The result is a table
// page's own query string, so nothing new is trusted - it is a URL anyone
// could have typed.

import { bucketToDate, bucketLabel, stepDate, fmtBucket, fmt } from "./renderers/common.js";

const FRAGMENT = "#chart=";
const tidy = (value) => Number(Number(value).toPrecision(12));

// --- Query string keys ----------------------------------------------------------

// {column, lookup} for a key such as "price__gt", or null for ?_sort= and
// the like. The same rule Datasette's table page uses.
export function filterColumn(key) {
  if (key.startsWith("_") && !key.includes("__")) return null;
  const at = key.lastIndexOf("__");
  if (at > 0) return { column: key.slice(0, at), lookup: key.slice(at + 2) };
  return { column: key, lookup: "exact" };
}

function filterKey(column, lookup) {
  // ?column=value is the plain way to write an exact match, where the
  // column's name allows it
  if (lookup === "exact" && !column.startsWith("_") && !column.includes("__")) return column;
  return `${column}__${lookup}`;
}

function listValue(values) {
  const plain = values.every(
    (value) => typeof value === "string" && value !== "" && !/[,\[]/.test(value) && value === value.trim()
  );
  return plain ? values.join(",") : JSON.stringify(values);
}

function parseList(value) {
  if (value.startsWith("[")) {
    try {
      return JSON.parse(value).map(String);
    } catch (e) {
      // Not JSON after all: a comma separated list that starts with "["
    }
  }
  return value.split(",").map((item) => item.trim());
}

// --- One dimension ----------------------------------------------------------------

const pad = (n, width = 2) => String(n).padStart(width, "0");

function isoDay(date) {
  return `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

// A moment as the column itself writes it, so that comparing text compares time
function momentValue(date, dimension) {
  const kind = dimension.temporal;
  if (kind === "unix_seconds") return String(Math.floor(date.getTime() / 1000));
  if (kind === "unix_ms") return String(date.getTime());
  if (kind === "year") return String(date.getUTCFullYear());
  const day = isoDay(date);
  if (kind === "iso_date" || (!date.getUTCHours() && !date.getUTCMinutes())) return day;
  return `${day}${dimension.separator || "T"}${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
}

function bucketStart(value, unit) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  return bucketToDate(value, unit);
}

function timePairs(dimension, value) {
  const [first, last] = Array.isArray(value) ? value : [value, value];
  const start = bucketStart(first, dimension.unit);
  const lastStart = bucketStart(last, dimension.unit);
  if (!start || !lastStart || lastStart < start) return null;
  const end = stepDate(lastStart, dimension.unit);
  const column = dimension.column;
  const one = start.getTime() === lastStart.getTime();
  const text = one
    ? fmtBucket(start, dimension.unit)
    : `${fmtBucket(start, dimension.unit)} to ${fmtBucket(lastStart, dimension.unit)}`;
  if (dimension.temporal === "year" && end.getUTCFullYear() - start.getUTCFullYear() === 1) {
    return { pairs: [[filterKey(column, "exact"), momentValue(start, dimension)]], text: `${column}: ${text}` };
  }
  return {
    pairs: [
      [filterKey(column, "gte"), momentValue(start, dimension)],
      [filterKey(column, "lt"), momentValue(end, dimension)],
    ],
    text: `${column}: ${text}`,
  };
}

// The values a numbered bin runs between: null for an open end
function binEdges(dimension, index) {
  if (dimension.edges) {
    const edges = dimension.edges;
    const last = edges.length - 1;
    if (index < 0) return [null, edges[0]];
    if (index >= last) return [edges[last], null];
    return [edges[index], edges[index + 1]];
  }
  const { start, step, count } = dimension;
  if (index < 0) return [null, start];
  if (index >= count) return [tidy(start + count * step), null];
  return [tidy(start + index * step), tidy(start + (index + 1) * step)];
}

function rangePairs(column, low, high, upper = "lt") {
  const pairs = [];
  if (low !== null) pairs.push([filterKey(column, "gte"), String(low)]);
  if (high !== null) pairs.push([filterKey(column, upper), String(high)]);
  if (!pairs.length) return null;
  let text = `${fmt(low)} to ${fmt(high)}`;
  if (low === null) text = `under ${fmt(high)}`;
  if (high === null) text = `${fmt(low)} and over`;
  return { pairs, text: `${column}: ${text}` };
}

function binPairs(dimension, value) {
  const [first, last] = Array.isArray(value) ? value : [value, value];
  if (!Number.isInteger(first) || !Number.isInteger(last) || last < first) return null;
  return rangePairs(dimension.column, binEdges(dimension, first)[0], binEdges(dimension, last)[1]);
}

function numberPairs(dimension, value) {
  if (!Array.isArray(value) || value.length < 2) return null;
  const [low, high] = [tidy(Math.min(value[0], value[1])), tidy(Math.max(value[0], value[1]))];
  if (!Number.isFinite(low) || !Number.isFinite(high)) return null;
  // [low, high, "lt"] leaves the top end out, as a bin does
  return rangePairs(dimension.column, low, high, value[2] === "lt" ? "lt" : "lte");
}

function categoryPairs(dimension, value, name) {
  const column = dimension.column;
  if (value === null || value === undefined) {
    return { pairs: [[filterKey(column, "isnull"), "1"]], text: `${column} is empty` };
  }
  if (typeof value === "object") {
    if (!Array.isArray(value.not)) return null;
    const kept = value.not.filter((key) => key !== null && key !== undefined);
    if (!kept.length) return null;
    return { pairs: [[filterKey(column, "notin"), listValue(kept)]], text: `${column}: ${name || "Other"}` };
  }
  return { pairs: [[filterKey(column, "exact"), String(value)]], text: `${column} = ${name || value}` };
}

// ?_active=start,end,unit,first,last: the rows active in a run of buckets.
// Not a column filter, since it takes an "or": the plugin's own.
const ACTIVE = "_active";
const csvField = (text) => (/[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);

function parseCsv(text) {
  const out = [];
  const pattern = /(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g;
  let match;
  while ((match = pattern.exec(text)) && out.length < 8) {
    out.push(match[1] !== undefined ? match[1].replace(/""/g, '"') : match[2]);
    if (pattern.lastIndex >= text.length) break;
  }
  return out;
}

function activeText(unit, first, last) {
  const from = bucketToDate(first, unit);
  const to = bucketToDate(last, unit);
  if (!from || !to) return `active ${first} to ${last}`;
  return first === last ? `active in ${fmtBucket(from, unit)}` : `active ${fmtBucket(from, unit)} to ${fmtBucket(to, unit)}`;
}

function spanPairs(dimension, value) {
  const [first, last] = Array.isArray(value) ? value : [value, value];
  const start = bucketStart(first, dimension.unit);
  const lastStart = bucketStart(last, dimension.unit);
  if (!start || !lastStart || lastStart < start) return null;
  const labels = [bucketLabel(start, dimension.unit), bucketLabel(lastStart, dimension.unit)];
  const columns = [dimension.column, dimension.end].map(csvField).join(",");
  return {
    pairs: [[ACTIVE, `${columns},${dimension.unit},${labels[0]},${labels[1]}`]],
    text: activeText(dimension.unit, ...labels),
    // Picking another run of buckets takes the place of the last one
    replaces: ([key, other]) => key === ACTIVE && other.startsWith(`${columns},`),
  };
}

function dimensionPairs(dimension, value, name) {
  if (!dimension || !dimension.column) return null;
  if (dimension.kind === "category") return categoryPairs(dimension, value, name);
  if (dimension.kind === "time") return timePairs(dimension, value);
  if (dimension.kind === "bin") return binPairs(dimension, value);
  if (dimension.kind === "number") return numberPairs(dimension, value);
  if (dimension.kind === "span") return spanPairs(dimension, value);
  return null;
}

// --- A whole selection ------------------------------------------------------------

// {pairs, columns, text} for a selection, or null if any part of it cannot
// be turned into filters. `names` can give a channel's value a label to show
// in place of the raw value, such as a foreign key's.
export function selectionFilters(dimensions, selection, names = {}) {
  if (!dimensions || !selection) return null;
  const pairs = [];
  const columns = new Set();
  const texts = [];
  const replaced = [];
  for (const [channel, value] of Object.entries(selection)) {
    const found = dimensionPairs(dimensions[channel], value, names[channel]);
    if (!found) return null;
    pairs.push(...found.pairs);
    // A filter of its own leaves the filters on its columns alone
    if (found.replaces) replaced.push(found.replaces);
    else columns.add(dimensions[channel].column);
    texts.push(found.text);
  }
  if (!pairs.length) return null;
  const replaces = (pair) => replaced.some((test) => test(pair));
  return { pairs, columns, replaces, text: texts.join(", ") };
}

// Does one value of a category pass the filters on its column?
function passes(pairs, value) {
  const missing = value === null || value === undefined;
  const text = missing ? null : String(value);
  return pairs.every(([key, wanted]) => {
    const lookup = filterColumn(key).lookup;
    if (lookup === "exact") return !missing && text === wanted;
    if (lookup === "not") return !missing && text !== wanted;
    if (lookup === "in") return !missing && parseList(wanted).includes(text);
    if (lookup === "notin") return !missing && !parseList(wanted).includes(text);
    if (lookup === "isnull") return missing;
    if (lookup === "notnull") return !missing;
    return true;
  });
}

// "Other" stands for every value but the kept ones: it is picked when the
// filters let through a value that is not one of those
function otherPasses(pairs, kept) {
  const keys = new Set(kept.filter((key) => key !== null && key !== undefined).map(String));
  return pairs.every(([key, wanted]) => {
    const lookup = filterColumn(key).lookup;
    if (lookup === "exact") return !keys.has(wanted);
    if (lookup === "in") return parseList(wanted).some((value) => !keys.has(value));
    if (lookup === "isnull") return !kept.some((key) => key === null || key === undefined);
    return true;
  });
}

// For a chart that shows every value of a category the page is filtered on:
// true if the mark for this selection is one of the values picked, false if
// not, and null if no filter is about any of its channels.
export function isSelected(navigation, selection) {
  if (!navigation || !selection || !(navigation.selected || []).length) return null;
  let about = false;
  for (const [channel, value] of Object.entries(selection)) {
    const dimension = navigation.dimensions[channel];
    if (!dimension || dimension.kind !== "category") continue;
    const pairs = navigation.selected.filter(([key]) => {
      const filter = filterColumn(key);
      return filter && filter.column === dimension.column;
    });
    if (!pairs.length) continue;
    about = true;
    const other = value !== null && typeof value === "object";
    if (!(other ? otherPasses(pairs, value.not || []) : passes(pairs, value))) return false;
  }
  return about ? true : null;
}

// Is every channel of the selection a category that is already filtered to
// exactly this? Picking it again then takes the filter off.
function alreadyPicked(navigation, selection) {
  for (const channel of Object.keys(selection)) {
    const dimension = navigation.dimensions[channel];
    if (!dimension || dimension.kind !== "category") return false;
    const has = (navigation.selected || []).some(([key]) => {
      const filter = filterColumn(key);
      return filter && filter.column === dimension.column;
    });
    if (!has) return false;
  }
  return isSelected(navigation, selection) === true;
}

// The spec to show after navigating. A time unit or bins that suited the
// rows before would be too coarse for the few that are left, so a channel
// that was narrowed goes back to having them chosen for it.
export function specAfter(spec, dimensions, selection) {
  const next = JSON.parse(JSON.stringify(spec));
  for (const channel of Object.keys(selection)) {
    const dimension = dimensions[channel];
    const encoding = next.encoding && next.encoding[channel];
    if (!dimension || !encoding || dimension.kind === "category") continue;
    delete encoding.timeUnit;
    if (encoding.bin && ("start" in encoding.bin || "step" in encoding.bin)) delete encoding.bin;
  }
  return next;
}

// The address of the table filtered to a selection, with this chart open
// on it, or null. `query` is the page's query string as [key, value] pairs:
// it defaults to the filters the chart's rows were worked out with.
export function filterUrl(navigation, selection, { spec = null, query = null, names = {} } = {}) {
  if (!navigation) return null;
  const found = selectionFilters(navigation.dimensions, selection, names);
  if (!found) return null;
  const clear = alreadyPicked(navigation, selection);
  const base = (query || navigation.filters || []).filter(([key, value]) => {
    // Another page of the same rows is not a page of the new ones
    if (key === "_next") return false;
    if (found.replaces([key, value])) return false;
    const filter = filterColumn(key);
    return !(filter && found.columns.has(filter.column));
  });
  const pairs = clear ? base : [...base, ...found.pairs];
  // A link to the rows already on the page would go nowhere
  const same = (list) => list.map(([key, value]) => `${key}\u0000${value}`).sort().join("\u0001");
  const before = (query || navigation.filters || []).filter(([key]) => key !== "_next");
  if (same(pairs) === same(before)) return null;
  const search = new URLSearchParams(pairs).toString();
  let url = navigation.path + (search ? `?${search}` : "");
  if (spec) {
    const next = clear ? spec : specAfter(spec, navigation.dimensions, selection);
    url += FRAGMENT + encodeURIComponent(JSON.stringify(next));
  }
  return url;
}

// What following filterUrl() would do, in words
export function filterLabel(navigation, selection, names = {}) {
  if (!navigation) return null;
  const found = selectionFilters(navigation.dimensions, selection, names);
  if (!found) return null;
  return alreadyPicked(navigation, selection) ? `Clear filter: ${found.text}` : `Filter to ${found.text}`;
}

// --- Describing the filters already on the page ---------------------------------

const LOOKUP_WORDS = {
  exact: "=",
  not: "≠",
  gt: ">",
  gte: "≥",
  lt: "<",
  lte: "≤",
  contains: "contains",
  notcontains: "does not contain",
  startswith: "starts with",
  endswith: "ends with",
  like: "like",
  notlike: "not like",
  glob: "glob",
  in: "in",
  notin: "not in",
  date: "on",
};

function describe(key, value) {
  if (key === "_search") return `search: ${value}`;
  if (key.startsWith("_search_")) return `search ${key.slice(8)}: ${value}`;
  if (key === "_where") return `where ${value}`;
  if (key === ACTIVE) {
    const [start, end, unit, first, last] = parseCsv(value);
    return `${activeText(unit, first, last || first)} (${start} to ${end})`;
  }
  const filter = filterColumn(key);
  if (!filter) return `${key}=${value}`;
  const { column, lookup } = filter;
  if (lookup === "isnull") return `${column} is empty`;
  if (lookup === "notnull") return `${column} is not empty`;
  if (lookup === "isblank") return `${column} is blank`;
  if (lookup === "notblank") return `${column} is not blank`;
  if (lookup === "in" || lookup === "notin") {
    const values = parseList(value);
    const shown = values.length > 4 ? `${values.slice(0, 3).join(", ")} and ${values.length - 3} more` : values.join(", ");
    return `${column} ${LOOKUP_WORDS[lookup]} ${shown}`;
  }
  return `${column} ${LOOKUP_WORDS[lookup] || lookup} ${value}`;
}

// The page's filters as things a person can take off: [{text, pairs}].
// A lower and an upper bound on one column are one range.
export function describeFilters(filters) {
  const out = [];
  const used = new Set();
  filters.forEach(([key, value], i) => {
    if (used.has(i)) return;
    const filter = filterColumn(key);
    if (filter && (filter.lookup === "gte" || filter.lookup === "gt")) {
      const j = filters.findIndex(([other], at) => {
        const upper = filterColumn(other);
        return !used.has(at) && at !== i && upper && upper.column === filter.column && (upper.lookup === "lt" || upper.lookup === "lte");
      });
      if (j >= 0) {
        used.add(j);
        // "up to" leaves the top end out
        const to = filterColumn(filters[j][0]).lookup === "lt" ? "up to" : "to";
        out.push({ text: `${filter.column}: ${value} ${to} ${filters[j][1]}`, pairs: [filters[i], filters[j]] });
        return;
      }
    }
    out.push({ text: describe(key, value), pairs: [filters[i]] });
  });
  return out;
}

// A page's query string without some of its [key, value] pairs
export function withoutPairs(query, pairs) {
  const drop = pairs.map(([key, value]) => `${key}\u0000${value}`);
  return query.filter(([key, value]) => {
    if (key === "_next") return false;
    const at = drop.indexOf(`${key}\u0000${value}`);
    if (at < 0) return true;
    drop.splice(at, 1);
    return false;
  });
}
