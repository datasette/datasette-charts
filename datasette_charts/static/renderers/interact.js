// datasette-charts: picking things on a drawn chart to filter the table.
//
// selectable() makes one drawn mark a link to the rows behind it. brush()
// lets a region of a plot be dragged out, then offers a link to the rows in
// it. Both ask the chart's ctx for the address, so they do nothing on a
// chart that cannot be navigated: a thumbnail, or a chart of a SQL query.

import { mainSvg, frameOf } from "./annotations.js";

const SVG = "http://www.w3.org/2000/svg";
const DRAG_START = 4; // pixels the pointer moves before a press is a drag

// How faint a mark is when the page is filtered to other values
export const DIMMED = 0.28;

// The opacity for a mark: fainter if the page is filtered to other values
export function selectedOpacity(ctx, selection, opacity = 1) {
  return ctx.isSelected && ctx.isSelected(selection) === false ? opacity * DIMMED : opacity;
}

// Wraps an SVG node in a link that filters the table to `selection`, and
// returns what to put in the drawing: the link, or the node itself if this
// chart cannot be navigated. `names` gives raw values their labels.
export function selectable(node, ctx, selection, names = {}) {
  const url = ctx.filterUrl ? ctx.filterUrl(selection, names) : null;
  if (ctx.isSelected && ctx.isSelected(selection) === false) {
    node.setAttribute("opacity", String(DIMMED));
  }
  if (!url) return node;
  const link = document.createElementNS(SVG, "a");
  link.setAttribute("href", url);
  link.setAttribute("class", "dc-select");
  link.setAttribute("aria-label", ctx.filterLabel(selection, names));
  link.append(node);
  return link;
}

const XLINK = "http://www.w3.org/1999/xlink";
const hrefOf = (link) => link.getAttribute("href") || link.getAttributeNS(XLINK, "href");

// On a touch screen there is no hovering: a tap on a mark would filter the
// table before its tooltip had been seen. So there the first tap only picks
// the mark. Its tooltip shows, and a bar under the chart says what filtering
// by it would do, with a button that does it. A second tap on the same mark
// does it too. A mouse click, or Enter on a focused mark, follows the link at
// once as before. `follow` is called as any link in the chart is followed.
//
// This acts on every link in the chart, whoever drew it, so a renderer has
// nothing to do: its marks only have to be links.
export function tapToFilter(el, { follow }) {
  let pointer = "mouse";
  let armed = null;
  let bar = null;

  const disarm = () => {
    if (armed) armed.classList.remove("dc-armed");
    armed = null;
    if (bar) bar.remove();
    bar = null;
    document.removeEventListener("pointerdown", outside, true);
  };
  const outside = (event) => {
    if (!el.contains(event.target)) disarm();
  };

  const arm = (link) => {
    disarm();
    armed = link;
    link.classList.add("dc-armed");
    const labelled = link.hasAttribute("aria-label") ? link : link.querySelector("[aria-label]");
    const label = (labelled && labelled.getAttribute("aria-label")) || "";
    const clearing = label.startsWith("Clear filter: ");
    bar = document.createElement("div");
    bar.className = "dc-tap-bar";
    const text = document.createElement("span");
    text.className = "dc-tap-text";
    text.textContent = label.replace(/^(Filter to|Clear filter:) /, "").split("\n")[0];
    const go = document.createElement("a");
    go.className = "dc-brush-go dc-tap-go";
    go.href = hrefOf(link);
    go.textContent = clearing ? "Clear this filter" : "Filter to these rows";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "dc-brush-cancel";
    cancel.setAttribute("aria-label", "Cancel");
    cancel.textContent = "×";
    cancel.addEventListener("click", (event) => {
      event.stopPropagation();
      disarm();
    });
    bar.append(text, go, cancel);
    el.append(bar);
    document.addEventListener("pointerdown", outside, true);
    // For a screen reader, whose tap is how a link is followed
    go.focus({ preventScroll: true });
  };

  el.addEventListener("pointerdown", (event) => (pointer = event.pointerType || "mouse"), true);
  el.addEventListener("click", (event) => {
    const link = event.target.closest ? event.target.closest("a") : null;
    if (!link || !el.contains(link)) {
      if (!bar || !bar.contains(event.target)) disarm();
      return;
    }
    const touch = (event.pointerType || pointer) !== "mouse";
    // Only marks wait for a second tap: the buttons in the bars are the
    // second tap already
    const mark = !!link.closest("svg");
    if (touch && mark && link !== armed) {
      event.preventDefault();
      arm(link);
      return;
    }
    follow();
  });
}

