// Visuals for the outbreak response lectures, drawn with D3 from the simulated
// Ebola line list (ebola-data.js, written by simulate-ebola-outbreak.R).
//
// Nothing here knows about reveal.js: a view is created once, then told what to
// show with render(state). The slides pass one state per click; a dashboard could
// pass states from its controls instead.
//
//   const data = OutbreakViz.prepare(window.EBOLA_DATA);
//   const view = OutbreakViz.timeline(element, data, { height: 480 });
//   view.render({ cases: [2], events: ["infection", "onset"] });
//
// State fields (all optional):
//   mode       "calendar" (x = date) or "aligned" (x = days since each case's own infection)
//   domain     [from, to] in days: since the index infection (calendar) or own infection (aligned)
//   cases      case ids, one row each, top to bottom
//   rowArea    [top, bottom] in pixels for the rows; rowStep caps the spacing between them
//   events     events shown for every row: infection, onset, report, outcome
//   eventsBy   { caseId: [events] } overrides events for single rows
//   labels     case ids whose events are named under their markers
//   brackets   [{ case, delay }] with delay incubation, onset_to_report or onset_to_outcome
//   bands      case ids whose infectious period (onset to outcome) is shaded
//   links      [[infector, infectee]]: an arrow at the moment of transmission
//   pairs      [{ from, to, type, offset, compact }] with type "gi" (infection to infection) or
//              "si" (onset to onset); compact shows the value only, at the end of the bracket
//   dots       true: onset markers drop into a dot histogram of the incubation period
//   hist       true: histogram of the incubation period of every case in the outbreak

