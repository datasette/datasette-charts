"""
Builds demo/city311.db: three years of service requests to a city's 311
line. The records are made up, but shaped like the real thing, with things
in them to find by filtering from one chart to the next:

- Storms flood the low-lying neighborhoods (January 2023, February 2024)
- A wind storm in March 2023 brings down trees in the west of the city
- Public Works fell behind in the summer of 2023: response times doubled
- Noise complaints come late in the evening, in summer, in a few places
- Illegal dumping in Bayview keeps growing
- People who waited longest are the least satisfied

    python demo/build_demo.py
"""

import datetime
import math
import pathlib
import random
import sqlite3

PATH = pathlib.Path(__file__).parent / "city311.db"
ROWS = 140_000
START = datetime.datetime(2022, 1, 1)
END = datetime.datetime(2024, 12, 31, 23, 59)
random.seed(311)

AGENCIES = [
    "Public Works",
    "Public Utilities",
    "Police (non-emergency)",
    "Recology",
    "Municipal Transportation",
    "Recreation and Parks",
    "Homelessness and Supportive Housing",
]

# name, district, population, latitude, longitude, low-lying, nightlife, west side
NEIGHBORHOODS = [
    ("Mission", "Southeast", 58600, 37.7599, -122.4148, 0, 1, 0),
    ("South of Market", "Downtown", 44300, 37.7785, -122.4056, 1, 1, 0),
    ("Tenderloin", "Downtown", 29700, 37.7847, -122.4145, 0, 1, 0),
    ("Bayview Hunters Point", "Southeast", 37600, 37.7304, -122.3844, 1, 0, 0),
    ("Marina", "North", 24900, 37.8021, -122.4369, 1, 1, 0),
    ("Mission Bay", "Southeast", 13300, 37.7706, -122.3911, 1, 0, 0),
    ("North Beach", "North", 12900, 37.8003, -122.4102, 0, 1, 0),
    ("Chinatown", "Downtown", 14800, 37.7941, -122.4078, 0, 0, 0),
    ("Financial District", "Downtown", 9800, 37.7946, -122.3999, 1, 0, 0),
    ("Castro", "Central", 12400, 37.7609, -122.4350, 0, 1, 0),
    ("Haight Ashbury", "Central", 17800, 37.7692, -122.4481, 0, 1, 0),
    ("Noe Valley", "Central", 22800, 37.7502, -122.4337, 0, 0, 0),
    ("Bernal Heights", "Southeast", 25500, 37.7389, -122.4152, 0, 0, 0),
    ("Potrero Hill", "Southeast", 14100, 37.7605, -122.4009, 0, 0, 0),
    ("Inner Sunset", "West", 29300, 37.7602, -122.4690, 0, 0, 1),
    ("Outer Sunset", "West", 47500, 37.7550, -122.4944, 0, 0, 1),
    ("Inner Richmond", "West", 38500, 37.7799, -122.4647, 0, 0, 1),
    ("Outer Richmond", "West", 44900, 37.7770, -122.4950, 0, 0, 1),
    ("Excelsior", "South", 40100, 37.7244, -122.4272, 0, 0, 0),
    ("Visitacion Valley", "South", 19900, 37.7170, -122.4040, 1, 0, 0),
    ("Western Addition", "Central", 22200, 37.7810, -122.4330, 0, 0, 0),
    ("Pacific Heights", "North", 21900, 37.7925, -122.4382, 0, 0, 0),
    ("Nob Hill", "Downtown", 26400, 37.7930, -122.4161, 0, 0, 0),
    ("Glen Park", "South", 8500, 37.7340, -122.4330, 0, 0, 0),
    ("West Portal", "West", 12800, 37.7405, -122.4660, 0, 0, 1),
    ("Lakeshore", "West", 14500, 37.7250, -122.4850, 0, 0, 1),
]

# name, agency, share, median hours to resolve, base cost
CATEGORIES = [
    ("Street cleaning", "Public Works", 0.19, 9, 85),
    ("Graffiti", "Public Works", 0.13, 60, 140),
    ("Illegal dumping", "Recology", 0.10, 30, 210),
    ("Pothole", "Public Works", 0.08, 110, 380),
    ("Noise complaint", "Police (non-emergency)", 0.08, 5, 60),
    ("Abandoned vehicle", "Municipal Transportation", 0.07, 96, 150),
    ("Encampment concern", "Homelessness and Supportive Housing", 0.07, 50, 320),
    ("Streetlight outage", "Public Utilities", 0.06, 190, 260),
    ("Missed trash pickup", "Recology", 0.06, 20, 45),
    ("Tree maintenance", "Public Works", 0.05, 260, 540),
    ("Blocked driveway", "Municipal Transportation", 0.05, 3, 70),
    ("Street flooding", "Public Utilities", 0.03, 14, 450),
    ("Damaged sidewalk", "Public Works", 0.03, 420, 900),
]

