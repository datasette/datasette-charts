"""
Navigating from a chart: picking a mark filters the table to its rows.

The chart type says what its marks stand for, as ``dimensions``. The browser
turns a selection into the table page's own filters, in static/navigate.js.
The test that matters most here checks the two against each other: for every
mark of a chart, the filtered table has exactly the rows the mark counted.
"""

import json
import pathlib
import shutil
import subprocess
import urllib.parse

import pytest

from datasette_charts.navigation import filter_column, focus_filters

STATIC = pathlib.Path(__file__).parent.parent / "datasette_charts" / "static"
needs_node = pytest.mark.skipif(shutil.which("node") is None, reason="needs node")


def node(script, payload=None):
    "Runs a script with navigate.js imported as `navigate`, and returns its JSON"
    source = f"""
    import * as navigate from {json.dumps((STATIC / "navigate.js").as_uri())};
    const payload = {json.dumps(payload)};
    {script}
    """
    run = subprocess.run(
        ["node", "--input-type=module", "-e", source],
        capture_output=True,
        text=True,
        check=False,
    )
    assert run.returncode == 0, run.stderr
    return json.loads(run.stdout)


async def chart(ds, table, spec, filters=None, focus=False):
    source = {"kind": "table", "table": table}
    if filters:
        source["filters"] = filters
    params = {"source": json.dumps(source), "spec": json.dumps(spec)}
    if focus:
        params["focus"] = "1"
    response = await ds.client.get(
        "/shop/-/charts/data.json?" + urllib.parse.urlencode(params)
    )
    data = response.json()
    assert data["ok"], data
    return data


async def count(ds, table, pairs):
    query = urllib.parse.urlencode(
        [*map(tuple, pairs), ("_size", "0"), ("_extra", "count")]
    )
    response = await ds.client.get(f"/shop/{table}.json?{query}")
    assert response.status_code == 200, response.text
    return response.json()["count"]


def spec(type, **encoding):
    return {"v": 1, "type": type, "encoding": encoding}


COUNT = {"aggregate": "count"}

# --- What the server says -------------------------------------------------------


@pytest.mark.asyncio
async def test_a_table_chart_says_what_its_marks_stand_for(ds):
    data = await chart(ds, "places", spec("bar", x={"column": "fuel"}, y=COUNT))
    assert data["navigation"] == {
        "path": "/shop/places",
        "filters": [],
        "dimensions": {"x": {"kind": "category", "column": "fuel"}},
        "focusable": [],
        "selected": [],
    }


@pytest.mark.asyncio
async def test_a_query_chart_cannot_be_navigated(ds):
    source = {"kind": "query", "sql": "select fuel from places"}
    params = {
        "source": json.dumps(source),
        "spec": json.dumps(spec("bar", x={"column": "fuel"}, y=COUNT)),
    }
    response = await ds.client.get(
        "/shop/-/charts/data.json?" + urllib.parse.urlencode(params)
    )
    data = response.json()
    assert data["ok"], data
    assert "navigation" not in data


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "chart_spec,table,expected",
    [
        (
            spec("line", x={"column": "created_at", "timeUnit": "month"}, y=COUNT),
            "orders",
            {
                "x": {
                    "kind": "time",
                    "column": "created_at",
                    "unit": "month",
                    "temporal": "iso_datetime",
                    "separator": " ",
                }
            },
        ),
        (
            spec("histogram", x={"column": "price", "bin": {"start": 0, "step": 10}}),
            "orders",
            {"x": {"kind": "bin", "column": "price", "start": 0, "step": 10}},
        ),
        (
            spec(
                "map",
                latitude={"column": "latitude"},
                longitude={"column": "longitude"},
            ),
            "places",
            {
                "latitude": {"kind": "number", "column": "latitude"},
                "longitude": {"kind": "number", "column": "longitude"},
            },
        ),
        (
            spec(
                "stacked_bar",
                x={"column": "status"},
                series={"column": "is_gift"},
                y=COUNT,
            ),
            "orders",
            {
                "x": {"kind": "category", "column": "status"},
                "series": {"kind": "category", "column": "is_gift"},
            },
        ),
    ],
)
async def test_dimensions(ds, chart_spec, table, expected):
    dimensions = (await chart(ds, table, chart_spec))["navigation"]["dimensions"]
    for channel, dimension in expected.items():
        for key, value in dimension.items():
            assert dimensions[channel][key] == value, (channel, key)


# --- A chart of a category the page is filtered on -------------------------------