// Lets a region of the plot be dragged out. `mode` is "x" for a span of the
// x axis or "xy" for a box. `select(box)` is handed the region and returns
// the selection it stands for, or null: box has `left`, `right`, `top` and
// `bottom` in the plot's own pixels, and `x` and `y`, each [low, high] in
// the units of that axis, where the plot has such a scale. `snap(box)` can
// return the pixels to draw instead, such as whole bins. `label`, given the
// selection, can return the words for it.
export function brush(el, ctx, plot, { mode = "x", select, snap = null, label = null }) {
  if (ctx.size === "thumbnail" || !ctx.filterUrl || !ctx.navigation) return;
  const svg = mainSvg(plot);
  if (!svg) return;
  const frame = frameOf(plot, svg, ctx);
  const width = +svg.getAttribute("width") || ctx.width;
  const height = +svg.getAttribute("height") || ctx.height;
  const scales = {};
  for (const name of ["x", "y"]) {
    try {
      const scale = plot.scale(name);
      if (scale && typeof scale.invert === "function") scales[name] = scale;
    } catch (e) {
      // No such scale: a map has neither
    }
  }

  svg.classList.add("dc-brushable");
  svg.style.cursor = "crosshair";
  el.style.position = "relative";
  // A finger dragged across the plot picks a span of it, and up or down
  // scrolls the page. A box needs both directions, which would leave no way
  // to scroll past the chart: so a finger only drags out a box once
  // "Select an area" has been turned on.
  let area = false;
  let toggle = null;
  svg.style.touchAction = mode === "x" ? "pan-y" : "auto";
  if (mode === "xy" && window.matchMedia && window.matchMedia("(any-pointer: coarse)").matches) {
    toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "dc-area-toggle";
    toggle.setAttribute("aria-pressed", "false");
    toggle.textContent = "Select an area";
    toggle.addEventListener("click", () => {
      area = !area;
      toggle.setAttribute("aria-pressed", String(area));
      toggle.textContent = area ? "Done selecting" : "Select an area";
      svg.style.touchAction = area ? "none" : "auto";
      if (!area) clear();
    });
    el.append(toggle);
  }

  const rect = document.createElementNS(SVG, "rect");
  rect.setAttribute("class", "dc-brush");
  rect.setAttribute("fill", ctx.theme.series[0]);
  rect.setAttribute("fill-opacity", "0.14");
  rect.setAttribute("stroke", ctx.theme.series[0]);
  rect.setAttribute("stroke-opacity", "0.7");
  rect.setAttribute("pointer-events", "none");
  rect.setAttribute("rx", "2");
  rect.style.display = "none";
  svg.append(rect);

  let start = null; // where the press began, in plot pixels
  let dragging = false;
  let dragged = false; // the click that ends a drag must not follow a link
  let pill = null;

  const point = (event) => {
    const bounds = svg.getBoundingClientRect();
    return [
      ((event.clientX - bounds.left) * width) / (bounds.width || width),
      ((event.clientY - bounds.top) * height) / (bounds.height || height),
    ];
  };
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
  const sorted = (a, b) => (a <= b ? [a, b] : [b, a]);

  const boxFor = (from, to) => {
    const [left, right] = sorted(clamp(from[0], frame.left, frame.right), clamp(to[0], frame.left, frame.right));
    let [top, bottom] = [frame.top, frame.bottom];
    if (mode === "xy") {
      [top, bottom] = sorted(clamp(from[1], frame.top, frame.bottom), clamp(to[1], frame.top, frame.bottom));
    }
    const box = { left, right, top, bottom };
    if (scales.x) box.x = sorted(scales.x.invert(left), scales.x.invert(right));
    if (scales.y) box.y = sorted(scales.y.invert(top), scales.y.invert(bottom));
    return box;
  };

  const show = (box) => {
    const shown = (snap && snap(box)) || box;
    rect.setAttribute("x", shown.left);
    rect.setAttribute("y", shown.top);
    rect.setAttribute("width", Math.max(1, shown.right - shown.left));
    rect.setAttribute("height", Math.max(1, shown.bottom - shown.top));
    rect.style.display = "";
    return shown;
  };

  const clear = () => {
    rect.style.display = "none";
    if (pill) pill.remove();
    pill = null;
    document.removeEventListener("keydown", onKey);
  };
  const onKey = (event) => {
    if (event.key === "Escape") clear();
  };

  // The link to the rows in the region, beside it
  const offer = (box, shown) => {
    const selection = select(box);
    const url = selection ? ctx.filterUrl(selection) : null;
    if (!url) return clear();
    if (pill) pill.remove();
    pill = document.createElement("div");
    pill.className = "dc-brush-pill";
    // The page's own colors, light or dark
    pill.style.background = ctx.theme.surface;
    pill.style.color = ctx.theme.ink;
    const text = document.createElement("span");
    text.className = "dc-brush-text";
    text.textContent = (label && label(selection)) || ctx.filterLabel(selection).replace(/^Filter to /, "");
    const go = document.createElement("a");
    go.className = "dc-brush-go";
    go.href = url;
    go.textContent = "Filter to these rows";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "dc-brush-cancel";
    cancel.setAttribute("aria-label", "Cancel");
    cancel.textContent = "×";
    cancel.addEventListener("click", clear);
    pill.append(text, go, cancel);
    el.append(pill);
    // Over the middle of the region, kept inside the chart: just above it,
    // or else just below it, or else inside its top edge. Never over the
    // "Select an area" button, which is how the selection is ended.
    const bounds = svg.getBoundingClientRect();
    const outer = el.getBoundingClientRect();
    const scale = (bounds.width || width) / width;
    const middle = bounds.left - outer.left + ((shown.left + shown.right) / 2) * scale;
    const half = pill.offsetWidth / 2;
    const left = clamp(middle - half, 0, Math.max(0, outer.width - pill.offsetWidth));
    const tall = pill.offsetHeight;
    const edge = (y) => bounds.top - outer.top + y * scale;
    const avoid = toggle ? toggle.getBoundingClientRect() : null;
    const clearOfButton = (top) =>
      !avoid ||
      left + pill.offsetWidth < avoid.left - outer.left - 4 ||
      left > avoid.right - outer.left + 4 ||
      top + tall < avoid.top - outer.top - 4 ||
      top > avoid.bottom - outer.top + 4;
    const fits = (top) => top >= 0 && top + tall <= outer.height && clearOfButton(top);
    const places = [edge(shown.top) - tall - 6, edge(shown.bottom) + 6, edge(shown.top) + 6];
    let top = places.find(fits);
    if (top === undefined) {
      // A region that fills the chart: under the button, inside the region
      top = avoid ? avoid.bottom - outer.top + 6 : Math.max(0, places[2]);
    }
    pill.style.left = `${left}px`;
    pill.style.top = `${top}px`;
    document.addEventListener("keydown", onKey);
    go.focus({ preventScroll: true });
  };

  svg.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    if (mode === "xy" && event.pointerType === "touch" && !area) return;
    const at = point(event);
    if (at[0] < frame.left - 2 || at[0] > frame.right + 2 || at[1] < frame.top - 2 || at[1] > frame.bottom + 2) return;
    start = at;
    dragging = false;
    dragged = false;
  });
  svg.addEventListener("pointermove", (event) => {
    if (!start) return;
    const at = point(event);
    if (!dragging) {
      const far = mode === "x" ? Math.abs(at[0] - start[0]) : Math.hypot(at[0] - start[0], at[1] - start[1]);
      if (far < DRAG_START) return;
      dragging = true;
      dragged = true;
      if (pill) pill.remove();
      pill = null;
      try {
        svg.setPointerCapture(event.pointerId);
      } catch (e) {
        // The pointer has already gone
      }
    }
    event.preventDefault();
    show(boxFor(start, at));
  });
  const finish = (event) => {
    if (!start) return;
    const from = start;
    start = null;
    if (!dragging) return;
    dragging = false;
    const box = boxFor(from, point(event));
    offer(box, show(box));
  };
  svg.addEventListener("pointerup", finish);
  svg.addEventListener("pointercancel", () => {
    start = null;
    dragging = false;
    clear();
  });
  // A drag that starts on a link, such as a bar, must not drag the link away
  svg.addEventListener("dragstart", (event) => event.preventDefault());
  svg.addEventListener("selectstart", (event) => event.preventDefault());
  // ... nor follow it when the button is let go
  svg.addEventListener(
    "click",
    (event) => {
      if (dragged) {
        dragged = false;
        event.preventDefault();
        event.stopPropagation();
      } else if (pill && !event.target.closest("a")) {
        clear();
      }
    },
    true
  );
}