STORMS = [
    (datetime.datetime(2022, 12, 31), datetime.datetime(2023, 1, 17), 14.0),
    (datetime.datetime(2023, 3, 9), datetime.datetime(2023, 3, 15), 6.0),
    (datetime.datetime(2024, 2, 3), datetime.datetime(2024, 2, 8), 16.0),
    (datetime.datetime(2024, 11, 20), datetime.datetime(2024, 11, 24), 8.0),
]
WIND = (datetime.datetime(2023, 3, 20), datetime.datetime(2023, 3, 26))
BACKLOG = (datetime.datetime(2023, 6, 1), datetime.datetime(2023, 9, 1))


def in_range(moment, span):
    return span[0] <= moment < span[1]


def category_weight(name, moment):
    "How much more or less of a category there is at a moment"
    day = moment.timetuple().tm_yday
    winter = 0.5 + 0.5 * math.cos(2 * math.pi * (day - 15) / 365)  # 1 in mid January
    years = (moment - START).days / 365
    weight = 1.0
    if name == "Street flooding":
        weight = 0.25 + 1.2 * winter
        for begin, end, factor in STORMS:
            if begin <= moment < end:
                weight *= factor
    elif name == "Pothole":
        # A few weeks after the rain
        weight = 0.6 + 1.5 * (0.5 + 0.5 * math.cos(2 * math.pi * (day - 60) / 365))
    elif name == "Streetlight outage":
        weight = 0.7 + 0.8 * winter
    elif name == "Tree maintenance":
        weight = (
            0.8
            + (9.0 if in_range(moment, WIND) else 0)
            + (2.0 if any(b <= moment < e for b, e, _ in STORMS) else 0)
        )
    elif name == "Noise complaint":
        weight = 0.6 + 1.3 * (1 - winter)
        if moment.weekday() >= 4:
            weight *= 1.7
    elif name == "Illegal dumping":
        weight = 0.7 + 0.45 * years
    elif name == "Encampment concern":
        weight = 1.25 - 0.15 * years
    elif name == "Missed trash pickup":
        weight = 2.2 if moment.weekday() == 0 else 0.8
    return weight


def place_weight(category, hood):
    name, district, population, lat, lon, low, nightlife, west = hood
    weight = population / 20000
    if category == "Street flooding":
        weight *= 7 if low else 0.5
    elif category == "Graffiti":
        weight *= 4 if name in ("Mission", "South of Market", "Tenderloin") else 1
    elif category == "Noise complaint":
        weight *= 4.5 if nightlife else 0.6
    elif category == "Illegal dumping":
        weight *= (
            6
            if name == "Bayview Hunters Point"
            else 2
            if district in ("South", "Southeast")
            else 0.7
        )
    elif category == "Encampment concern":
        weight *= 7 if name in ("Tenderloin", "South of Market", "Mission") else 0.4
    elif category in ("Tree maintenance", "Pothole"):
        weight *= 2.4 if west else 1
    elif category == "Abandoned vehicle":
        weight *= 2.5 if district in ("South", "Southeast") else 1
    return weight


def hour_for(category):
    if category == "Noise complaint":
        return int(random.gauss(23, 2.2)) % 24
    if category == "Blocked driveway":
        return int(random.triangular(6, 22, 8))
    if category == "Missed trash pickup":
        return int(random.triangular(6, 20, 9))
    return max(0, min(23, int(random.gauss(12.5, 4.2))))


def moments():
    "Request times: more on weekdays, a little more each year"
    days = (END - START).days + 1
    weights = []
    for offset in range(days):
        day = START + datetime.timedelta(days=offset)
        weight = 1.0 + 0.12 * (offset / 365)
        weight *= 0.72 if day.weekday() >= 5 else 1.0
        if any(begin <= day < end for begin, end, _ in STORMS):
            weight *= 1.35
        weights.append(weight)
    return random.choices(range(days), weights=weights, k=ROWS)