def test_focus_filters_are_the_ones_on_a_category_the_chart_shows():
    dimensions = {
        "x": {"kind": "category", "column": "fuel"},
        "y": {"kind": "number", "column": "capacity_mw"},
    }
    filters = (
        ("_search", "plant"),
        ("capacity_mw__gt", "5"),
        ("fuel", "Solar"),
        ("fuel__contains", "o"),
        ("fuel__notin", "Gas,Oil"),
        ("name", "Plant 3"),
    )
    focus, rest = focus_filters(dimensions, filters)
    assert focus == (("fuel", "Solar"), ("fuel__notin", "Gas,Oil"))
    assert rest == (
        ("_search", "plant"),
        ("capacity_mw__gt", "5"),
        ("fuel__contains", "o"),
        ("name", "Plant 3"),
    )


def test_filter_column():
    assert filter_column("fuel") == ("fuel", "exact")
    assert filter_column("fuel__notin") == ("fuel", "notin")
    assert filter_column("_sort") == (None, None)
    assert filter_column("_odd__exact") == ("_odd", "exact")


@pytest.mark.asyncio
async def test_a_focused_chart_shows_every_value_and_says_which_are_picked(ds):
    bars = spec("bar", x={"column": "fuel"}, y=COUNT)
    filters = [["built_year__gte", "2000"], ["fuel", "Solar"]]
    plain = await chart(ds, "places", bars, filters)
    # Unless asked, a chart shows the page's rows: here, one bar
    assert [row[0] for row in plain["rows"]] == ["Solar"]
    assert plain["navigation"]["selected"] == []
    # ... and says which filters it could show every value for instead
    assert plain["navigation"]["focusable"] == [["fuel", "Solar"]]

    focused = await chart(ds, "places", bars, filters, focus=True)
    assert len(focused["rows"]) == 6
    assert focused["navigation"]["selected"] == [["fuel", "Solar"]]
    # The page's filters are still all there, for building links from
    assert focused["navigation"]["filters"] == filters
    # ... and the other filter still applies to the chart's rows
    since_2000 = await count(ds, "places", [("built_year__gte", "2000")])
    assert sum(row[2] for row in focused["rows"]) == since_2000


@pytest.mark.asyncio
async def test_focus_leaves_a_chart_of_other_columns_alone(ds):
    line = spec("line", x={"column": "built_year", "timeUnit": "decade"}, y=COUNT)
    data = await chart(ds, "places", line, [["fuel", "Solar"]], focus=True)
    assert data["navigation"]["selected"] == []
    assert data["navigation"]["focusable"] == []
    assert sum(row[1] for row in data["rows"]) == 50


# --- The browser's half: selections to filters -----------------------------------


