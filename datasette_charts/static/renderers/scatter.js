import { TIP, basePlot, mount, fmt, isThumbnail, looksLikeYears, xLabel, valueAxisMargin } from "./common.js";
import { annotate } from "./annotations.js";
import { brush } from "./interact.js";

// meta.mode is "points" (rows: x, y) for small sources, or "bins"
// (rows: bx, by, n, with meta.x_bin and meta.y_bin) drawn as a heatmap.
export function render(el, ctx) {
  const { Plot, data, meta, theme } = ctx;
  const thumbnail = isThumbnail(ctx);
  const plainTicks = (name) => (looksLikeYears(name) ? (d) => String(d) : undefined);
  const options = {
    marginLeft: thumbnail
      ? 6
      : valueAxisMargin(
          meta.mode === "points"
            ? data.map((d) => d.y)
            : data.map((d) => meta.y_bin.start + (d.by + 1) * meta.y_bin.step),
          getComputedStyle(el).fontFamily
        ),
    x: { ...xLabel(meta.x), grid: !thumbnail, nice: true, tickFormat: plainTicks(meta.x) },
    y: { label: meta.y, grid: !thumbnail, nice: true, tickFormat: plainTicks(meta.y) },
  };

  if (meta.mode === "points") {
    options.marks = [
      Plot.dot(data, {
        x: "x",
        y: "y",
        r: thumbnail ? 1.5 : 3,
        fill: theme.series[0],
        fillOpacity: 0.55,
        stroke: theme.surface,
        strokeWidth: thumbnail ? 0 : 0.75,
        // The pointer only has to be closest to a point, not on it
        ...(thumbnail
          ? {}
          : { title: (d) => `${meta.x}: ${fmt(d.x)}\n${meta.y}: ${fmt(d.y)}`, tip: TIP }),
      }),
    ];
  } else {
    const xb = meta.x_bin;
    const yb = meta.y_bin;
    const tidy = (value) => Number(value.toPrecision(12));
    const cells = data.map((d) => ({
      x1: tidy(xb.start + d.bx * xb.step),
      x2: tidy(xb.start + (d.bx + 1) * xb.step),
      y1: tidy(yb.start + d.by * yb.step),
      y2: tidy(yb.start + (d.by + 1) * yb.step),
      n: d.n,
    }));
    const counts = cells.map((d) => d.n);
    const skewed = counts.length && Math.max(...counts) / Math.max(1, Math.min(...counts)) > 20;
    // One hue, light to dark
    options.color = {
      type: skewed ? "log" : "linear",
      range: theme.sequential,
      interpolate: "lab",
      legend: !thumbnail,
      label: "Rows",
    };
    options.marks = [
      Plot.rect(cells, {
        x1: "x1",
        x2: "x2",
        y1: "y1",
        y2: "y2",
        fill: "n",
        inset: thumbnail ? 0 : 0.5,
        ...(thumbnail
          ? {}
          : {
              title: (d) =>
                `${fmt(d.n)} ${d.n === 1 ? "row" : "rows"}\n` +
                `${meta.x}: ${fmt(d.x1)} to ${fmt(d.x2)}\n${meta.y}: ${fmt(d.y1)} to ${fmt(d.y2)}`,
              tip: TIP,
            }),
      }),
    ];
  }
  const plot = annotate(el, ctx, (margins) => Plot.plot(basePlot(ctx, { ...options, ...margins })), {
    x: { screen: "x", kind: "number" },
    y: { screen: "y", kind: "number" },
    // Each point, or each cell of the heatmap
    marks: (drawn) => {
      const sx = drawn.scale("x");
      const sy = drawn.scale("y");
      if (meta.mode === "points") {
        return {
          rects: data.map((d) => ({ left: sx.apply(d.x) - 3, right: sx.apply(d.x) + 3, top: sy.apply(d.y) - 3, bottom: sy.apply(d.y) + 3 })),
          lines: [],
        };
      }
      const xb = meta.x_bin;
      const yb = meta.y_bin;
      return {
        rects: data.map((d) => {
          const [x1, x2] = [sx.apply(xb.start + d.bx * xb.step), sx.apply(xb.start + (d.bx + 1) * xb.step)];
          const [y1, y2] = [sy.apply(yb.start + d.by * yb.step), sy.apply(yb.start + (d.by + 1) * yb.step)];
          return { left: Math.min(x1, x2), right: Math.max(x1, x2), top: Math.min(y1, y2), bottom: Math.max(y1, y2) };
        }),
        lines: [],
      };
    },
  });
  mount(el, ctx, plot);
  // Dragging out a box picks the points in it, or the whole cells it touches
  const whole = ([low, high], bin) => {
    const tidy = (value) => Number(value.toPrecision(12));
    return [
      tidy(bin.start + Math.floor((low - bin.start) / bin.step) * bin.step),
      tidy(bin.start + Math.ceil((high - bin.start) / bin.step) * bin.step),
      "lt",
    ];
  };
  const ranges = (box) =>
    meta.mode === "points" ? { x: box.x, y: box.y } : { x: whole(box.x, meta.x_bin), y: whole(box.y, meta.y_bin) };
  brush(el, ctx, plot, {
    mode: "xy",
    select: ranges,
    snap: (box) => {
      if (meta.mode === "points") return null;
      const { x, y } = ranges(box);
      const sx = plot.scale("x");
      const sy = plot.scale("y");
      return { left: sx.apply(x[0]), right: sx.apply(x[1]), top: sy.apply(y[1]), bottom: sy.apply(y[0]) };
    },
  });
}