def build():
    if PATH.exists():
        PATH.unlink()
    db = sqlite3.connect(PATH)
    db.executescript(
        """
        create table agencies (id integer primary key, name text not null);
        create table neighborhoods (
            id integer primary key,
            name text not null,
            district text not null,
            population integer not null,
            latitude real not null,
            longitude real not null
        );
        create table requests (
            id integer primary key,
            opened_at text not null,
            closed_at text,
            category text not null,
            agency_id integer not null references agencies(id),
            neighborhood_id integer not null references neighborhoods(id),
            status text not null,
            channel text not null,
            priority text not null,
            response_hours real,
            cost_usd real,
            satisfaction integer,
            latitude real not null,
            longitude real not null
        );
        """
    )
    db.executemany(
        "insert into agencies (name) values (?)", [(name,) for name in AGENCIES]
    )
    db.executemany(
        "insert into neighborhoods (name, district, population, latitude, longitude) values (?, ?, ?, ?, ?)",
        [hood[:5] for hood in NEIGHBORHOODS],
    )
    agency_ids = {name: i + 1 for i, name in enumerate(AGENCIES)}
    names = [category[0] for category in CATEGORIES]
    place_weights = {
        name: [place_weight(name, hood) for hood in NEIGHBORHOODS] for name in names
    }
    weight_cache = {}

    rows = []
    for offset in sorted(moments()):
        day = START + datetime.timedelta(days=offset)
        if offset not in weight_cache:
            weight_cache[offset] = [
                share * category_weight(name, day)
                for name, _, share, _, _ in CATEGORIES
            ]
        name, agency, _, median_hours, base_cost = random.choices(
            CATEGORIES, weights=weight_cache[offset]
        )[0]
        opened = day.replace(
            hour=hour_for(name),
            minute=random.randrange(60),
            second=random.randrange(60),
        )
        index = random.choices(range(len(NEIGHBORHOODS)), weights=place_weights[name])[
            0
        ]
        hood = NEIGHBORHOODS[index]

        years = (opened - START).days / 365
        app_share = 0.30 + 0.13 * years
        channel = random.choices(
            ["App", "Phone", "Web", "Walk-in"],
            weights=[app_share, 0.45 - 0.1 * years, 0.2, 0.05 - 0.01 * years],
        )[0]
        priority = random.choices(["Low", "Medium", "High"], weights=[0.5, 0.36, 0.14])[
            0
        ]
        if name == "Street flooding":
            priority = random.choices(["Medium", "High"], weights=[0.35, 0.65])[0]

        hours = random.lognormvariate(math.log(median_hours), 0.85)
        if agency == "Public Works" and in_range(opened, BACKLOG):
            hours *= random.uniform(1.8, 2.8)
        if priority == "High":
            hours *= 0.55
        if channel == "Phone":
            hours *= 1.15
        closed = opened + datetime.timedelta(hours=hours)
        status = "Closed"
        roll = random.random()
        if closed > END:
            status = random.choice(["Open", "In progress"])
        elif roll < 0.035:
            status = "Duplicate"
        elif roll < 0.05:
            status = "Cancelled"
        resolved = status == "Closed"
        cost = (
            round(
                base_cost
                * random.lognormvariate(0, 0.45)
                * (1 + min(hours, 600) / 900),
                2,
            )
            if resolved
            else None
        )
        satisfaction = None
        if resolved and random.random() < 0.42:
            # Long waits are remembered
            mood = 4.6 - 0.75 * math.log10(1 + hours) + random.gauss(0, 0.8)
            satisfaction = max(1, min(5, round(mood)))
        spread = 0.0052 if hood[2] > 30000 else 0.0036
        rows.append(
            (
                opened.strftime("%Y-%m-%d %H:%M:%S"),
                closed.strftime("%Y-%m-%d %H:%M:%S")
                if status in ("Closed", "Duplicate", "Cancelled")
                else None,
                name,
                agency_ids[agency],
                index + 1,
                status,
                channel,
                priority,
                round(hours, 1) if resolved else None,
                cost,
                satisfaction,
                round(hood[3] + random.gauss(0, spread), 5),
                round(hood[4] + random.gauss(0, spread * 1.25), 5),
            )
        )
    db.executemany(
        "insert into requests (opened_at, closed_at, category, agency_id, neighborhood_id, status,"
        " channel, priority, response_hours, cost_usd, satisfaction, latitude, longitude)"
        " values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        rows,
    )
    for column in ("opened_at", "category", "neighborhood_id", "agency_id", "status"):
        db.execute(f"create index requests_{column} on requests({column})")
    db.commit()
    db.execute("analyze")
    db.execute("vacuum")
    db.close()
    print(f"{PATH}: {len(rows):,} requests")


if __name__ == "__main__":
    build()