@needs_node
def test_filter_urls():
    navigation = {
        "path": "/shop/places",
        "filters": [["built_year__gte", "2000"], ["fuel", "Solar"]],
        "dimensions": {
            "x": {"kind": "category", "column": "fuel"},
            "t": {
                "kind": "time",
                "column": "opened",
                "unit": "month",
                "temporal": "iso_datetime",
                "separator": " ",
            },
            "h": {
                "kind": "time",
                "column": "opened",
                "unit": "hour",
                "temporal": "iso_datetime",
                "separator": " ",
            },
            "u": {
                "kind": "time",
                "column": "stamp",
                "unit": "day",
                "temporal": "unix_seconds",
            },
            "y": {
                "kind": "time",
                "column": "built_year",
                "unit": "decade",
                "temporal": "year",
            },
            "b": {
                "kind": "bin",
                "column": "price",
                "start": 0,
                "step": 0.1,
                "count": 5,
            },
            "e": {"kind": "bin", "column": "size", "edges": [1, 10, 100]},
            "lat": {"kind": "number", "column": "latitude"},
            "odd": {"kind": "category", "column": "_odd__name"},
        },
        "selected": [["fuel", "Solar"]],
    }
    selections = [
        {"x": "Wind"},
        {"x": None},
        {"x": {"not": ["Solar", "Wind"]}},
        {"x": {"not": ["Solar", "a,b", 3]}},
        {"t": "2024-03"},
        {"t": ["2024-11", "2025-01"]},
        {"h": "2024-03-01T10"},
        {"u": "2024-03-01"},
        {"y": 1990},
        {"b": 3},
        {"b": [-1, 1]},
        {"b": 5},
        {"e": 0},
        {"e": [1, 2]},
        {"lat": [53.4, 50.1]},
        {"lat": [50, 60, "lt"]},
        {"odd": "x"},
        {"x": "Wind", "b": 0},
        # Picking what is already picked takes the filter off
        {"x": "Solar"},
        {"nope": 1},
    ]
    urls = node(
        """
        console.log(JSON.stringify(payload.selections.map((selection) =>
          navigate.filterUrl(payload.navigation, selection))));
        """,
        {"navigation": navigation, "selections": selections},
    )
    base = "/shop/places?built_year__gte=2000"
    assert [url and urllib.parse.unquote_plus(url) for url in urls] == [
        f"{base}&fuel=Wind",
        f"{base}&fuel__isnull=1",
        f"{base}&fuel__notin=Solar,Wind",
        f'{base}&fuel__notin=["Solar","a,b",3]',
        f"{base}&fuel=Solar&opened__gte=2024-03-01&opened__lt=2024-04-01",
        f"{base}&fuel=Solar&opened__gte=2024-11-01&opened__lt=2025-02-01",
        f"{base}&fuel=Solar&opened__gte=2024-03-01 10:00&opened__lt=2024-03-01 11:00",
        f"{base}&fuel=Solar&stamp__gte=1709251200&stamp__lt=1709337600",
        "/shop/places?fuel=Solar&built_year__gte=1990&built_year__lt=2000",
        f"{base}&fuel=Solar&price__gte=0.3&price__lt=0.4",
        f"{base}&fuel=Solar&price__lt=0.2",
        f"{base}&fuel=Solar&price__gte=0.5",
        f"{base}&fuel=Solar&size__gte=1&size__lt=10",
        f"{base}&fuel=Solar&size__gte=10",
        f"{base}&fuel=Solar&latitude__gte=50.1&latitude__lte=53.4",
        f"{base}&fuel=Solar&latitude__gte=50&latitude__lt=60",
        f"{base}&fuel=Solar&_odd__name__exact=x",
        f"{base}&fuel=Wind&price__gte=0&price__lt=0.1",
        base,
        None,
    ]


@needs_node
def test_the_next_chart_has_its_time_unit_and_bins_chosen_again():
    result = node(
        """
        const { navigation, spec } = payload;
        const after = (selection) =>
          JSON.parse(decodeURIComponent(navigate.filterUrl(navigation, selection, { spec }).split("#chart=")[1]));
        console.log(JSON.stringify([after({ x: "2024-03" }), after({ series: "a" })]));
        """,
        {
            "navigation": {
                "path": "/shop/orders",
                "filters": [],
                "dimensions": {
                    "x": {
                        "kind": "time",
                        "column": "created_at",
                        "unit": "month",
                        "temporal": "iso_date",
                    },
                    "series": {"kind": "category", "column": "status"},
                },
                "selected": [],
            },
            "spec": spec(
                "line",
                x={"column": "created_at", "timeUnit": "month"},
                series={"column": "status"},
            ),
        },
    )
    assert result[0]["encoding"]["x"] == {"column": "created_at"}
    # Picking a category leaves the time axis as it was
    assert result[1]["encoding"]["x"] == {"column": "created_at", "timeUnit": "month"}


@needs_node
def test_is_selected():
    navigation = {
        "path": "/shop/places",
        "filters": [],
        "dimensions": {
            "x": {"kind": "category", "column": "fuel"},
            "series": {"kind": "category", "column": "status"},
        },
        "selected": [["fuel__in", "Solar,Wind"]],
    }
    selections = [
        {"x": "Solar"},
        {"x": "Gas"},
        {"x": None},
        # Other, with Solar and Wind both kept: nothing picked is in it
        {"x": {"not": ["Solar", "Wind", "Gas"]}},
        # Other holds Wind
        {"x": {"not": ["Solar", "Gas"]}},
        # No filter is about the series
        {"series": "paid"},
        {"x": "Wind", "series": "paid"},
    ]
    result = node(
        """
        console.log(JSON.stringify(payload.selections.map((selection) =>
          navigate.isSelected(payload.navigation, selection))));
        """,
        {"navigation": navigation, "selections": selections},
    )
    assert result == [True, False, False, False, True, None, True]


@needs_node
def test_describe_filters():
    result = node(
        """
        console.log(JSON.stringify(navigate.describeFilters(payload).map((filter) => filter.text)));
        """,
        [
            ["_search", "storm"],
            ["cost__gte", "100"],
            ["cost__lt", "200"],
            ["fuel", "Solar"],
            ["fuel__notin", "a,b,c,d,e"],
            ["lat__gte", "1"],
            ["lat__lte", "2"],
            ["status__isnull", "1"],
        ],
    )
    assert result == [
        "search: storm",
        "cost: 100 up to 200",
        "fuel = Solar",
        "fuel not in a, b, c and 2 more",
        "lat: 1 to 2",
        "status is empty",
    ]


