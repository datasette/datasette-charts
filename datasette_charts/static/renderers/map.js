import { TIP, basePlot, mount, fmt, isThumbnail } from "./common.js";
import { annotate } from "./annotations.js";
import { brush } from "./interact.js";

// How to draw the map, and where a basemap comes from, is an open question
// in the spec. This first version draws points over a coarse world land
// outline (Natural Earth 1:110m), which needs no network access and no tiles.

let landPromise = null;

function loadLand(ctx) {
  if (!landPromise) {
    landPromise = Promise.all([
      ctx.loadScript(ctx.urls.topojson),
      fetch(ctx.urls.land).then((response) => response.json()),
    ]).then(([, topology]) => window.topojson.feature(topology, topology.objects.land));
  }
  return landPromise;
}

// rows: lat, lon (and size) in "points" mode; lat, lon, n (and size) in
// "grid" mode, where each row is a grid cell meta.cell degrees across.
export async function render(el, ctx) {
  const { Plot, d3, data, meta, theme } = ctx;
  const thumbnail = isThumbnail(ctx);
  let land = null;
  try {
    land = await loadLand(ctx);
  } catch (e) {
    landPromise = null; // draw the points without a basemap
  }

  const lats = data.map((d) => d.lat);
  const lons = data.map((d) => d.lon);
  let south = Math.min(...lats);
  let north = Math.max(...lats);
  let west = Math.min(...lons);
  let east = Math.max(...lons);
  const world = !data.length || east - west > 180 || north - south > 100;

  // The projection is made here, not by Plot, so that a point on the drawing
  // can be turned back into a latitude and longitude when a region is dragged
  let shape = { type: "Sphere" };
  let project = () => d3.geoEqualEarth();
  if (!world) {
    // Zoom to the data, with some padding. The least padding is small, so
    // that dragging out a region zooms in on it: closer than the land
    // outline has detail for, but the points still show where things are.
    const padLat = Math.max(0.01, (north - south) * 0.08);
    const padLon = Math.max(0.01, (east - west) * 0.08);
    south = Math.max(-85, south - padLat);
    north = Math.min(85, north + padLat);
    west = Math.max(-180, west - padLon);
    east = Math.min(180, east + padLon);
    shape = {
      type: "MultiPoint",
      coordinates: [
        [west, south],
        [east, north],
      ],
    };
    project = () => d3.geoMercator();
  }
  const inset = thumbnail ? 2 : 8;
  let height = ctx.height;
  if (!thumbnail) {
    // As tall as the region is at this width, within reason
    const probe = project().fitWidth(ctx.width - 2 * inset, shape);
    const [[, top], [, bottom]] = d3.geoPath(probe).bounds(shape);
    height = Math.round(Math.max(220, Math.min(560, bottom - top + 2 * inset)));
  }
  const projection = project().fitExtent(
    [
      [inset, inset],
      [ctx.width - inset, height - inset],
    ],
    shape
  );

  const grid = meta.mode === "grid";
  const sized = data.length && data[0].size !== undefined;
  const radius = sized ? "size" : grid ? "n" : thumbnail ? 1.3 : 2.5;
  const where = (d) => `${d.lat.toFixed(3)}, ${d.lon.toFixed(3)}`;
  const title = (d) => {
    const lines = [];
    if (grid) lines.push(`${fmt(d.n)} ${d.n === 1 ? "row" : "rows"} near ${where(d)}`);
    else lines.push(where(d));
    if (sized) lines.push(`${meta.size}: ${fmt(d.size)}`);
    return lines.join("\n");
  };

  const marks = [];
  if (world) marks.push(Plot.sphere({ stroke: theme.grid }));
  if (land) marks.push(Plot.geo(land, { fill: theme.land }));
  marks.push(
    Plot.dot(data, {
      x: "lon",
      y: "lat",
      r: radius,
      fill: theme.series[0],
      fillOpacity: 0.6,
      stroke: theme.surface,
      strokeWidth: thumbnail ? 0 : 0.4,
      ...(thumbnail ? {} : { title, tip: TIP }),
    })
  );

  const options = basePlot(ctx, {
    projection: () => projection,
    height,
    margin: 0,
    // Plot clips a map to its margins, and basePlot() leaves room for an
    // x-axis label that a map does not have
    marginBottom: 0,
    r: { range: thumbnail ? [0.5, 3.5] : [1.2, 9] },
    marks,
  });
  // No axes: only free-floating text notes
  const plot = annotate(el, ctx, Plot.plot(options), {});
  mount(el, ctx, plot);

  // Dragging out a box picks the places in it
  const outward = (value, up) => (up ? Math.ceil(value * 1e4) : Math.floor(value * 1e4)) / 1e4;
  brush(el, ctx, plot, {
    mode: "xy",
    select: (box) => {
      // The corners are enough on a Mercator map. On a map of the world the
      // box's edges curve, so they are walked
      const steps = world ? 16 : 1;
      const lons = [];
      const lats = [];
      for (let i = 0; i <= steps; i++) {
        const x = box.left + ((box.right - box.left) * i) / steps;
        const y = box.top + ((box.bottom - box.top) * i) / steps;
        for (const point of [[x, box.top], [x, box.bottom], [box.left, y], [box.right, y]]) {
          const place = projection.invert(point);
          if (!place || !Number.isFinite(place[0]) || !Number.isFinite(place[1])) continue;
          lons.push(Math.max(-180, Math.min(180, place[0])));
          lats.push(Math.max(-90, Math.min(90, place[1])));
        }
      }
      if (!lons.length || box.right - box.left < 3 || box.bottom - box.top < 3) return null;
      return {
        latitude: [outward(Math.min(...lats), false), outward(Math.max(...lats), true)],
        longitude: [outward(Math.min(...lons), false), outward(Math.max(...lons), true)],
      };
    },
  });
}
