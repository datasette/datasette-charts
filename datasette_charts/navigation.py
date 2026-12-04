"""
Navigating the data from a chart: a click on a bar, or a drag across a line
chart or a map, filters the table to the rows behind it.

A chart's rows are already aggregated, so only the chart type knows which
rows of the source a mark stands for. It says so with *dimensions*: for each
channel a mark can be picked on, the source column behind it and how that
column was turned into the mark. ``compile()`` returns them on its
``CompiledQuery``, keyed by channel name:

    dimensions={
        "x": time_dimension(column, dimension),
        "series": category_dimension(series_column),
    }

The browser turns a selection, such as ``{"x": "2024-03"}``, into the table
page's own filters (``?created__gte=2024-03-01&created__lt=2024-04-01``) and
goes there. Nothing here builds SQL, and nothing new is trusted: the result
is a table URL that anyone could have typed.

Only table sources can be navigated, since only a table page has filters.
"""

from __future__ import annotations

# The lookups that pick whole values of a column. A chart of a category
# keeps showing every value while one of these filters the page, with the
# values picked highlighted: the chart is then the control for that filter.
FOCUS_LOOKUPS = ("exact", "not", "in", "notin", "isnull", "notnull")


def category_dimension(column: str) -> dict:
    "Each mark is one value of the column: picking it is ``?column=value``"
    return {"kind": "category", "column": column}


def time_dimension(column: str, dimension: dict, sample: str | None = None) -> dict:
    """
    Each mark is a time bucket, labelled as ``time_bucket_sql()`` labels them.
    ``dimension`` is what ``temporal_dimension()`` returned. ``sample`` is any
    value of the column, to tell ``2024-03-01T10:00`` from ``2024-03-01 10:00``.
    """
    separator = "T"
    if isinstance(sample, str) and len(sample) > 10 and sample[10] == " ":
        separator = " "
    return {
        "kind": "time",
        "column": column,
        "unit": dimension["unit"],
        "temporal": dimension["kind"],
        "separator": separator,
    }


def temporal_sample(profile, column: str) -> str | None:
    "The earliest value of a temporal column, as the profile recorded it"
    profiled = profile.column(column) if profile else None
    if profiled is None or not profiled.temporal:
        return None
    return profiled.temporal.min


def bin_dimension(column: str, bins: dict) -> dict:
    """
    Each mark is a numbered bin: ``start + n * step`` up to the next one, with
    bin -1 for everything below ``start`` and bin ``count`` for everything
    from the end of the last bin up.
    """
    return {
        "kind": "bin",
        "column": column,
        "start": bins["start"],
        "step": bins["step"],
        "count": bins["count"],
    }


def edges_dimension(column: str, edges: list) -> dict:
    "Numbered bins between edges: bin n runs from edges[n] to edges[n + 1]"
    return {"kind": "bin", "column": column, "edges": list(edges)}


def number_dimension(column: str) -> dict:
    "The column's own numbers, such as a latitude: a range of them is picked"
    return {"kind": "number", "column": column}


def span_dimension(start: str, end: str, unit: str) -> dict:
    """
    Each row runs from its ``start`` column to its ``end`` column, and a time
    bucket stands for the rows active in it. No column filter can say that
    (it needs an "or"), so picking buckets is ``?_active=``: see
    ``datasette_charts.filters.active_filters``.
    """
    return {"kind": "span", "column": start, "end": end, "unit": unit}


def filter_column(key: str) -> tuple:
    "(column, lookup) for a query string key, or (None, None) for ?_special="
    if key.startswith("_") and "__" not in key:
        return None, None
    if "__" in key:
        column, lookup = key.rsplit("__", 1)
        return column, lookup
    return key, "exact"


def focus_filters(dimensions: dict | None, filters) -> tuple:
    """
    Splits a table's filters into (focus, rest). The focus filters pick
    values of a column that one of the chart's category dimensions shows, so
    the chart can show every value and highlight the ones picked.
    """
    columns = {
        dimension["column"]
        for dimension in (dimensions or {}).values()
        if dimension.get("kind") == "category"
    }
    focus, rest = [], []
    for key, value in filters or ():
        column, lookup = filter_column(key)
        if column in columns and lookup in FOCUS_LOOKUPS:
            focus.append((key, value))
        else:
            rest.append((key, value))
    return tuple(focus), tuple(rest)