(function () {
  const DAY_MS = 864e5;

  const COL = {
    navy: "#002552",
    green: "#0d9aa9",
    greenDark: "#0a7f8c",
    grey: "#5e676c",
    rule: "#cbcfd2",
    ink: "#1c2833",
    amber: "#e09f3e", // generation interval
    red: "#9e2a2b", // serial interval
    band: "#d9f0f2",
    hist: "#ccdceb"
  };

  // One look per event, kept identical across every slide and view
  const EVENT_STYLE = {
    infection: { symbol: d3.symbolCircle, fill: "white", stroke: COL.navy, dash: "3 2", label: "Infection" },
    onset: { symbol: d3.symbolTriangle, fill: COL.green, stroke: COL.green, label: "Symptom onset" },
    report: { symbol: d3.symbolSquare, fill: COL.navy, stroke: COL.navy, label: "Report" },
    outcome: { symbol: d3.symbolCross, rotate: 45, fill: COL.grey, stroke: COL.grey, label: "Outcome" }
  };

  const DELAYS = {
    incubation: { from: "infection", to: "onset", label: "Incubation period", side: -1, color: COL.green },
    onset_to_report: { from: "onset", to: "report", label: "Onset to report", side: -1, color: COL.navy },
    onset_to_outcome: { from: "onset", to: "outcome", label: "Onset to outcome", side: 1, color: COL.grey }
  };

  const PAIRS = {
    gi: { event: "infection", label: "Generation interval", dash: "6 4", color: COL.amber, offset: 34 },
    si: { event: "onset", label: "Serial interval", dash: null, color: COL.red, offset: 60 }
  };

  function prepare(raw) {
    const start = new Date(raw.start_date + "T00:00:00");
    const byId = new Map(raw.cases.map(c => [c.case_id, c]));
    raw.cases.forEach(c => {
      c.infectees = [];
    });
    raw.cases.forEach(c => {
      if (c.infector_id != null) byId.get(c.infector_id).infectees.push(c.case_id);
    });
    return { start, cases: raw.cases, byId };
  }

  // [first, last] day covering every event of the given cases, padded
  function extent(data, ids, mode = "calendar", pad = 2) {
    const t = [];
    ids.forEach(id => {
      const c = data.byId.get(id);
      const off = mode === "aligned" ? c.infection_time : 0;
      ["infection_time", "onset_time", "report_time", "outcome_time"].forEach(k => t.push(c[k] - off));
    });
    return [Math.floor(d3.min(t)) - pad, Math.ceil(d3.max(t)) + pad];
  }

  const fmtDays = d => `${d.toFixed(1)} d`;
  // Maximum-likelihood fits of the usual delay distributions to positive values.
  // Checked against fitdistrplus::fitdist on the same delays (estimates and AIC agree).
  const lgamma = z => { // Lanczos, g = 7
    const g = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
      -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
    if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lgamma(1 - z);
    z -= 1;
    let a = g[0];
    const tt = z + 7.5;
    for (let i = 1; i < 9; i++) a += g[i] / (z + i);
    return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(tt) - tt + Math.log(a);
  };
  const digamma = x => {
    let r = 0;
    for (; x < 6; x++) r -= 1 / x;
    const f = 1 / (x * x);
    return r + Math.log(x) - 0.5 / x - f * (1 / 12 - f * (1 / 120 - f * (1 / 252 - f * (1 / 240 - f / 132))));
  };
  const trigamma = x => {
    let r = 0;
    for (; x < 6; x++) r += 1 / (x * x);
    const f = 1 / (x * x);
    return r + 1 / x + f / 2 + (f / x) * (1 / 6 - f * (1 / 30 - f * (1 / 42 - f / 30)));
  };
  const FAMILIES = {
    gamma: {
      label: "Gamma", dash: null,
      fit(v) {
        const m = d3.mean(v);
        const s = Math.log(m) - d3.mean(v, Math.log);
        let k = (3 - s + Math.sqrt((s - 3) ** 2 + 24 * s)) / (12 * s); // Minka's start
        for (let i = 0; i < 50; i++) k -= (Math.log(k) - digamma(k) - s) / (1 / k - trigamma(k));
        return { shape: k, rate: k / m };
      },
      logpdf: ({ shape, rate }, x) => shape * Math.log(rate) + (shape - 1) * Math.log(x) - rate * x - lgamma(shape),
      params: ({ shape, rate }) => `shape ${shape.toFixed(2)} · rate ${rate.toFixed(3)}`
    },
    lognormal: {
      label: "Lognormal", dash: "7 4",
      fit(v) {
        const meanlog = d3.mean(v, Math.log);
        return { meanlog, sdlog: Math.sqrt(d3.mean(v, x => (Math.log(x) - meanlog) ** 2)) };
      },
      logpdf: ({ meanlog, sdlog }, x) =>
        -Math.log(x * sdlog * Math.sqrt(2 * Math.PI)) - (Math.log(x) - meanlog) ** 2 / (2 * sdlog * sdlog),
      params: ({ meanlog, sdlog }) => `meanlog ${meanlog.toFixed(2)} · sdlog ${sdlog.toFixed(2)}`
    },
    weibull: {
      label: "Weibull", dash: "2 3",
      fit(v) {
        const L = v.map(Math.log);
        const mL = d3.mean(L);
        let k = 1.2;
        for (let i = 0; i < 100; i++) { // Newton on the profile score of the shape
          const a = d3.sum(v, x => x ** k), b = d3.sum(v, (x, i) => x ** k * L[i]), c = d3.sum(v, (x, i) => x ** k * L[i] * L[i]);
          const f = b / a - 1 / k - mL;
          const df = (c * a - b * b) / (a * a) + 1 / (k * k);
          k = Math.max(0.05, k - f / df);
        }
        return { shape: k, scale: d3.mean(v, x => x ** k) ** (1 / k) };
      },
      logpdf: ({ shape, scale }, x) => Math.log(shape / scale) + (shape - 1) * Math.log(x / scale) - (x / scale) ** shape,
      params: ({ shape, scale }) => `shape ${shape.toFixed(2)} · scale ${scale.toFixed(1)}`
    }
  };
  function fitDelay(values, family) {
    const v = values.filter(x => x > 0);
    const F = FAMILIES[family];
    const par = F.fit(v);
    const ll = d3.sum(v, x => F.logpdf(par, x));
    return { family, par, aic: 4 - 2 * ll, pdf: x => (x > 0 ? Math.exp(F.logpdf(par, x)) : 0) };
  }

  const eventLabel = (c, ev) => (ev === "outcome" ? (c.outcome === "death" ? "Death" : "Recovery") : EVENT_STYLE[ev].label);

  function timeline(container, data, opts = {}) {
    const W = opts.width || 960;
    const H = opts.height || 480;
    const M = { top: 30, right: 30, bottom: 44, left: 30 };
    const HIST_H = opts.histHeight || 150;

    const svg = d3.select(container).append("svg")
      .attr("class", "ov-svg")
      .attr("viewBox", `0 0 ${W} ${H}`)
      .attr("preserveAspectRatio", "xMidYMid meet");

    const uid = Math.random().toString(36).slice(2, 8);
    svg.append("defs").append("marker")
      .attr("id", `ov-arrow-${uid}`)
      .attr("viewBox", "0 0 10 10").attr("refX", 9).attr("refY", 5)
      .attr("markerWidth", 7).attr("markerHeight", 7).attr("orient", "auto-start-reverse")
      .append("path").attr("d", "M0,0 L10,5 L0,10 z").attr("fill", COL.navy);

    const layer = name => svg.append("g").attr("class", `ov-${name}`);
    const gHist = layer("hist");
    const gAxis = layer("axis").attr("transform", `translate(0,${H - M.bottom})`);
    const gAxisTitle = layer("axis-title");
    const gBands = layer("bands");
    const gLines = layer("lines");
    const gPairs = layer("pairs");
    const gLinks = layer("links");
    const gBrackets = layer("brackets");
    const gMarkers = layer("markers");
    const gLabels = layer("labels");

    function render(s, animate = true) {
      const dur = animate ? 700 : 0;
      const t = svg.transition().duration(dur).ease(d3.easeCubicInOut);
      const mode = s.mode || "calendar";
      const ids = s.cases || [];
      const cases = ids.map(id => data.byId.get(id));
      const off = c => (mode === "aligned" ? c.infection_time : 0);
      const fade = s.dots || s.hist; // rows recede while the histogram is the point

      // Scales
      const domain = s.domain || extent(data, ids, mode);
      const x = d3.scaleLinear().domain(domain).range([M.left, W - M.right]);
      const area = s.rowArea || [M.top, H - M.bottom - 20];
      const step = Math.min(s.rowStep || 90, (area[1] - area[0]) / Math.max(ids.length, 1));
      const rowTop = ids.length * step < area[1] - area[0] ? area[0] + (area[1] - area[0] - ids.length * step) / 2 : area[0];
      const yRow = new Map(ids.map((id, i) => [id, rowTop + step * (i + 0.5)]));
      const markSize = Math.max(22, Math.min(150, step * step * 0.09));
      const tx = (c, ev) => x(c[`${ev}_time`] - off(c));

      // Axis: dates on Mondays (day 0 is a Monday), or days since infection
      const ticks = d3.range(Math.ceil(domain[0] / 7) * 7, domain[1] + 0.01, 7);
      const axis = d3.axisBottom(x).tickValues(ticks).tickSizeOuter(0)
        .tickFormat(mode === "aligned" ? d => d : d => d3.timeFormat("%d %b")(new Date(+data.start + d * DAY_MS)));
      gAxis.transition(t).call(axis);
      gAxis.selectAll("text").attr("fill", COL.grey).style("font-size", "14px");
      gAxis.selectAll("line, path").attr("stroke", COL.rule);

      gAxisTitle.selectAll("text").data(mode === "aligned" ? ["Days since infection"] : [])
        .join(enter => enter.append("text").attr("opacity", 0))
        .attr("x", W - M.right).attr("y", H - 6).attr("text-anchor", "end")
        .attr("fill", COL.grey).style("font-size", "13px")
        .text(d => d)
        .transition(t).attr("opacity", 1);

      // Shown events per case
      const shown = c => (s.eventsBy && s.eventsBy[c.case_id]) || s.events || [];

      // Row lines: from infection to the last event shown
      const lineData = cases.filter(c => shown(c).length > 1).map(c => {
        const xs = shown(c).map(ev => tx(c, ev)); // a case can be reported after its outcome
        return { key: c.case_id, x1: d3.min(xs), x2: d3.max(xs), y: yRow.get(c.case_id) };
      });
      gLines.selectAll("line").data(lineData, d => d.key)
        .join(
          enter => enter.append("line").attr("stroke", COL.rule).attr("stroke-width", 2)
            .attr("x1", d => d.x1).attr("x2", d => d.x1).attr("y1", d => d.y).attr("y2", d => d.y),
          update => update,
          exit => exit.transition(t).attr("opacity", 0).remove()
        )
        .transition(t)
        .attr("x1", d => d.x1).attr("x2", d => d.x2).attr("y1", d => d.y).attr("y2", d => d.y)
        .attr("opacity", fade ? 0.25 : 1);

      // Infectious period: onset to outcome
      const bandData = (s.bands || []).filter(id => yRow.has(id)).map(id => {
        const c = data.byId.get(id);
        return { key: id, x1: tx(c, "onset"), x2: tx(c, "outcome"), y: yRow.get(id) };
      });
      gBands.selectAll("rect").data(bandData, d => d.key)
        .join(
          enter => enter.append("rect").attr("fill", COL.band).attr("rx", 3).attr("opacity", 0)
            .attr("x", d => d.x1).attr("width", d => d.x2 - d.x1).attr("y", d => d.y - 9).attr("height", 18),
          update => update,
          exit => exit.transition(t).attr("opacity", 0).remove()
        )
        .transition(t)
        .attr("x", d => d.x1).attr("width", d => d.x2 - d.x1).attr("y", d => d.y - 9)
        .attr("opacity", fade ? 0.25 : 1);

      // Markers. In dot mode the onsets of the rows leave them and stack by whole day
      // of incubation, so the dot histogram is made of the very markers on the rows.
      const baseY = H - M.bottom;
      const dotStack = new Map();
      const markerData = [];
      cases.forEach(c => {
        shown(c).forEach(ev => {
          const d = { key: `${c.case_id}-${ev}`, ev, x: tx(c, ev), y: yRow.get(c.case_id), size: markSize, opacity: 1 };
          if (s.dots && ev === "onset") {
            const bin = Math.floor(c.onset_time - c.infection_time);
            const k = dotStack.get(bin) || 0;
            dotStack.set(bin, k + 1);
            const dotStep = Math.min(14, HIST_H / 8);
            d.x = x(bin + 0.5);
            d.y = baseY - dotStep * (k + 0.5);
            d.size = 60;
            d.opacity = s.hist ? 0 : 1;
          } else if (fade) {
            d.opacity = 0.2;
          }
          markerData.push(d);
        });
      });
      const symbolPath = d => d3.symbol(EVENT_STYLE[d.ev].symbol, d.size)();
      const markerTransform = d => `translate(${d.x},${d.y}) rotate(${EVENT_STYLE[d.ev].rotate || 0})`;
      gMarkers.selectAll("path").data(markerData, d => d.key)
        .join(
          enter => enter.append("path")
            .attr("fill", d => EVENT_STYLE[d.ev].fill)
            .attr("stroke", d => EVENT_STYLE[d.ev].stroke)
            .attr("stroke-width", 1.8)
            .attr("stroke-dasharray", d => EVENT_STYLE[d.ev].dash || null)
            .attr("d", symbolPath)
            .attr("transform", markerTransform)
            .attr("opacity", 0),
          update => update,
          exit => exit.transition(t).attr("opacity", 0).remove()
        )
        .transition(t)
        .attr("d", symbolPath)
        .attr("transform", markerTransform)
        .attr("opacity", d => d.opacity);

      // Event names under the markers
      const labelData = [];
      (s.labels || []).filter(id => yRow.has(id)).forEach(id => {
        const c = data.byId.get(id);
        shown(c).forEach(ev => labelData.push({ key: `${id}-${ev}`, ev, text: eventLabel(c, ev), x: tx(c, ev), y: yRow.get(id) + 30 }));
      });
      gLabels.selectAll("text").data(labelData, d => d.key)
        .join(
          enter => enter.append("text").attr("text-anchor", "middle").style("font-size", "14px").attr("font-weight", 600)
            .attr("fill", d => EVENT_STYLE[d.ev].stroke).attr("x", d => d.x).attr("y", d => d.y).attr("opacity", 0),
          update => update,
          exit => exit.transition(t).attr("opacity", 0).remove()
        )
        .text(d => d.text)
        .transition(t)
        .attr("x", d => d.x).attr("y", d => d.y).attr("opacity", fade ? 0 : 1);

      // Delay brackets on a single row
      const bracketData = (s.brackets || []).filter(b => yRow.has(b.case)).map(b => {
        const c = data.byId.get(b.case);
        const def = DELAYS[b.delay];
        return {
          key: `${b.case}-${b.delay}`, def,
          x1: tx(c, def.from), x2: tx(c, def.to),
          y: yRow.get(b.case) + def.side * (def.side < 0 ? 24 : 50),
          value: c[`${def.to}_time`] - c[`${def.from}_time`]
        };
      });
      const bracketPath = d => {
        const h = 6 * (d.def.side < 0 ? 1 : -1);
        return `M${d.x1},${d.y + h} V${d.y} H${d.x2} V${d.y + h}`;
      };
      const bracketJoin = gBrackets.selectAll("g.ov-bracket").data(bracketData, d => d.key)
        .join(
          enter => {
            const g = enter.append("g").attr("class", "ov-bracket").attr("opacity", 0);
            g.append("path").attr("fill", "none").attr("stroke-width", 2);
            g.append("text").attr("text-anchor", "middle").style("font-size", "14px");
            return g;
          },
          update => update,
          exit => exit.transition(t).attr("opacity", 0).remove()
        );
      bracketJoin.select("path").attr("stroke", d => d.def.color).transition(t).attr("d", bracketPath);
      bracketJoin.select("text").attr("fill", d => d.def.color)
        .text(d => `${d.def.label} · ${fmtDays(d.value)}`)
        .transition(t).attr("x", d => (d.x1 + d.x2) / 2).attr("y", d => d.y + (d.def.side < 0 ? -8 : 18));
      bracketJoin.transition(t).attr("opacity", fade ? 0 : 1);

      // Transmission: an arrow from the infector's row down to the infectee's infection
      const linkData = (s.links || []).filter(([a, b]) => yRow.has(a) && yRow.has(b)).map(([a, b]) => {
        const c = data.byId.get(b);
        return { key: `${a}-${b}`, x: tx(c, "infection"), y1: yRow.get(a), y2: yRow.get(b) - 9 };
      });
      const linkJoin = gLinks.selectAll("g.ov-link").data(linkData, d => d.key)
        .join(
          enter => {
            const g = enter.append("g").attr("class", "ov-link").attr("opacity", 0);
            g.append("line").attr("stroke", COL.navy).attr("stroke-width", 1.8).attr("marker-end", `url(#ov-arrow-${uid})`);
            g.append("circle").attr("r", 4).attr("fill", COL.navy);
            return g;
          },
          update => update,
          exit => exit.transition(t).attr("opacity", 0).remove()
        );
      linkJoin.select("line").transition(t).attr("x1", d => d.x).attr("x2", d => d.x).attr("y1", d => d.y1).attr("y2", d => d.y2);
      linkJoin.select("circle").transition(t).attr("cx", d => d.x).attr("cy", d => d.y1);
      linkJoin.transition(t).attr("opacity", fade ? 0 : 1);

      // Intervals between infector and infectee, drawn under the infectee's row
      const pairData = (s.pairs || []).filter(p => yRow.has(p.from) && yRow.has(p.to)).map(p => {
        const a = data.byId.get(p.from);
        const b = data.byId.get(p.to);
        const def = PAIRS[p.type];
        const y = yRow.get(p.to) + (p.offset != null ? p.offset : def.offset);
        return {
          key: `${p.from}-${p.to}-${p.type}`, def, y, compact: !!p.compact,
          xa: tx(a, def.event), ya: yRow.get(p.from), xb: tx(b, def.event), yb: yRow.get(p.to),
          value: b[`${def.event}_time`] - a[`${def.event}_time`]
        };
      });
      const pairJoin = gPairs.selectAll("g.ov-pair").data(pairData, d => d.key)
        .join(
          enter => {
            const g = enter.append("g").attr("class", "ov-pair").attr("opacity", 0);
            g.append("path").attr("class", "guide").attr("fill", "none").attr("stroke-width", 1).attr("stroke-dasharray", "2 3");
            g.append("path").attr("class", "span").attr("fill", "none").attr("stroke-width", 2.5);
            g.append("text").attr("text-anchor", "middle").style("font-size", "14px").attr("font-weight", 600);
            return g;
          },
          update => update,
          exit => exit.transition(t).attr("opacity", 0).remove()
        );
      pairJoin.select("path.guide").attr("stroke", d => d.def.color)
        .transition(t).attr("d", d => `M${d.xa},${d.ya + 10} V${d.y} M${d.xb},${d.yb + 10} V${d.y}`);
      pairJoin.select("path.span").attr("stroke", d => d.def.color).attr("stroke-dasharray", d => d.def.dash)
        .transition(t).attr("d", d => `M${d.xa},${d.y - 5} V${d.y + 5} M${d.xa},${d.y} H${d.xb} M${d.xb},${d.y - 5} V${d.y + 5}`);
      // compact: the value only, just past the bracket, for slides with many pairs
      pairJoin.select("text").attr("fill", d => d.def.color)
        .attr("text-anchor", d => (d.compact ? "start" : "middle"))
        .text(d => (d.compact ? fmtDays(d.value) : `${d.def.label} · ${fmtDays(d.value)}`))
        .transition(t)
        .attr("x", d => (d.compact ? Math.max(d.xa, d.xb) + 8 : (d.xa + d.xb) / 2))
        .attr("y", d => (d.compact ? d.y + 5 : d.y + 18));
      pairJoin.transition(t).attr("opacity", fade ? 0 : 1);

      // Incubation period of every case in the outbreak, one bar per day
      let histData = [];
      if (s.hist) {
        const bins = d3.rollup(data.cases, v => v.length, c => Math.floor(c.onset_time - c.infection_time));
        const maxN = d3.max(bins.values());
        histData = Array.from(bins, ([bin, n]) => ({ bin, n }))
          .filter(d => d.bin + 1 <= domain[1])
          .map(d => ({ ...d, h: (d.n / maxN) * (HIST_H + 60) }));
      }
      gHist.selectAll("rect").data(histData, d => d.bin)
        .join(
          enter => enter.append("rect").attr("fill", COL.green).attr("opacity", 0.85)
            .attr("x", d => x(d.bin) + 0.5).attr("width", d => Math.max(1, x(d.bin + 1) - x(d.bin) - 1))
            .attr("y", baseY).attr("height", 0),
          update => update,
          exit => exit.transition(t).attr("y", baseY).attr("height", 0).remove()
        )
        .transition(t)
        .attr("x", d => x(d.bin) + 0.5).attr("width", d => Math.max(1, x(d.bin + 1) - x(d.bin) - 1))
        .attr("y", d => baseY - d.h).attr("height", d => d.h);
    }

    return { render, svg: svg.node() };
  }

  // Empirical distributions that can be read off the outbreak. Each delay is a span on one
  // row of the tree: on the case's own row, or on the infectee's row for the generation and
  // serial intervals (from the infector's event to the infectee's).
  const DISTS = {
    incubation: { label: "Incubation period", color: COL.green, span: c => [c.infection_time, c.onset_time] },
    onset_to_report: { label: "Onset to report", color: COL.navy, span: c => [c.onset_time, c.report_time] },
    onset_to_outcome: { label: "Onset to outcome", color: COL.grey, span: c => [c.onset_time, c.outcome_time] },
    gi: { label: "Generation interval", color: COL.amber, span: (c, p) => p && [p.infection_time, c.infection_time] },
    si: { label: "Serial interval", color: COL.red, span: (c, p) => p && [p.onset_time, c.onset_time] }
  };

  // The whole outbreak as a timeline tree: one row per case (infection to its last event),
  // in depth-first order, and a thin vertical link at each moment of transmission.
  // Margins match timeline(), so the tree focused on two cases looks exactly like the
  // timeline slide of those two cases: the zoom out starts from that picture.
  //
  // The tree's ~3,000 marks are drawn on a canvas by one animation loop (SVG animating
  // that many shapes is too slow); the axis and the histogram panels stay in SVG on top.
  //
  //   const view = OutbreakViz.tree(element, data, { height: 540 });
  //   view.render({ focus: [2], bands: [2] }, false);     // as the timeline of case 2
  //   view.render({}, true);                              // zoom out to the whole tree
  //   view.render({ compact: true, highlight: "incubation" });
  //   view.render({ compact: true, dists: ["incubation"] }); // the spans fly to a histogram
  //   view.resize();                                      // after the page or slide is rescaled
  //
  // State fields:
  //   focus      one or two case ids: zoom on their rows, laid out as in timeline(); others hidden
  //   bands      case ids whose infectious period is shaded (focus only)
  //   compact    true: the tree moves left to make room for the histograms
  //   highlight  key of DISTS, or several: their spans are drawn in colour on every row,
  //              one distribution after the other
  //   key        true: a key across the top: one real case and its infector as two
  //              timelines, each delay bracketed and named in its colour (opts.keyCase
  //              picks the case). keyMode "big" draws the same key as the two-case
  //              timeline of that pair (with its generation and serial intervals) so a
  //              slide can open on that picture and send it to the top.
  //   dists      keys of DISTS, drawn as histograms in a 2 x 3 grid. A key new to this
  //              render flies from the tree: the spans line up from zero in its panel,
  //              shrink to their end (the value), then make way for the bars.
  //   maxDelay   last day on the histograms (default 56)
  //   hideTree   true: the tree fades out and the histograms take the whole width (3 x 2)
  //   stats      true: mean and SD in each panel, a line at the mean, a band from mean - SD
  //              to mean + SD: what a mean and an SD capture
  //   tails      true: the bars inside that band fade; the tails, which those two numbers
  //              miss, stay, with the share of values outside the band
  //   fits       families fitted to each delay by maximum likelihood, drawn as curves over
  //              the histograms: "gamma", "lognormal", "weibull" (solid, dashed, dotted)
  //   params     true: the fitted parameters of the first family in fits
  //   compare    true: a key of the families in each panel, the lowest AIC in bold
  function tree(container, data, opts = {}) {
    const W = opts.width || 960;
    const H = opts.height || 480;
    const M = { top: 30, right: 30, bottom: 44, left: 30 };
    const EVS = ["infection", "onset", "report", "outcome"];
    const ZOOM = 900; // duration of a camera move
    const DRAW_IN = 600; // stagger of the highlighted spans, top to bottom of the tree
    const LIFT = 700; // stagger of the spans leaving the tree
    const MOVE = 900;
    const SHRINK = 500;
    const LAND = LIFT + MOVE + SHRINK; // the last span has settled: the bars replace them
    const ease = d3.easeCubicInOut;
    const clamp01 = v => Math.max(0, Math.min(1, v));
    const lerp = (a, b, k) => a + (b - a) * k;

    // Canvas under, SVG on top, both in the same W x H coordinates
    const root = d3.select(container).style("position", "relative");
    const canvas = root.append("canvas")
      .style("position", "absolute").style("left", 0).style("top", 0)
      .style("width", "100%").style("height", "100%").node();
    const ctx = canvas.getContext("2d");
    const svg = root.append("svg")
      .attr("class", "ov-svg")
      .attr("viewBox", `0 0 ${W} ${H}`)
      .attr("preserveAspectRatio", "xMidYMid meet")
      .style("position", "relative");
    const gAxis = svg.append("g").attr("class", "ov-axis").attr("transform", `translate(0,${H - M.bottom})`);
    const gPanels = svg.append("g").attr("class", "ov-panels");
    const gKey = svg.append("g").attr("class", "ov-key").attr("opacity", 0);
    const KEY_H = 128; // height of the key strip above the tree and the panels

    // Depth-first order, children by time of infection, so each chain sits together
    const order = [];
    const queue = data.cases.filter(c => c.infector_id == null).map(c => c.case_id);
    while (queue.length) {
      const id = queue.shift();
      order.push(id);
      const kids = data.byId.get(id).infectees.slice()
        .sort((a, b) => data.byId.get(a).infection_time - data.byId.get(b).infection_time);
      queue.unshift(...kids);
    }
    const rank = new Map(order.map((id, i) => [id, i]));
    const cases = order.map(id => data.byId.get(id));
    const links = cases.filter(c => c.infector_id != null);
    const allT = data.cases.flatMap(c => EVS.map(ev => c[`${ev}_time`]));
    const fullDomain = [Math.floor(d3.min(allT)) - 3, Math.ceil(d3.max(allT)) + 3];
    const fitCache = new Map(); // fitted families per delay, computed on first use
    const infector = c => (c.infector_id != null ? data.byId.get(c.infector_id) : null);
    const toDate = d => new Date(+data.start + d * DAY_MS);

    // Spans of one distribution, in tree order
    const spansOf = key => cases.flatMap(c => {
      const s = DISTS[key].span(c, infector(c));
      return s ? [{ id: c.case_id, t0: s[0], t1: s[1], value: s[1] - s[0] }] : [];
    });

    // ---- Camera ------------------------------------------------------------------
    // x(t) = xA + (t - tA) * kx and y(rank) = yA + (rank - rA) * ky around an anchor
    // (the first focused case), so a zoom can scale geometrically about that point.
    // f is how "focused" the styling is (1: two-case timeline, 0: whole tree).
    let anchor = { t: 0, r: 0 };
    const camera = s => {
      let x0, x1, d0, d1, y0, y1, r0, r1;
      if (s.focus) {
        [d0, d1] = extent(data, s.focus);
        [x0, x1] = [M.left, W - M.right];
        const area = [M.top, H - M.bottom - 20];
        const step = Math.min(s.rowStep || 170, (area[1] - area[0]) / s.focus.length);
        const top = area[0] + (area[1] - area[0] - s.focus.length * step) / 2;
        r0 = rank.get(s.focus[0]);
        r1 = s.focus.length > 1 ? rank.get(s.focus[1]) : r0 + 1;
        [y0, y1] = [top + step / 2, top + step * 1.5];
      } else {
        [d0, d1] = fullDomain;
        [x0, x1] = [M.left, s.compact ? 340 : W - M.right];
        [r0, r1] = [0, order.length - 1];
        [y0, y1] = [s.key ? KEY_H + 16 : M.top, H - M.bottom - 10];
      }
      const kx = (x1 - x0) / (d1 - d0);
      const ky = (y1 - y0) / (r1 - r0);
      const focusStep = s.focus ? y1 - y0 : 170;
      return {
        kx, ky, xA: x0 + (anchor.t - d0) * kx, yA: y0 + (anchor.r - r0) * ky, right: x1,
        f: s.focus ? 1 : 0,
        dim: [].concat(s.highlight || []).length ? 1 : 0,
        markFull: s.compact ? 2.5 : 4,
        markFocus: Math.max(22, Math.min(150, focusStep * focusStep * 0.09)),
        band: s.focus ? 1 : 0,
        tree: s.hideTree ? 0 : 1,
        axis: s.hideTree && !s.focus ? 0 : 1 // a hidden tree focused on cases keeps its dates
      };
    };
    const blend = (a, b, k) => ({
      kx: a.kx * Math.pow(b.kx / a.kx, k), // geometric, so the zoom feels even
      ky: a.ky * Math.pow(b.ky / a.ky, k),
      xA: lerp(a.xA, b.xA, k), yA: lerp(a.yA, b.yA, k), right: lerp(a.right, b.right, k),
      f: lerp(a.f, b.f, k), dim: lerp(a.dim, b.dim, k),
      markFull: lerp(a.markFull, b.markFull, k), markFocus: lerp(a.markFocus, b.markFocus, k),
      band: lerp(a.band, b.band, k),
      tree: lerp(a.tree, b.tree, b.tree > a.tree ? k * k * k : k), // appears late, once the zoom has settled
      axis: lerp(a.axis, b.axis, k)
    });

    let cam = null; // the camera now
    let move = null; // { from, to, start }
    let state = {};
    let highlights = []; // [{ key, spans, start }]
    const Z_ORDER = ["si", "gi", "onset_to_outcome", "onset_to_report", "incubation"]; // bottom to top
    const HL_STAGGER = 300; // between two distributions highlighted, or flown, together
    let flights = []; // { key, items, start }
    let timer = null;

    // ---- Canvas drawing ------------------------------------------------------------
    // Symbols as d3 draws them (same sizes as the SVG timelines), offset to (x, y)
    const SQ3 = Math.sqrt(3);
    const C45 = Math.SQRT1_2;
    const symbol = {
      infection: (x, y, s) => { const r = Math.sqrt(s / Math.PI); ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, 2 * Math.PI); },
      onset: (x, y, s) => {
        const h = -Math.sqrt(s / (SQ3 * 3));
        ctx.moveTo(x, y + h * 2); ctx.lineTo(x - SQ3 * h, y - h); ctx.lineTo(x + SQ3 * h, y - h); ctx.closePath();
      },
      report: (x, y, s) => { const w = Math.sqrt(s); ctx.rect(x - w / 2, y - w / 2, w, w); },
      outcome: (x, y, s) => { // a cross turned 45 degrees
        const r = Math.sqrt(s / 5) / 2;
        const pts = [[-3, -1], [-1, -1], [-1, -3], [1, -3], [1, -1], [3, -1], [3, 1], [1, 1], [1, 3], [-1, 3], [-1, 1], [-3, 1]];
        pts.forEach(([px, py], i) => {
          const rx = (px - py) * C45 * r;
          const ry = (px + py) * C45 * r;
          i ? ctx.lineTo(x + rx, y + ry) : ctx.moveTo(x + rx, y + ry);
        });
        ctx.closePath();
      }
    };

    function fitCanvas() {
      const rect = canvas.getBoundingClientRect(); // includes reveal.js scaling
      if (!rect.width) return false; // slide not displayed
      const ratio = window.devicePixelRatio || 1;
      const w = Math.round(rect.width * ratio);
      const h = Math.round(rect.height * ratio);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      ctx.setTransform(w / W, 0, 0, h / H, 0, 0);
      return true;
    }

    // Axis follows the camera: Mondays when zoomed in (day 0 is a Monday), months otherwise
    function drawAxis(c) {
      gAxis.attr("opacity", c.axis);
      const d0 = anchor.t + (M.left - c.xA) / c.kx;
      const d1 = anchor.t + (c.right - c.xA) / c.kx;
      const ax = d3.scaleLinear().domain([d0, d1]).range([M.left, c.right]);
      const weekly = d1 - d0 <= 70;
      const ticks = weekly
        ? d3.range(Math.ceil(d0 / 7) * 7, d1 + 0.01, 7)
        : d3.timeMonth.range(toDate(d0), toDate(d1)).map(m => (m - data.start) / DAY_MS);
      gAxis.call(d3.axisBottom(ax).tickValues(ticks).tickSizeOuter(0)
        .tickFormat(d => d3.timeFormat(weekly ? "%d %b" : "%b")(toDate(d))));
      gAxis.selectAll("text").attr("fill", COL.grey).style("font-size", "14px");
      gAxis.selectAll("line, path").attr("stroke", COL.rule);
    }

    function draw(now) {
      canvas.style.opacity = cam.tree;
      drawAxis(cam);
      if (cam.tree < 0.01 && !flights.length) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        return;
      }
      if (!fitCanvas()) return;
      const c = cam;
      const x = t => c.xA + (t - anchor.t) * c.kx;
      const y = r => c.yA + (r - anchor.r) * c.ky;
      const focusSet = new Set(state.focus || []);
      const isFocus = id => focusSet.has(id) || !!(move && move.focus.has(id));
      const others = (1 - c.f) * (1 - 0.6 * c.dim); // opacity of the rest of the tree

      ctx.clearRect(0, 0, W, H);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, W, H - M.bottom + 1);
      ctx.clip();

      // Infectious period of the focused cases
      if (c.band > 0.01) {
        ctx.globalAlpha = c.band;
        ctx.fillStyle = COL.band;
        (state.bands || (move && move.bands) || []).forEach(id => {
          const k = data.byId.get(id);
          ctx.fillRect(x(k.onset_time), y(rank.get(id)) - 9, x(k.outcome_time) - x(k.onset_time), 18);
        });
      }

      // Row lines and links, twice: the focused cases, then the rest
      const passes = [
        { pick: k => isFocus(k.case_id), alpha: lerp(0.8 * (1 - 0.6 * c.dim), 1, c.f) },
        { pick: k => !isFocus(k.case_id), alpha: others * 0.8 }
      ];
      passes.forEach(pass => {
        if (pass.alpha < 0.01) return;
        ctx.globalAlpha = pass.alpha;
        ctx.strokeStyle = COL.rule;
        ctx.lineWidth = lerp(0.7, 2, c.f);
        ctx.beginPath();
        cases.forEach(k => {
          if (!pass.pick(k)) return;
          const yy = y(rank.get(k.case_id));
          const ts = EVS.map(ev => k[`${ev}_time`]);
          ctx.moveTo(x(Math.min(...ts)), yy);
          ctx.lineTo(x(Math.max(...ts)), yy);
        });
        ctx.stroke();
      });

      // Links: hairlines, and the focused link as the arrow of the timeline slide
      if (others > 0.01) {
        ctx.globalAlpha = others;
        ctx.strokeStyle = COL.rule;
        ctx.lineWidth = 0.6;
        ctx.beginPath();
        links.forEach(k => {
          if (isFocus(k.case_id) && isFocus(k.infector_id)) return;
          const xx = x(k.infection_time);
          ctx.moveTo(xx, y(rank.get(k.infector_id)));
          ctx.lineTo(xx, y(rank.get(k.case_id)));
        });
        ctx.stroke();
      }
      links.forEach(k => {
        if (!(isFocus(k.case_id) && isFocus(k.infector_id))) return;
        const xx = x(k.infection_time);
        const y1 = y(rank.get(k.infector_id));
        const y2 = y(rank.get(k.case_id)) - 9 * c.f;
        ctx.globalAlpha = lerp(others, 1, c.f);
        ctx.strokeStyle = c.f > 0.5 ? COL.navy : COL.rule;
        ctx.fillStyle = COL.navy;
        ctx.lineWidth = lerp(0.6, 1.8, c.f);
        ctx.beginPath(); ctx.moveTo(xx, y1); ctx.lineTo(xx, y2 - 6 * c.f); ctx.stroke();
        if (c.f > 0.01) {
          ctx.globalAlpha = c.f;
          ctx.beginPath(); ctx.moveTo(xx - 4.5, y2 - 8); ctx.lineTo(xx + 4.5, y2 - 8); ctx.lineTo(xx, y2); ctx.closePath(); ctx.fill();
          ctx.beginPath(); ctx.arc(xx, y1, 4, 0, 2 * Math.PI); ctx.fill();
        }
      });

      // Event markers, batched by event type
      [true, false].forEach(focused => {
        const alpha = focused ? lerp(0.9 * (1 - 0.7 * c.dim), 1, c.f) : others * 0.9;
        if (alpha < 0.01) return;
        const size = focused ? lerp(c.markFull, c.markFocus, c.f) : c.markFull;
        EVS.forEach(ev => {
          const st = EVENT_STYLE[ev];
          ctx.globalAlpha = alpha;
          ctx.beginPath();
          cases.forEach(k => {
            if (isFocus(k.case_id) !== focused) return;
            symbol[ev](x(k[`${ev}_time`]), y(rank.get(k.case_id)), size);
          });
          ctx.fillStyle = st.fill;
          ctx.fill();
          if (ev === "infection") {
            ctx.strokeStyle = st.stroke;
            ctx.lineWidth = focused ? lerp(0.5, 1.8, c.f) : 0.5;
            ctx.setLineDash(focused && c.f > 0.5 ? [3, 2] : []);
            ctx.stroke();
            ctx.setLineDash([]);
          }
        });
      });

      // Highlighted spans, drawn in from the top of the tree, one distribution after the
      // other. Where they overlap, longer spans go under shorter ones: the intervals between
      // infector and infectee first, onset to outcome under onset to report, so each row
      // still shows every delay it can (the key lists them in the same order)
      highlights.slice().sort((a, b) => Z_ORDER.indexOf(a.key) - Z_ORDER.indexOf(b.key)).forEach(hl => {
        ctx.globalAlpha = 1;
        ctx.strokeStyle = DISTS[hl.key].color;
        ctx.lineWidth = 1.6;
        ctx.lineCap = "round";
        ctx.beginPath();
        hl.spans.forEach(sp => {
          const k = ease(clamp01((now - hl.start - (rank.get(sp.id) / order.length) * DRAW_IN) / 500));
          if (k <= 0) return;
          const yy = y(rank.get(sp.id));
          ctx.moveTo(x(sp.t0), yy);
          ctx.lineTo(lerp(x(sp.t0), x(sp.t1), k), yy);
        });
        ctx.stroke();
      });
      ctx.restore();

      // Spans flying to their histogram (not clipped: they cross the axis). Each span is a
      // thin block: it lines up from zero in the panel, then narrows to its day and thickens
      // to its slot, so the stacked blocks are exactly the bar that replaces them.
      // Filled as one path, so touching blocks show no seams.
      flights.forEach(fl => {
        const e = now - fl.start;
        ctx.fillStyle = DISTS[fl.key].color;
        [true, false].forEach(kept => {
          ctx.beginPath();
          let alpha = 1;
          fl.items.forEach(it => {
            if (it.kept !== kept) return;
            const m = ease(clamp01((e - it.wait) / MOVE));
            const q = ease(clamp01((e - it.wait - MOVE) / SHRINK));
            const xa = lerp(lerp(it.xa0, it.xa1, m), it.binA, q);
            const xb = lerp(lerp(it.xb0, it.xb1, m), it.binB, q);
            const yc = lerp(it.y0, it.yc, m);
            const h = lerp(1.6, it.slotH, q);
            ctx.rect(xa, yc - h / 2, Math.max(0.5, xb - xa), h);
            alpha = kept ? lerp(1, 0.85, q) : Math.min(alpha, 1 - m); // ends at the bars' opacity
          });
          ctx.globalAlpha = alpha;
          ctx.fill();
        });
      });
      ctx.globalAlpha = 1;
    }

    // One loop for everything that moves; it stops when nothing does
    function tick() {
      const now = d3.now();
      if (move) {
        const k = ease(clamp01((now - move.start) / ZOOM));
        cam = blend(move.from, move.to, k);
        if (k >= 1) move = null;
      }
      // A flight that has landed hands over to its bars in the same frame
      flights = flights.filter(fl => {
        if (now - fl.start < LAND) return true;
        fl.land();
        return false;
      });
      draw(now);
      const busy = move || flights.length || highlights.some(hl => now - hl.start < DRAW_IN + 500);
      if (!busy && timer) {
        timer.stop();
        timer = null;
      }
    }
    const loop = () => {
      if (!timer) timer = d3.timer(tick);
    };

    function render(s, animate = true) {
      const now = d3.now();
      if (s.focus) anchor = { t: data.byId.get(s.focus[0]).infection_time, r: rank.get(s.focus[0]) };
      const target = camera(s);
      if (animate && cam) {
        move = { from: cam, to: target, start: now, focus: new Set(state.focus || []), bands: state.bands };
      } else {
        cam = target;
        move = null;
      }
      state = s;

      highlights = [].concat(s.highlight || []).map((key, i) =>
        highlights.find(hl => hl.key === key) ||
        { key, spans: spansOf(key), start: animate ? now + i * HL_STAGGER : -1e9 });
      if (!animate) flights = [];
      drawKey(s, animate);

      // Histogram panels: 2 columns x 3 rows to the right of the compact tree, or
      // 3 columns x 2 rows over the whole width once the tree is gone
      const maxDelay = s.maxDelay || 56;
      const grid = s.hideTree
        ? { x0: M.left, x1: W - M.right, y0: 10, y1: H - 4, cols: 3, rows: 2, gapX: 40, gapY: 30, head: 56 }
        : { x0: 400, x1: W - M.right, y0: s.key ? KEY_H + 10 : 10, y1: H - 4, cols: 2, rows: 3, gapX: 36, gapY: 26, head: 24 };
      const pw = (grid.x1 - grid.x0 - grid.gapX * (grid.cols - 1)) / grid.cols;
      const ph = (grid.y1 - grid.y0 - grid.gapY * (grid.rows - 1)) / grid.rows;
      const base = ph - 18;
      const hx = d3.scaleLinear().domain([0, maxDelay]).range([0, pw]);
      const tr = sel => (animate ? sel.transition().duration(ZOOM).ease(ease) : sel.interrupt());
      const fmt = v => `${v.toFixed(1)} d`;

      const fitsOf = key => {
        if (!fitCache.has(key)) {
          const values = spansOf(key).map(d => d.value);
          fitCache.set(key, Object.fromEntries(Object.keys(FAMILIES).map(f => [f, fitDelay(values, f)])));
        }
        return fitCache.get(key);
      };
      const panelData = (s.dists || []).map((key, i) => {
        const spans = spansOf(key);
        const values = spans.map(d => d.value);
        const mean = d3.mean(values);
        const sd = d3.deviation(values);
        const counts = d3.rollup(spans.filter(d => d.value < maxDelay), v => v.length, d => Math.floor(d.value));
        const bins = d3.range(0, maxDelay).map(b => ({
          b, n: counts.get(b) || 0,
          inside: b + 0.5 >= mean - sd && b + 0.5 <= mean + sd // judged at the middle of the day
        }));
        return {
          key, def: DISTS[key], spans, bins, mean, sd, fits: fitsOf(key),
          outside: values.filter(v => v < mean - sd || v > mean + sd).length / values.length,
          hy: d3.scaleLinear().domain([0, d3.max(bins, b => b.n)]).range([0, base - grid.head]),
          px: grid.x0 + (i % grid.cols) * (pw + grid.gapX),
          py: grid.y0 + Math.floor(i / grid.cols) * (ph + grid.gapY)
        };
      });
      const before = new Set(gPanels.selectAll("g.ov-panel").data().map(d => d.key));
      const panels = gPanels.selectAll("g.ov-panel").data(panelData, d => d.key)
        .join(
          enter => {
            const g = enter.append("g").attr("class", "ov-panel").attr("opacity", 0)
              .attr("transform", d => `translate(${d.px},${d.py})`);
            g.append("text").attr("x", 0).attr("y", 14)
              .style("font-size", "14px").attr("font-weight", 600).attr("fill", d => d.def.color).text(d => d.def.label);
            g.append("g").attr("class", "stats stats-back").attr("opacity", 0)
              .append("rect").attr("class", "sd-band").attr("fill", d => d.def.color).attr("fill-opacity", 0.12);
            g.append("g").attr("class", "bars");
            const st = g.append("g").attr("class", "stats stats-front").attr("opacity", 0);
            st.append("line").attr("class", "mean").attr("stroke", COL.ink).attr("stroke-width", 2);
            st.append("text").attr("class", "mean-label").attr("text-anchor", "end")
              .style("font-size", "13px").attr("font-weight", 600).attr("fill", COL.ink);
            st.append("text").attr("class", "sd-label").attr("text-anchor", "end")
              .style("font-size", "13px").attr("fill", COL.ink);
            g.append("g").attr("class", "fits");
            g.append("g").attr("class", "fit-labels");
            g.append("text").attr("class", "tail-label").attr("text-anchor", "end").attr("opacity", 0)
              .style("font-size", "13px").attr("font-weight", 600).attr("fill", d => d.def.color);
            g.append("g").attr("class", "xaxis").attr("transform", `translate(0,${base})`);
            return g;
          },
          update => update,
          exit => {
            exit.each(d => { flights = flights.filter(fl => fl.key !== d.key); });
            return exit.remove();
          }
        );
      // New panels fade in where they are; existing ones move to the current layout
      panels.each(function (d) {
        const g = d3.select(this);
        if (animate && !before.has(d.key)) g.transition().duration(500).attr("opacity", 1);
        else tr(g).attr("opacity", 1).attr("transform", `translate(${d.px},${d.py})`);
      });

      // A new panel: its spans leave the tree (top first), line up from zero in the panel
      // stacked by day of their value, then settle into their slot of the bar
      const tc = target; // the tree does not move while spans fly
      const tx = t => tc.xA + (t - anchor.t) * tc.kx;
      const ty = id => tc.yA + (rank.get(id) - anchor.r) * tc.ky;
      let nFresh = 0;
      panels.each(function (d) {
        const g = d3.select(this);
        const fresh = animate && !before.has(d.key);
        const flightStart = fresh ? now + HL_STAGGER * nFresh++ : now;
        const bars = g.select("g.bars").selectAll("rect").data(d.bins, b => b.b)
          .join(enter => enter.append("rect").attr("fill", d.def.color)
            .attr("x", b => hx(b.b) + 0.3).attr("width", b => Math.max(0.5, hx(b.b + 1) - hx(b.b) - 0.6))
            .attr("y", b => base - d.hy(b.n)).attr("height", b => d.hy(b.n)));
        // the bars recede under the tails' band, and behind fitted curves
        const barOpacity = b => (s.tails && b.inside ? 0.22 : [].concat(s.fits || []).length ? 0.28 : 0.85);
        if (fresh) {
          bars.attr("fill-opacity", 0); // a fresh panel's bars wait for its spans to land
        } else {
          tr(bars)
            .attr("x", b => hx(b.b) + 0.3).attr("width", b => Math.max(0.5, hx(b.b + 1) - hx(b.b) - 0.6))
            .attr("y", b => base - d.hy(b.n)).attr("height", b => d.hy(b.n))
            .attr("fill-opacity", barOpacity);
        }

        // Mean and SD: the numbers, a line at the mean, a band of one SD either side
        const lo = Math.max(0, d.mean - d.sd);
        const hi = Math.min(maxDelay, d.mean + d.sd);
        tr(g.selectAll("g.stats")).attr("opacity", s.stats ? 1 : 0);
        const st = g.select("g.stats-front");
        tr(g.select("rect.sd-band"))
          .attr("x", hx(lo)).attr("width", hx(hi) - hx(lo)).attr("y", grid.head - 18).attr("height", base - grid.head + 18);
        tr(st.select("line.mean"))
          .attr("x1", hx(d.mean)).attr("x2", hx(d.mean)).attr("y1", base).attr("y2", grid.head - 18);
        st.select("text.mean-label").text(`Mean ${fmt(d.mean)}`);
        st.select("text.sd-label").text(`SD ${fmt(d.sd)}`);
        tr(st.select("text.mean-label")).attr("x", pw).attr("y", s.hideTree ? 14 : 30);
        tr(st.select("text.sd-label")).attr("x", pw).attr("y", s.hideTree ? 30 : 46);
        g.select("text.tail-label").text(`${Math.round(d.outside * 100)}% outside mean ± SD`);
        tr(g.select("text.tail-label")).attr("x", pw).attr("y", s.hideTree ? 46 : 62).attr("opacity", s.tails ? 1 : 0);

        // Fitted curves, scaled to counts per day; a new curve draws itself from zero
        const fitKeys = [].concat(s.fits || []);
        const top = grid.head - 18;
        const curve = fit => {
          const n = d.spans.length;
          const pts = d3.range(0.05, maxDelay, 0.2).map(x => [hx(x), Math.max(top, base - d.hy(n * fit.pdf(x)))]);
          return d3.line()(pts);
        };
        const fitData = fitKeys.map(f => ({ f, fit: d.fits[f], F: FAMILIES[f] }));
        g.select("g.fits").selectAll("path").data(fitData, c => c.f)
          .join(
            enter => {
              const pth = enter.append("path").attr("fill", "none").attr("stroke", d.def.color).attr("stroke-width", 2.4)
                .attr("stroke-linejoin", "round").attr("d", c => curve(c.fit));
              pth.each(function (c) {
                const el = d3.select(this);
                if (!animate) return el.attr("stroke-dasharray", c.F.dash);
                if (c.F.dash) return el.attr("stroke-dasharray", c.F.dash).attr("opacity", 0)
                  .transition().duration(ZOOM).attr("opacity", 1);
                const len = this.getTotalLength();
                el.attr("stroke-dasharray", `${len} ${len}`).attr("stroke-dashoffset", len)
                  .transition().duration(ZOOM * 1.4).ease(d3.easeCubicInOut).attr("stroke-dashoffset", 0)
                  .on("end", () => el.attr("stroke-dasharray", null));
              });
              return pth;
            },
            update => update.attr("d", c => curve(c.fit)),
            exit => (animate ? exit.transition().duration(400).attr("opacity", 0).remove() : exit.remove())
          );

        // Top right: the parameters of the first family, or a key of the families compared
        const best = d3.least(fitData, c => c.fit.aic);
        const labelRows = s.compare
          ? fitData.map(c => ({ id: c.f, text: c.F.label, bold: c === best, dash: c.F.dash, sample: true }))
          : s.params && fitData.length
            ? [{ id: "family", text: fitData[0].F.label, bold: true }, { id: "par", text: fitData[0].F.params(fitData[0].fit.par) }]
            : [];
        const y0 = s.hideTree ? 14 : 30;
        const rows = g.select("g.fit-labels").selectAll("g.fit-label").data(labelRows, r => r.id)
          .join(
            enter => {
              const r = enter.append("g").attr("class", "fit-label").attr("opacity", 0);
              r.append("line").attr("stroke", d.def.color).attr("stroke-width", 2.4);
              r.append("text").attr("text-anchor", "end").style("font-size", "13px").attr("fill", COL.ink);
              return r;
            },
            update => update,
            exit => (animate ? exit.transition().duration(300).attr("opacity", 0).remove() : exit.remove())
          );
        rows.attr("transform", (r, i) => `translate(0,${y0 + i * 16})`);
        rows.select("text").text(r => r.text).attr("font-weight", r => (r.bold ? 700 : 400))
          .attr("x", r => (r.sample ? pw - 30 : pw));
        rows.select("line").attr("x1", pw - 24).attr("x2", pw).attr("y1", -4.5).attr("y2", -4.5)
          .attr("stroke-dasharray", r => r.dash).attr("opacity", r => (r.sample ? 1 : 0));
        (animate ? rows.transition().delay(fitKeys.length ? ZOOM * 0.6 : 0).duration(400) : rows).attr("opacity", 1);

        if (fresh) {
          const stack = new Map();
          const items = d.spans.map(sp => {
            const kept = sp.value < maxDelay;
            const b = Math.floor(Math.min(sp.value, maxDelay - 1));
            const k = stack.get(b) || 0;
            if (kept) stack.set(b, k + 1);
            const slotTop = d.py + base - d.hy(k + 1);
            const slotBottom = d.py + base - d.hy(k);
            return {
              kept,
              xa0: tx(sp.t0), xb0: tx(sp.t1), y0: ty(sp.id),
              xa1: d.px + hx(0), xb1: d.px + hx(Math.min(sp.value, maxDelay)),
              yc: (slotTop + slotBottom) / 2, slotH: slotBottom - slotTop,
              binA: d.px + hx(b) + 0.3, binB: d.px + hx(b + 1) - 0.3, // as the bar rects
              wait: (rank.get(sp.id) / order.length) * LIFT
            };
          });
          flights.push({ key: d.key, items, start: flightStart, land: () => bars.attr("fill-opacity", 0.85) });
        }

        const ticks = d3.range(0, maxDelay + 1, 14);
        tr(g.select("g.xaxis")).attr("transform", `translate(0,${base})`)
          .call(d3.axisBottom(hx).tickValues(ticks).tickSizeOuter(0)
            .tickFormat(v => (v === ticks[ticks.length - 1] ? `${v} d` : v)));
        g.select("g.xaxis").selectAll("text").attr("fill", COL.grey).style("font-size", "12px");
        g.select("g.xaxis").selectAll("line, path").attr("stroke", COL.rule);
      });

      draw(now);
      if (animate) loop();
    }

    // ---- Key: one real case and its infector, each delay named in its colour -------
    // The case: opts.keyCase, or the case whose events come in the textbook order with
    // every delay closest to the outbreak's median. Textbook order: the infector infects
    // between its own onset and its report (so not at a funeral), and each person goes
    // infection, onset, report, outcome.
    const keyCase = (() => {
      if (opts.keyCase != null) return data.byId.get(opts.keyCase);
      const keys = Object.keys(DISTS);
      const medians = Object.fromEntries(keys.map(k => [k, d3.median(spansOf(k), d => d.value)]));
      const ordered = ts => d3.pairs(ts).every(([a, b]) => b - a >= 1.5);
      const clean = links.filter(c => {
        const p = infector(c);
        return ordered([p.infection_time, p.onset_time, c.infection_time, p.report_time, p.outcome_time]) &&
          ordered([c.infection_time, c.onset_time, c.report_time, c.outcome_time]);
      });
      const score = c => d3.sum(keys, k => {
        const sp = DISTS[k].span(c, infector(c));
        return Math.abs(sp[1] - sp[0] - medians[k]) / medians[k];
      });
      return d3.least(clean, score);
    })();

    // The key in two layouts. "big" is the two-case timeline of the pair exactly as
    // timeline() draws it (rows, markers, arrow, infectious period, generation and serial
    // intervals under the infectee); "small" is the strip across the top. Every element
    // exists in both, so going from one to the other is a single animated move.
    const gKeyBig = gKey.append("g");
    function keyLayout(mode) {
      const c = keyCase;
      const p = infector(c);
      if (mode === "big") {
        const area = [M.top, H - M.bottom - 20];
        const step = Math.min(170, (area[1] - area[0]) / 2);
        const top = area[0] + (area[1] - area[0] - 2 * step) / 2;
        return {
          big: true,
          kx: d3.scaleLinear().domain(extent(data, [p.case_id, c.case_id])).range([M.left, W - M.right]),
          row: { infector: top + step / 2, case: top + step * 1.5 },
          mark: Math.max(22, Math.min(150, step * step * 0.09)),
          bracketY: key => ({ gi: top + step * 1.5 + PAIRS.gi.offset, si: top + step * 1.5 + PAIRS.si.offset }[key] || top + step * 1.5)
        };
      }
      const last = Math.max(p.outcome_time, p.report_time, c.outcome_time, c.report_time);
      return {
        big: false,
        kx: d3.scaleLinear().domain([p.infection_time - 1, last + 1]).range([M.left, 560]),
        row: { infector: 90, case: 116 },
        mark: 60,
        bracketY: key => 8 + Z_ORDER.indexOf(key) * 15 // listed top to bottom as layered on the tree
      };
    }

    function drawKey(s, animate) {
      const mode = s.keyMode || (s.key ? "small" : null);
      const tr = sel => (animate ? sel.transition().duration(ZOOM).ease(ease) : sel.interrupt());
      tr(gKey).attr("opacity", mode ? 1 : 0);
      if (!keyCase) return;
      const L = keyLayout(mode || "small");
      const c = keyCase;
      const p = infector(c);
      const kx = L.kx;
      const g = gKeyBig;
      const show = (sel, on) => tr(sel).attr("opacity", on ? 1 : 0);

      // Infectious period of the infector (as on the timeline slide; big only)
      const band = g.selectAll("rect.key-band").data([p]).join(e => e.append("rect").attr("class", "key-band")
        .attr("fill", COL.band).attr("rx", 3));
      tr(band).attr("x", kx(p.onset_time)).attr("width", kx(p.outcome_time) - kx(p.onset_time))
        .attr("y", L.row.infector - 9).attr("height", 18).attr("opacity", L.big ? 1 : 0);

      // The two timelines, named on the right (small only)
      const people = [{ who: "infector", k: p, label: "Infector" }, { who: "case", k: c, label: "Infectee" }];
      const rows = g.selectAll("line.key-row").data(people).join(e => e.append("line").attr("class", "key-row")
        .attr("stroke", COL.rule).attr("stroke-width", 2));
      tr(rows).attr("x1", d => kx(d3.min(EVS, ev => d.k[`${ev}_time`]))).attr("x2", d => kx(d3.max(EVS, ev => d.k[`${ev}_time`])))
        .attr("y1", d => L.row[d.who]).attr("y2", d => L.row[d.who]);
      const names = g.selectAll("text.key-name").data(people).join(e => e.append("text").attr("class", "key-name")
        .attr("fill", COL.grey).style("font-size", "13px").text(d => d.label));
      tr(names).attr("x", 580).attr("y", d => L.row[d.who] + 4.5).attr("opacity", L.big ? 0 : 1);

      // Brackets: guides from the events, the span, its name (small) or name and value (big)
      const brackets = Z_ORDER.map(key => {
        const def = DISTS[key];
        const [t0, t1] = def.span(c, p);
        const pair = def.span.length > 1;
        return { key, def, t0, t1, value: t1 - t0, y: L.bracketY(key), from: pair ? "infector" : "case", shown: !L.big || pair };
      });
      const guide = d => (L.big
        ? `M${kx(d.t0)},${L.row[d.from] + 10} V${d.y} M${kx(d.t1)},${L.row.case + 10} V${d.y}`
        : `M${kx(d.t0)},${d.y} V${L.row[d.from] - 6} M${kx(d.t1)},${d.y} V${L.row.case - 6}`);
      const span = d => `M${kx(d.t0)},${d.y - 5} V${d.y + 5} M${kx(d.t0)},${d.y} H${kx(d.t1)} M${kx(d.t1)},${d.y - 5} V${d.y + 5}`;
      const bg = g.selectAll("g.key-bracket").data(brackets, d => d.key).join(e => {
        const b = e.append("g").attr("class", "key-bracket");
        b.append("path").attr("class", "guide").attr("fill", "none").attr("stroke", d => d.def.color).attr("stroke-width", 0.9);
        b.append("path").attr("class", "span").attr("fill", "none").attr("stroke", d => d.def.color).attr("stroke-width", 2.5)
          .attr("stroke-dasharray", d => (d.key === "gi" ? PAIRS.gi.dash : null));
        b.append("text").attr("class", "name").attr("fill", d => d.def.color).style("font-size", "13px").attr("font-weight", 600)
          .text(d => d.def.label);
        b.append("text").attr("class", "value").attr("fill", d => d.def.color).style("font-size", "14px").attr("font-weight", 600)
          .attr("text-anchor", "middle").text(d => `${d.def.label} · ${fmtDays(d.value)}`);
        return b;
      });
      bg.select("path.guide").attr("stroke-dasharray", L.big ? "2 3" : "1 3");
      tr(bg.select("path.guide")).attr("d", guide);
      tr(bg.select("path.span")).attr("d", span);
      tr(bg.select("text.name")).attr("x", 580).attr("y", d => d.y + 4.5).attr("opacity", L.big ? 0 : 1);
      // Values only on the pair's intervals, and out of the way quickly once the key shrinks
      const vals = bg.select("text.value");
      tr(vals).attr("x", d => (kx(d.t0) + kx(d.t1)) / 2).attr("y", d => d.y + 18);
      (animate ? vals.transition("fade").duration(ZOOM * 0.3).delay(L.big ? ZOOM * 0.7 : 0) : vals.interrupt("fade"))
        .attr("opacity", d => (L.big && d.shown ? 1 : 0));
      tr(bg).attr("opacity", d => (d.shown ? 1 : 0));

      // Transmission arrow from the infector's row to the infectee's infection
      const xT = kx(c.infection_time);
      const arrow = g.selectAll("g.key-arrow").data([0]).join(e => {
        const a = e.append("g").attr("class", "key-arrow");
        a.append("line").attr("stroke", COL.navy);
        a.append("path").attr("fill", COL.navy);
        a.append("circle").attr("fill", COL.navy);
        return a;
      });
      const tipY = L.row.case - 9;
      const head = L.big ? 7 : 5;
      tr(arrow.select("line")).attr("x1", xT).attr("x2", xT).attr("y1", L.row.infector).attr("y2", tipY - head)
        .attr("stroke-width", L.big ? 1.8 : 1.4);
      tr(arrow.select("path")).attr("d", `M${xT - head * 0.6},${tipY - head} L${xT + head * 0.6},${tipY - head} L${xT},${tipY} Z`);
      tr(arrow.select("circle")).attr("cx", xT).attr("cy", L.row.infector).attr("r", L.big ? 4 : 3);

      // Markers on both timelines
      const marks = people.flatMap(d => EVS.map(ev => ({ key: `${d.who}-${ev}`, t: d.k[`${ev}_time`], ev, who: d.who })));
      const mk = g.selectAll("path.key-mark").data(marks, d => d.key).join(e => e.append("path").attr("class", "key-mark")
        .attr("fill", d => EVENT_STYLE[d.ev].fill).attr("stroke", d => EVENT_STYLE[d.ev].stroke)
        .attr("stroke-dasharray", d => EVENT_STYLE[d.ev].dash || null));
      tr(mk).attr("d", d => d3.symbol(EVENT_STYLE[d.ev].symbol, L.mark)())
        .attr("transform", d => `translate(${kx(d.t)},${L.row[d.who]}) rotate(${EVENT_STYLE[d.ev].rotate || 0})`)
        .attr("stroke-width", L.big ? 1.8 : 1.5);
    }

    // Redraw at the new size, e.g. when reveal.js rescales the slide
    function resize() {
      if (cam) draw(d3.now());
    }

    return { render, resize, svg: svg.node() };
  }

  window.OutbreakViz = { prepare, extent, timeline, tree, fitDelay, FAMILIES, EVENT_STYLE, DELAYS, PAIRS, DISTS, COL };
})();