# --- The two halves together -----------------------------------------------------
# What each renderer picks for a mark, and the number the mark shows

PICK = {
    "bar": """(d, kept) => ({ selection: { x: d.is_other ? { not: kept.key } : d.key }, value: d.value })""",
    "line": """(d) => ({ selection: { x: d.bucket }, value: d.value })""",
    "histogram": """(d) => ({ selection: { x: d.bucket }, value: d.n })""",
    "calendar_heatmap": """(d) => ({ selection: { x: d.day }, value: d.value })""",
    "stacked_bar": """(d, kept, dimensions) => ({
      selection: {
        x: dimensions.x.kind === "time" ? d.key : d.key_is_other ? { not: kept.key } : d.key,
        series: d.series_is_other ? { not: kept.series } : d.series,
      },
      value: d.value,
    })""",
}

EXACT = [
    ("orders", spec("bar", x={"column": "status"}, y=COUNT)),
    ("orders", spec("bar", x={"column": "customer_id"}, y=COUNT)),
    ("orders", spec("bar", x={"column": "is_gift"}, y=COUNT)),
    ("places", spec("bar", x={"column": "fuel", "limit": 3, "other": True}, y=COUNT)),
    ("orders", spec("line", x={"column": "created_at", "timeUnit": "month"}, y=COUNT)),
    ("orders", spec("line", x={"column": "created_at", "timeUnit": "week"}, y=COUNT)),
    (
        "orders",
        spec("line", x={"column": "created_at", "timeUnit": "quarter"}, y=COUNT),
    ),
    ("orders", spec("line", x={"column": "created_at", "timeUnit": "day"}, y=COUNT)),
    ("orders", spec("line", x={"column": "shipped_at", "timeUnit": "day"}, y=COUNT)),
    ("places", spec("line", x={"column": "built_year", "timeUnit": "decade"}, y=COUNT)),
    ("places", spec("line", x={"column": "built_year", "timeUnit": "year"}, y=COUNT)),
    ("readings", spec("line", x={"column": "day", "timeUnit": "week"}, y=COUNT)),
    ("readings", spec("calendar_heatmap", x={"column": "day"}, y=COUNT)),
    ("orders", spec("histogram", x={"column": "price"})),
    (
        "orders",
        spec("histogram", x={"column": "price", "bin": {"start": 20, "step": 7.5}}),
    ),
    (
        "places",
        {**spec("histogram", x={"column": "capacity_mw"}), "options": {"scale": "log"}},
    ),
    (
        "orders",
        spec(
            "stacked_bar", x={"column": "status"}, series={"column": "is_gift"}, y=COUNT
        ),
    ),
    (
        "orders",
        spec(
            "stacked_bar",
            x={"column": "created_at", "timeUnit": "quarter"},
            series={"column": "customer_id", "limit": 2, "other": True},
            y=COUNT,
        ),
    ),
]


@needs_node
@pytest.mark.asyncio
@pytest.mark.parametrize(
    "table,chart_spec",
    EXACT,
    ids=[
        "{}:{}:{}".format(
            chart_spec["type"],
            chart_spec["encoding"]["x"]["column"],
            chart_spec["encoding"]["x"].get("timeUnit", ""),
        )
        for _, chart_spec in EXACT
    ],
)
async def test_the_filtered_table_has_the_rows_the_mark_counted(ds, table, chart_spec):
    data = await chart(ds, table, chart_spec)
    marks = node(
        f"""
        const {{ columns, rows, navigation }} = payload;
        const data = rows.map((row) => Object.fromEntries(columns.map((name, i) => [name, row[i]])));
        const kept = {{
          key: [...new Set(data.filter((d) => !(d.is_other || d.key_is_other)).map((d) => d.key))],
          series: [...new Set(data.filter((d) => !d.series_is_other).map((d) => d.series))],
        }};
        const pick = {PICK[chart_spec["type"]]};
        console.log(JSON.stringify(data.map((d) => {{
          const {{ selection, value }} = pick(d, kept, navigation.dimensions);
          const found = navigate.selectionFilters(navigation.dimensions, selection);
          return {{ pairs: found && found.pairs, value, selection }};
        }})));
        """,
        data,
    )
    assert marks
    for mark in marks:
        assert mark["pairs"], mark
        assert await count(ds, table, mark["pairs"]) == mark["value"], mark
