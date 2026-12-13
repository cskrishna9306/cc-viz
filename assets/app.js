"use strict";

const CHARGE_TYPES = new Set(["purchase", "fee", "interest", "cash_advance"]);
const ONLINE = "Online / unknown";
const SVG_NS = "http://www.w3.org/2000/svg";
// The categorical palette validates in this order; colors follow the entity, never its rank.
const SERIES_SLOTS = 8;
const TIER_COLORS = {
  "100_500": "var(--tier-1)",
  "500_1000": "var(--tier-2)",
  over_1000: "var(--tier-3)",
};
const THRESHOLDS = [
  ["100_500", 100],
  ["500_1000", 500],
  ["over_1000", 1000],
];
const WEEK_MODES = {
  period: "7-day blocks from the statement start",
  mon: "calendar weeks (Mon–Sun)",
  sun: "calendar weeks (Sun–Sat)",
};

const series = (index) => `var(--series-${(index % SERIES_SLOTS) + 1})`;
const isCharge = (row) => CHARGE_TYPES.has(row.type);
// Charts count a charge at its net amount (after matched refunds); fully refunded ones drop out.
const counts = (row) => isCharge(row) && row.net > 0;
const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** Escape text for innerHTML. */
function esc(value) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
}

/** Create an SVG element with attributes, optionally appending it. */
function svg(tag, attrs = {}, parent = null) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs))
    node.setAttribute(key, value);
  if (parent) parent.append(node);
  return node;
}

/** Create an HTML element with attributes and inner HTML. */
function el(tag, attrs = {}, html = null) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs))
    node.setAttribute(key, value);
  if (html != null) node.innerHTML = html;
  return node;
}

/** Make a node act as a button for mouse and keyboard. */
function clickable(node, handler) {
  node.addEventListener("click", handler);
  node.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      handler();
    }
  });
  if (!node.hasAttribute("tabindex")) node.setAttribute("tabindex", "0");
}

/** Round-number axis ticks from 0 to at least max. */
function niceTicks(max, count = 4) {
  if (max <= 0) return [0, 1];
  const raw = max / count;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const n = raw / magnitude;
  const step =
    (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * magnitude;
  const ticks = [];
  for (let v = 0; v <= max + step * 0.999; v += step) {
    ticks.push(Math.round(v * 100) / 100);
  }
  return ticks;
}

/** A column path with rounded top corners and a square baseline. */
function columnPath(x, y, width, height, radius) {
  const r = Math.max(0, Math.min(radius, width / 2, height));
  return (
    `M${x},${y + height}V${y + r}A${r},${r} 0 0 1 ${x + r},${y}` +
    `H${x + width - r}A${r},${r} 0 0 1 ${x + width},${y + r}V${y + height}Z`
  );
}

/** Money, percentage and date formatting in the statement's currency. */
class Format {
  constructor(currency) {
    const base = { style: "currency", currency };
    this.full = new Intl.NumberFormat(undefined, base);
    this.whole = new Intl.NumberFormat(undefined, {
      ...base,
      maximumFractionDigits: 0,
    });
    this.compact = new Intl.NumberFormat(undefined, {
      ...base,
      notation: "compact",
      maximumFractionDigits: 1,
    });
  }

  /** "$1,234.56" */
  money(value) {
    return this.full.format(value);
  }

  /** "$1,235" below ten thousand, "$12.3K" above. */
  short(value) {
    return Math.abs(value) >= 10000
      ? this.compact.format(value)
      : this.whole.format(value);
  }

  /** "44%", or "1.9%" under ten percent. */
  pct(value) {
    return (value * 100).toFixed(value > 0 && value < 0.1 ? 1 : 0) + "%";
  }

  /** "Nov 3" from an ISO date. */
  date(iso) {
    return new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
    });
  }
}

/** A single floating tooltip shared by every chart. */
class Tooltip {
  constructor() {
    this.node = el("div", { class: "tip", role: "status" });
    document.body.append(this.node);
  }

  /** Show content(), positioned beside the pointer and kept on screen. */
  show(html, x, y) {
    this.node.innerHTML = html;
    this.node.style.opacity = 1;
    this.move(x, y);
  }

  /** Follow the pointer, flipping to the other side near the viewport edge. */
  move(x, y) {
    const box = this.node.getBoundingClientRect();
    const pad = 14;
    let left = x + pad;
    let top = y + pad;
    if (left + box.width > innerWidth - 8) left = x - box.width - pad;
    if (top + box.height > innerHeight - 8) top = y - box.height - pad;
    this.node.style.transform = `translate(${Math.max(4, left)}px, ${Math.max(4, top)}px)`;
  }

  hide() {
    this.node.style.opacity = 0;
  }

  /** Attach hover and keyboard-focus tooltips to a node. */
  bind(node, content, onHot = null) {
    node.addEventListener("pointerenter", (event) => {
      this.show(content(), event.clientX, event.clientY);
      onHot?.(true);
    });
    node.addEventListener("pointermove", (event) =>
      this.move(event.clientX, event.clientY),
    );
    node.addEventListener("pointerleave", () => {
      this.hide();
      onHot?.(false);
    });
    node.addEventListener("focus", () => {
      const box = node.getBoundingClientRect();
      this.show(content(), box.right, box.top);
      onHot?.(true);
    });
    node.addEventListener("blur", () => {
      this.hide();
      onHot?.(false);
    });
  }
}

/** Shared chart pieces: horizontal bars, stacked bars and table views. */
class Charts {
  constructor(format, tooltip) {
    this.fmt = format;
    this.tip = tooltip;
  }

  /** Horizontal bars, one per row, with value and share at the tip. */
  bars(box, rows, { color, tip, onClick }) {
    box.innerHTML = "";
    const list = el("div", { class: "hbars" });
    box.append(list);
    const max = Math.max(...rows.map((row) => row.total));
    for (const row of rows) {
      const fill = color?.(row);
      const node = el(
        "div",
        {
          class: "hrow clickable",
          role: "button",
          "aria-label": `${row.name}: ${this.fmt.money(row.total)}, ${this.fmt.pct(row.share)}`,
        },
        `<div class="hlabel" title="${esc(row.name)}">${esc(row.name)}<small>${row.count}</small></div>
         <div class="htrack">
           <div class="hbar ${row.name === ONLINE ? "muted" : ""}"
                style="width: calc((100% - 120px) * ${max ? row.total / max : 0});${fill ? `background:${fill}` : ""}"></div>
           <span class="hval">${this.fmt.money(row.total)}<small>${this.fmt.pct(row.share)}</small></span>
         </div>`,
      );
      list.append(node);
      this.tip.bind(node, () => tip(row));
      clickable(node, () => onClick(row));
    }
  }

  /** Horizontal stacked bars: each row splits into colored segments. */
  stackedBars(box, rows, { segments, onClick }) {
    box.innerHTML = "";
    const list = el("div", { class: "hbars" });
    box.append(list);
    const max = Math.max(...rows.map((row) => row.total));
    for (const row of rows) {
      const node = el(
        "div",
        { class: "hrow" },
        `<div class="hlabel" title="${esc(row.name)}">${esc(row.name)}<small>${row.count}</small></div>
         <div class="htrack">
           <div class="hstack" style="width: calc((100% - 120px) * ${max ? row.total / max : 0})"></div>
           <span class="hval">${this.fmt.money(row.total)}</span>
         </div>`,
      );
      const stack = node.querySelector(".hstack");
      for (const seg of segments(row)) {
        if (!seg.total) continue;
        const part = el("div", {
          class: "seg",
          role: "button",
          style: `flex: ${seg.total} 1 0; background: ${seg.color}`,
          "aria-label": `${row.name}, ${seg.name}: ${this.fmt.money(seg.total)}`,
        });
        stack.append(part);
        this.tip.bind(
          part,
          () =>
            `<b>${esc(row.name)}</b> <span class="muted">· ${esc(seg.name)}</span><br>` +
            `${this.fmt.money(seg.total)} · ${this.fmt.pct(seg.total / row.total)} of ${esc(row.name)}`,
        );
        clickable(part, () => onClick(row, seg));
      }
      list.append(node);
    }
  }

  /** Give a card a Table/Chart toggle backed by an accessible data table. */
  tableToggle(card, headers, rows) {
    const button = card.querySelector(".table-toggle");
    if (!button) return;
    card.querySelector(".data-table")?.remove();
    const table = el(
      "table",
      { class: "data-table" },
      `<thead><tr>${headers.map((h, i) => `<th class="${i ? "num" : ""}">${esc(h)}</th>`).join("")}</tr></thead>` +
        `<tbody>${rows
          .map(
            (row) =>
              `<tr>${row.map((cell, i) => `<td class="${i ? "num" : ""}">${esc(cell)}</td>`).join("")}</tr>`,
          )
          .join("")}</tbody>`,
    );
    card.append(table);
    button.onclick = () => {
      const on = card.classList.toggle("show-table");
      button.setAttribute("aria-pressed", on);
      button.textContent = on ? "Chart" : "Table";
    };
  }

  /** Rows for a name / amount / count / share table view. */
  shareRows(rows) {
    return rows.map((row) => [
      row.name,
      this.fmt.money(row.total),
      row.count,
      this.fmt.pct(row.share),
    ]);
  }
}

/** Sortable, searchable transactions table that chart clicks filter. */
class TransactionsTable {
  constructor(data, format, cards) {
    this.rows = data.transactions;
    this.byId = new Map(this.rows.map((t) => [t.id, t]));
    this.fmt = format;
    this.cards = cards;
    this.multiCard = cards.size > 1;
    this.scope = null;
    this.filter = null;
    this.sort = { key: "date", dir: 1 };
    this.card = document.querySelector("#card-txns");
    this.search = document.querySelector("#search");
    this.chip = document.querySelector("#filter-chip");
    this.columns = [
      { key: "date", label: "Date", get: (t) => t.date },
      ...(this.multiCard
        ? [
            {
              key: "card",
              label: "Card",
              get: (t) => this.cards.get(t.card).index,
            },
          ]
        : []),
      {
        key: "merchant",
        label: "Merchant",
        get: (t) => t.merchant.toLowerCase(),
      },
      { key: "category", label: "Category", get: (t) => t.category },
      { key: "location", label: "Location", get: (t) => this.location(t) },
      {
        key: "amount",
        label: "Amount",
        num: true,
        get: (t) => (isCharge(t) ? t.net : -t.amount),
      },
    ];
    this.search.addEventListener("input", () => this.render());
    this.chip
      .querySelector("button")
      .addEventListener("click", () => this.setFilter(null));
    document.querySelectorAll("#txn-sort button").forEach((button) => {
      button.addEventListener("click", () => this.sortBy(button.dataset.sort));
    });
  }

  /** Sort by a column; choosing the current column again flips its direction. */
  sortBy(key) {
    if (this.sort.key === key) {
      this.sort.dir = -this.sort.dir;
    } else {
      // Amounts read best largest first; everything else oldest or A first.
      this.sort = { key, dir: key === "amount" ? -1 : 1 };
    }
    this.render();
  }

  /** Mark the active Date/Amount toggle and spell out its direction. */
  renderSortToggle() {
    const words = {
      date: ["oldest first", "newest first"],
      amount: ["smallest first", "largest first"],
    };
    document.querySelectorAll("#txn-sort button").forEach((button) => {
      const key = button.dataset.sort;
      const active = this.sort.key === key;
      const [up, down] = words[key];
      button.setAttribute("aria-pressed", active);
      button.querySelector(".dir").textContent = active
        ? this.sort.dir > 0
          ? " ↑"
          : " ↓"
        : "";
      button.title = active
        ? `Sorted ${this.sort.dir > 0 ? up : down}; click to flip`
        : `Sort by ${key}`;
    });
  }

  /** Limit the table to one card (or null for every card). */
  setScope(cardId) {
    this.scope = cardId;
    this.filter = null;
    if (!this.showCard && this.sort.key === "card")
      this.sort = { key: "date", dir: 1 };
    this.render();
  }

  /** The Card column only helps when several cards are listed together. */
  get showCard() {
    return this.multiCard && !this.scope;
  }

  visibleColumns() {
    return this.columns.filter((c) => c.key !== "card" || this.showCard);
  }

  /** Filter by a chart selection, scrolling the table into view if it's offscreen. */
  setFilter(label, test = null) {
    this.filter = label ? { label, test } : null;
    this.render();
    if (label && this.card.getBoundingClientRect().top > innerHeight) {
      this.card.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  location(row) {
    if (row.online) return "Online";
    return [row.city, row.region || row.country].filter(Boolean).join(", ");
  }

  render() {
    const query = this.search.value.trim().toLowerCase();
    const column = this.columns.find((c) => c.key === this.sort.key);
    const rows = this.rows
      .filter(
        (t) =>
          (!this.scope || t.card === this.scope) &&
          (!this.filter || this.filter.test(t)) &&
          (!query ||
            `${t.merchant} ${t.description} ${t.category}`
              .toLowerCase()
              .includes(query)),
      )
      .sort((a, b) => {
        const x = column.get(a);
        const y = column.get(b);
        return (x < y ? -1 : x > y ? 1 : a.id - b.id) * this.sort.dir;
      });

    this.chip.hidden = !this.filter;
    if (this.filter)
      this.chip.querySelector("span").textContent = this.filter.label;
    const spent = rows.filter(counts).reduce((sum, t) => sum + t.net, 0);
    document.querySelector("#txn-sub").textContent =
      `${rows.length} shown · ${this.fmt.money(spent)} in spending`;

    const arrow = (key) =>
      this.sort.key === key ? (this.sort.dir > 0 ? " ↑" : " ↓") : "";
    const ariaSort = (key) =>
      this.sort.key !== key
        ? "none"
        : this.sort.dir > 0
          ? "ascending"
          : "descending";
    const table = document.querySelector("#txns");
    table.innerHTML =
      `<thead><tr>${this.visibleColumns()
        .map(
          (c) =>
            `<th class="sortable ${c.num ? "num" : ""}" data-key="${c.key}" aria-sort="${ariaSort(c.key)}">${c.label}${arrow(c.key)}</th>`,
        )
        .join("")}</tr></thead>` +
      `<tbody>${rows.map((t) => this.row(t)).join("")}</tbody>`;
    table.querySelectorAll("th.sortable").forEach((th) => {
      clickable(th, () => this.sortBy(th.dataset.key));
    });
    this.renderSortToggle();
  }

  /** A short tag after the merchant: the row's type, or how a refund was applied. */
  badge(t) {
    let text = t.type === "purchase" ? null : t.type.replace("_", " ");
    if (t.type === "refund") text = t.refund_of == null ? "credit" : "refund";
    if (isCharge(t) && t.refunded > 0) {
      text = t.net > 0 ? "partly refunded" : "refunded";
    }
    return text ? `<span class="badge">${esc(text)}</span>` : "";
  }

  /** The amount cell: net for charges (original struck through), negative for credits. */
  amount(t) {
    if (!isCharge(t)) {
      return `<td class="num credit">−${this.fmt.money(t.amount)}</td>`;
    }
    const struck =
      t.refunded > 0 ? `<s class="was">${this.fmt.money(t.amount)}</s> ` : "";
    return `<td class="num">${struck}${this.fmt.money(t.net)}</td>`;
  }

  row(t) {
    const original = t.refund_of != null ? this.byId.get(t.refund_of) : null;
    const detail = original
      ? `Refund of the ${this.fmt.date(original.date)} purchase · ${t.description}`
      : t.description;
    const sub = t.subcategory
      ? `<span class="desc">${esc(t.subcategory)}</span>`
      : "";
    const card = this.cards.get(t.card);
    const cardCell = this.showCard
      ? `<td><span class="card-cell"><i class="sw" style="background:${series(card.index)}"></i>${esc(card.label)}</span></td>`
      : "";
    return (
      `<tr><td>${this.fmt.date(t.date)}</td>${cardCell}` +
      `<td>${esc(t.merchant)}${this.badge(t)}<span class="desc">${esc(detail)}</span></td>` +
      `<td>${esc(t.category)}${sub}</td><td>${esc(this.location(t))}</td>` +
      `${this.amount(t)}</tr>`
    );
  }
}

/** The five-chart dashboard for one scope: every card combined, or one card. */
class Dashboard {
  constructor(data, charts, table) {
    this.data = data;
    this.charts = charts;
    this.fmt = charts.fmt;
    this.tip = charts.tip;
    this.table = table;
    this.view = null;
    this.columns = [];
    document
      .querySelector("#sort-weeks")
      .addEventListener("change", () => this.layoutWeeks(true));
  }

  /** Render a view from the payload's views map. */
  show(view) {
    this.view = view;
    this.renderTiles();
    // The donut goes first: the weekly columns grow to match its card's height.
    this.renderDonut();
    this.renderWeeks();
    this.renderLocations();
    this.renderCategories();
    this.renderTiers();
  }

  /** Re-render the charts whose geometry depends on the container width. */
  resize() {
    if (!this.view) return;
    this.renderWeeks();
    this.renderTiers();
  }

  renderTiles() {
    const s = this.view.summary;
    const top = s.top_category;
    const tiles = [
      {
        hero: true,
        label: "Total spending",
        value: this.fmt.money(s.total),
        note:
          s.refunded || s.credits
            ? [
                s.refunded && `after ${this.fmt.money(s.refunded)} in refunds`,
                s.credits && `${this.fmt.money(s.credits)} other credits`,
              ]
                .filter(Boolean)
                .join(" · ")
            : plural(s.count, "transaction"),
      },
      {
        label: "Transactions",
        value: s.count.toLocaleString(),
        note: `over ${s.days} days`,
      },
      { label: "Average per day", value: this.fmt.money(s.per_day) },
      s.largest && {
        label: "Largest charge",
        value: this.fmt.money(s.largest.amount),
        note: `${s.largest.merchant} · ${this.fmt.date(s.largest.date)}`,
      },
      top && {
        label: "Top category",
        value: top.name,
        note: `${this.fmt.money(top.total)} · ${this.fmt.pct(top.share)}`,
      },
    ].filter(Boolean);
    document.querySelector("#tiles").innerHTML = tiles
      .map(
        (t) =>
          `<div class="tile ${t.hero ? "hero" : ""}"><div class="label">${esc(t.label)}</div>` +
          `<div class="value" title="${esc(t.value)}">${esc(t.value)}</div>` +
          (t.note ? `<div class="note">${esc(t.note)}</div>` : "") +
          `</div>`,
      )
      .join("");

    this.renderSummary();
    document.querySelector("#weeks-sub").textContent =
      `Weeks are ${WEEK_MODES[this.data.period.week_mode]}`;
  }

  /** The Summary card: highlights beside ideas to spend less; hidden when both are empty. */
  renderSummary() {
    const { insights, recommendations } = this.view.notes;
    const lists = [
      ["#summary-insights", insights],
      ["#summary-advice", recommendations],
    ];
    for (const [selector, items] of lists) {
      const column = document.querySelector(selector);
      column.hidden = !items.length;
      column.querySelector("ul").innerHTML = items
        .map((item) => `<li>${esc(item)}</li>`)
        .join("");
    }
    document.querySelector("#card-summary").hidden =
      !insights.length && !recommendations.length;
  }

  /** Each week keeps one categorical slot; past eight weeks, one hue for all. */
  weekColor(week) {
    return this.view.weeks.length <= SERIES_SLOTS
      ? series(week.index)
      : series(0);
  }

  weekTip(week) {
    return (
      `<b>${esc(week.label)}</b> <span class="muted">${esc(week.range)}</span><br>` +
      `${this.fmt.money(week.total)} · ${this.fmt.pct(week.share)} of spending<br>` +
      `<span class="muted">${plural(week.count, "transaction")} · ${plural(week.days, "day")} · ` +
      `${this.fmt.money(week.total / week.days)}/day</span>`
    );
  }

  filterWeek(week) {
    this.table.setFilter(
      `${week.label} (${week.range})`,
      (t) => t.week === week.id && counts(t),
    );
  }

  /** 1. Weekly columns; the sort toggle slides them without repainting. */
  renderWeeks() {
    const box = document.querySelector("#weeks-chart");
    box.innerHTML = "";
    const weeks = this.view.weeks;
    const width = Math.max(280, box.clientWidth);
    const height = this.weeksHeight(box);
    const m = { top: 24, right: 4, bottom: 46, left: 52 };
    const plotH = height - m.top - m.bottom;
    const ticks = niceTicks(Math.max(...weeks.map((w) => w.total)));
    const yMax = ticks[ticks.length - 1];
    const y = (v) => m.top + plotH - (v / yMax) * plotH;
    const root = svg(
      "svg",
      {
        width,
        height,
        role: "img",
        "aria-label": "Column chart of spending per week",
      },
      box,
    );
    for (const tick of ticks) {
      svg(
        "line",
        {
          class: tick ? "gridline" : "baseline",
          x1: m.left,
          x2: width - m.right,
          y1: y(tick) + 0.5,
          y2: y(tick) + 0.5,
        },
        root,
      );
      svg(
        "text",
        {
          class: "tick-label",
          x: m.left - 8,
          y: y(tick) + 4,
          "text-anchor": "end",
        },
        root,
      ).textContent = this.fmt.short(tick);
    }

    this.band = (width - m.left - m.right) / weeks.length;
    this.left = m.left;
    const barW = Math.min(24, this.band * 0.6);
    const dense = weeks.length > 8;
    this.columns = weeks.map((week) => {
      const g = svg("g", { class: "week-col" }, root);
      const h = Math.max(week.total > 0 ? 1 : 0, (week.total / yMax) * plotH);
      // The hit target is the whole band, bigger than the mark.
      const hit = svg(
        "rect",
        {
          x: -this.band / 2,
          y: m.top,
          width: this.band,
          height: plotH,
          fill: "transparent",
          class: "mark",
          role: "button",
          "aria-label": `${week.label}, ${week.range}: ${this.fmt.money(week.total)}`,
        },
        g,
      );
      svg(
        "path",
        {
          d: columnPath(-barW / 2, y(0) - h, barW, h, 4),
          fill: this.weekColor(week),
          "pointer-events": "none",
        },
        g,
      );
      if (!dense) {
        svg(
          "text",
          {
            class: "value-label",
            x: 0,
            y: y(0) - h - 6,
            "text-anchor": "middle",
          },
          g,
        ).textContent = this.fmt.short(week.total);
      }
      svg(
        "text",
        {
          class: "axis-name",
          x: 0,
          y: height - m.bottom + 18,
          "text-anchor": "middle",
        },
        g,
      ).textContent = dense ? `W${week.index + 1}` : week.label;
      if (!dense) {
        svg(
          "text",
          { x: 0, y: height - m.bottom + 34, "text-anchor": "middle" },
          g,
        ).textContent =
          week.days < 7 ? `${week.range} (${week.days}d)` : week.range;
      }
      this.tip.bind(hit, () => this.weekTip(week));
      clickable(hit, () => this.filterWeek(week));
      return { week, g };
    });
    this.layoutWeeks(false);
    this.charts.tableToggle(
      document.querySelector("#card-weeks"),
      ["Week", "Amount", "Txns", "Share"],
      this.weekRows(),
    );
  }

  /** 280px, or the donut chart's height when the two cards sit side by side. */
  weeksHeight(box) {
    const pie = document.querySelector("#pie-chart");
    const sideBySide =
      Math.abs(
        pie.getBoundingClientRect().top - box.getBoundingClientRect().top,
      ) < 4;
    return sideBySide ? Math.max(280, pie.clientHeight) : 280;
  }

  /** Place columns in calendar or descending order. */
  layoutWeeks(animate) {
    const sorted = document.querySelector("#sort-weeks").checked;
    const order = [...this.columns].sort((a, b) =>
      sorted
        ? b.week.total - a.week.total || a.week.index - b.week.index
        : a.week.index - b.week.index,
    );
    order.forEach(({ g }, i) => {
      if (!animate) g.style.transition = "none";
      g.style.transform = `translate(${this.left + this.band * (i + 0.5)}px, 0)`;
      if (!animate) {
        g.getBoundingClientRect();
        g.style.transition = "";
      }
    });
  }

  weekRows() {
    return this.view.weeks.map((w) => [
      `${w.label} (${w.range})`,
      this.fmt.money(w.total),
      w.count,
      this.fmt.pct(w.share),
    ]);
  }

  /** Donut slices; past eight weeks the smallest fold into "Other weeks". */
  donutSlices() {
    const weeks = this.view.weeks;
    if (weeks.length <= SERIES_SLOTS) {
      return weeks.map((w) => ({ ...w, color: series(w.index) }));
    }
    const keep = new Set(
      [...weeks]
        .sort((a, b) => b.total - a.total)
        .slice(0, SERIES_SLOTS - 1)
        .map((w) => w.id),
    );
    const kept = weeks
      .filter((w) => keep.has(w.id))
      .map((w, i) => ({ ...w, color: series(i) }));
    const rest = weeks.filter((w) => !keep.has(w.id));
    const total = rest.reduce((sum, w) => sum + w.total, 0);
    return [
      ...kept,
      {
        id: null,
        label: "Other weeks",
        range: `${rest.length} weeks`,
        total,
        share: rest.reduce((sum, w) => sum + w.share, 0),
        count: rest.reduce((sum, w) => sum + w.count, 0),
        days: rest.reduce((sum, w) => sum + w.days, 0),
        color: "var(--neutral-mark)",
        members: new Set(rest.map((w) => w.id)),
      },
    ];
  }

  /** 2. Each week's share of the month as a donut with a legend. */
  renderDonut() {
    const box = document.querySelector("#pie-chart");
    box.innerHTML = "";
    const wrap = el("div", { class: "donut-wrap" });
    box.append(wrap);
    const size = 200;
    const outer = size / 2;
    const inner = outer * 0.62;
    const root = svg(
      "svg",
      {
        width: size,
        height: size,
        viewBox: `0 0 ${size} ${size}`,
        role: "img",
        "aria-label": "Donut chart of each week's share of spending",
      },
      wrap,
    );
    const legend = el("ul", { class: "legend" });
    wrap.append(legend);
    // Fill the two legend columns top to bottom, so weeks read in order.
    const slices = this.donutSlices();
    legend.style.gridTemplateRows = `repeat(${Math.ceil(slices.length / 2)}, auto)`;
    const total = this.view.summary.total;
    const point = (angle, radius) => [
      outer + radius * Math.cos(angle),
      outer + radius * Math.sin(angle),
    ];

    let angle = -Math.PI / 2;
    for (const slice of slices) {
      const sweep = total ? (slice.total / total) * Math.PI * 2 : 0;
      let path = null;
      if (sweep > 0) {
        const end = angle + Math.min(sweep, Math.PI * 2 - 1e-4);
        const large = sweep > Math.PI ? 1 : 0;
        const [x0, y0] = point(angle, outer);
        const [x1, y1] = point(end, outer);
        const [x2, y2] = point(end, inner);
        const [x3, y3] = point(angle, inner);
        path = svg(
          "path",
          {
            d:
              `M${x0},${y0}A${outer},${outer} 0 ${large} 1 ${x1},${y1}` +
              `L${x2},${y2}A${inner},${inner} 0 ${large} 0 ${x3},${y3}Z`,
            fill: slice.color,
            stroke: "var(--surface-1)",
            "stroke-width": 2,
            "stroke-linejoin": "round",
            class: "mark",
            role: "button",
            "aria-label": `${slice.label}: ${this.fmt.pct(slice.share)}`,
          },
          root,
        );
      }
      angle += sweep;

      const item = el(
        "li",
        { tabindex: "0" },
        `<span class="sw" style="background:${slice.color}"></span>` +
          `<span class="nm">${esc(slice.label)}<small>${esc(slice.range)}</small></span>` +
          `<span class="amt">${this.fmt.money(slice.total)}</span>` +
          `<span class="pct">${this.fmt.pct(slice.share)}</span>`,
      );
      legend.append(item);
      const hot = (on) => {
        root.classList.toggle("dim", on);
        path?.classList.toggle("hot", on);
        item.classList.toggle("hot", on);
      };
      const select = slice.members
        ? () =>
            this.table.setFilter(
              "Other weeks",
              (t) => slice.members.has(t.week) && counts(t),
            )
        : () => this.filterWeek(slice);
      for (const node of [path, item].filter(Boolean)) {
        this.tip.bind(node, () => this.weekTip(slice), hot);
        clickable(node, select);
      }
    }

    const center = svg(
      "g",
      { class: "donut-center", "pointer-events": "none" },
      root,
    );
    svg(
      "text",
      { x: outer, y: outer - 2, "text-anchor": "middle", class: "big" },
      center,
    ).textContent = this.fmt.short(total);
    svg(
      "text",
      { x: outer, y: outer + 18, "text-anchor": "middle" },
      center,
    ).textContent = plural(this.view.weeks.length, "week");
    this.charts.tableToggle(
      document.querySelector("#card-pie"),
      ["Week", "Amount", "Txns", "Share"],
      this.weekRows(),
    );
  }

  /** The top merchants within a subset of this view's charges. */
  topMerchants(test, limit = 3) {
    const totals = {};
    for (const t of this.data.transactions) {
      if (!counts(t) || !test(t) || !this.inView(t)) continue;
      totals[t.merchant] = (totals[t.merchant] || 0) + t.net;
    }
    return Object.entries(totals)
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([merchant]) => merchant);
  }

  inView(t) {
    return !this.table.scope || t.card === this.table.scope;
  }

  breakdownTip(row, field) {
    const top = this.topMerchants((t) => t[field] === row.name).join(", ");
    return (
      `<b>${esc(row.name)}</b><br>${this.fmt.money(row.total)} · ${this.fmt.pct(row.share)} of spending<br>` +
      `<span class="muted">${plural(row.count, "transaction")}<br>Top: ${esc(top)}</span>`
    );
  }

  /** 3. Country and city breakdowns, each only when it has 2+ places, stacked beside the categories. */
  renderLocations() {
    const grid = document.querySelector("#location-stack");
    grid.innerHTML = "";
    const blocks = [
      this.view.countries && {
        rows: this.view.countries,
        title: "Which countries did you spend in?",
        noun: "Country",
        by: "By country",
        field: "country_key",
      },
      this.view.cities && {
        rows: this.view.cities,
        title: "Where did you spend?",
        noun: "City",
        by: "By city",
        field: "city_key",
      },
    ].filter(Boolean);
    // With no location breakdown, the category card takes the full width.
    grid.hidden = !blocks.length;
    document
      .querySelector("#breakdown-grid")
      .classList.toggle("two", blocks.length > 0);

    for (const block of blocks) {
      const card = el(
        "article",
        { class: "card" },
        `<header class="card-h"><div><h2>${block.title}</h2>` +
          `<p class="sub">${block.by} · online charges are grouped as “${ONLINE}”</p></div>` +
          `<div class="controls"><button class="ghost table-toggle" type="button">Table</button></div>` +
          `</header><div class="chart"></div>`,
      );
      grid.append(card);
      this.charts.bars(card.querySelector(".chart"), block.rows, {
        tip: (row) => this.breakdownTip(row, block.field),
        onClick: (row) =>
          this.table.setFilter(
            `${block.noun}: ${row.name}`,
            (t) => counts(t) && t[block.field] === row.name,
          ),
      });
      this.charts.tableToggle(
        card,
        [block.noun, "Amount", "Txns", "Share"],
        this.charts.shareRows(block.rows),
      );
    }
  }

  /** 4. Category bars, largest first. */
  renderCategories() {
    const rows = this.view.categories;
    this.charts.bars(document.querySelector("#cats-chart"), rows, {
      tip: (row) => this.breakdownTip(row, "category"),
      onClick: (row) =>
        this.table.setFilter(
          `Category: ${row.name}`,
          (t) => counts(t) && t.category === row.name,
        ),
    });
    this.charts.tableToggle(
      document.querySelector("#card-cats"),
      ["Category", "Amount", "Txns", "Share"],
      this.charts.shareRows(rows),
    );
  }

  /** 5. Every charge on a log-scale strip, plus a list per non-empty band. */
  renderTiers() {
    const charges = this.data.transactions.filter(
      (t) => counts(t) && this.inView(t),
    );
    const { summary, tiers } = this.view;
    document.querySelector("#tiers-sub").textContent = summary.over_100
      ? `${plural(summary.over_100, "charge")} over $100 · every charge plotted on a log scale; ` +
        "only thresholds with at least one charge are shown"
      : "No charge exceeded $100 this period";

    const box = document.querySelector("#strip-chart");
    box.innerHTML = "";
    const present = new Set(tiers.map((t) => t.id));
    const legend = el("div", { class: "tier-legend" });
    legend.innerHTML = [
      `<span><i class="dot-key" style="background:var(--neutral-mark)"></i>Under $100</span>`,
      ...[...tiers]
        .reverse()
        .map(
          (t) =>
            `<span><i class="dot-key" style="background:${TIER_COLORS[t.id]}"></i>${esc(t.label)}</span>`,
        ),
    ].join("");
    box.append(legend);
    this.renderStrip(box, charges, present);
    this.renderTierCards(charges, tiers);
  }

  renderStrip(box, charges, present) {
    const width = Math.max(280, box.clientWidth);
    const m = { left: 8, right: 16 };
    const r = 5;
    const amounts = charges.map((t) => t.net).filter((v) => v > 0);
    if (!amounts.length) return;
    const lo = 10 ** Math.floor(Math.log10(Math.min(...amounts)));
    const hi = Math.max(...amounts) * 1.15;
    const span = Math.log10(hi) - Math.log10(lo);
    const x = (v) =>
      m.left +
      ((Math.log10(Math.max(v, lo)) - Math.log10(lo)) / span) *
        (width - m.left - m.right);

    // Greedy beeswarm: each dot takes the smallest vertical offset that doesn't collide.
    const placed = [];
    const dots = [...charges]
      .sort((a, b) => b.net - a.net)
      .map((t) => {
        const cx = x(t.net);
        let offset = 0;
        for (let k = 0; k < 400; k++) {
          offset = k === 0 ? 0 : (k % 2 ? 1 : -1) * Math.ceil(k / 2) * r * 0.9;
          const hit = placed.some(
            (p) =>
              Math.abs(p.cx - cx) < 2 * r + 1 &&
              Math.abs(p.offset - offset) < 2 * r + 1,
          );
          if (!hit) break;
        }
        placed.push({ cx, offset });
        return { t, cx, offset };
      });
    const spread =
      Math.max(r * 2, ...dots.map((d) => Math.abs(d.offset))) + r + 2;
    const top = 22;
    const height = top + spread * 2 + 28;
    const middle = top + spread;
    const root = svg(
      "svg",
      {
        width,
        height,
        role: "img",
        "aria-label": "Every charge plotted by amount on a logarithmic axis",
      },
      box,
    );

    // Under two decades of range, 2x and 5x ticks keep the axis readable.
    const steps = span < 2 ? [1, 2, 5] : [1];
    for (let power = lo; power <= hi; power *= 10) {
      for (const step of steps) {
        const v = power * step;
        if (v > hi) continue;
        svg(
          "line",
          { class: "gridline", x1: x(v), x2: x(v), y1: top, y2: height - 22 },
          root,
        );
        svg(
          "text",
          { x: x(v), y: height - 6, "text-anchor": "middle" },
          root,
        ).textContent = this.fmt.short(v);
      }
    }
    for (const [id, v] of THRESHOLDS) {
      if (!present.has(id) || v < lo || v > hi) continue;
      svg(
        "line",
        {
          class: "threshold",
          x1: x(v),
          x2: x(v),
          y1: top - 6,
          y2: height - 22,
        },
        root,
      );
      svg(
        "text",
        { class: "threshold-label", x: x(v) + 4, y: top - 8 },
        root,
      ).textContent = `> ${this.fmt.short(v)}`;
    }
    for (const d of dots) {
      const dot = svg(
        "circle",
        {
          class: "dot mark",
          cx: d.cx,
          cy: middle + d.offset,
          r,
          fill: d.t.tier ? TIER_COLORS[d.t.tier] : "var(--neutral-mark)",
          role: "button",
          "aria-label": `${d.t.merchant} ${this.fmt.money(d.t.net)}`,
        },
        root,
      );
      this.tip.bind(
        dot,
        () =>
          `<b>${esc(d.t.merchant)}</b><br>${this.fmt.money(d.t.net)}<br>` +
          `<span class="muted">${this.fmt.date(d.t.date)} · ${esc(d.t.category)}</span>`,
      );
      clickable(dot, () => this.filterOne(d.t));
    }
  }

  renderTierCards(charges, tiers) {
    const cards = document.querySelector("#tier-cards");
    cards.innerHTML = "";
    if (!tiers.length) {
      cards.innerHTML = `<p class="empty-note">Nothing over $100, so there are no large-transaction bands to show.</p>`;
      return;
    }
    for (const tier of tiers) {
      const members = charges
        .filter((t) => t.tier === tier.id)
        .sort((a, b) => b.net - a.net);
      const card = el(
        "div",
        { class: "tier-card" },
        `<h3><i class="dot-key" style="background:${TIER_COLORS[tier.id]}"></i>${esc(tier.label)}</h3>` +
          `<p class="meta">${plural(tier.count, "charge")} · ${this.fmt.money(tier.total)} · ` +
          `${this.fmt.pct(tier.share)} of spending</p><ol></ol>`,
      );
      const list = card.querySelector("ol");
      for (const t of members) {
        const item = el(
          "li",
          {},
          `<span class="d">${this.fmt.date(t.date)}</span><span>${esc(t.merchant)}</span>` +
            `<span class="a">${this.fmt.money(t.net)}</span>`,
        );
        clickable(item, () => this.filterOne(t));
        list.append(item);
      }
      cards.append(card);
    }
  }

  filterOne(row) {
    this.table.setFilter(
      `${row.merchant} on ${this.fmt.date(row.date)}`,
      (t) => t.id === row.id,
    );
  }
}

/** Compare cards: per-card tiles, totals, weekly stacks and category stacks. */
class CardComparison {
  constructor(data, charts, table) {
    this.data = data;
    this.charts = charts;
    this.fmt = charts.fmt;
    this.tip = charts.tip;
    this.table = table;
    this.cards = data.cards;
  }

  show() {
    this.renderTiles();
    this.renderSplit();
    this.renderWeekly();
    this.renderCategories();
  }

  resize() {
    this.renderWeekly();
  }

  legend(selector) {
    document.querySelector(selector).innerHTML = this.cards
      .map(
        (c) =>
          `<span><i class="sw" style="background:${series(c.index)}"></i>${esc(c.label)}</span>`,
      )
      .join("");
  }

  renderTiles() {
    document.querySelector("#card-tiles").innerHTML = this.cards
      .map((c) => {
        const periods = c.periods.length ? c.periods.join("; ") : "";
        return (
          `<div class="tile"><div class="label"><i class="sw" style="background:${series(c.index)}"></i>` +
          `${esc(c.label)}</div><div class="value">${this.fmt.money(c.total)}</div>` +
          `<div class="note">${this.fmt.pct(c.share)} of all spending${periods ? ` · ${esc(periods)}` : ""}</div>` +
          `<dl><dt>Transactions</dt><dd>${c.count}</dd>` +
          `<dt>Top category</dt><dd>${esc(c.top_category ?? "—")}</dd>` +
          `<dt>Charges over $100</dt><dd>${c.over_100}</dd>` +
          (c.refunded
            ? `<dt>Refunds netted</dt><dd>${this.fmt.money(c.refunded)}</dd>`
            : "") +
          (c.credits
            ? `<dt>Other credits</dt><dd>${this.fmt.money(c.credits)}</dd>`
            : "") +
          `</dl></div>`
        );
      })
      .join("");
  }

  /** Total charged to each card. */
  renderSplit() {
    const rows = this.cards.map((c) => ({
      id: c.id,
      index: c.index,
      name: c.label,
      total: c.total,
      count: c.count,
      share: c.share,
    }));
    this.charts.bars(document.querySelector("#split-chart"), rows, {
      color: (row) => series(row.index),
      tip: (row) =>
        `<b>${esc(row.name)}</b><br>${this.fmt.money(row.total)} · ${this.fmt.pct(row.share)} of all spending<br>` +
        `<span class="muted">${plural(row.count, "transaction")}</span>`,
      onClick: (row) =>
        this.table.setFilter(
          `Card: ${row.name}`,
          (t) => t.card === row.id && counts(t),
        ),
    });
    this.charts.tableToggle(
      document.querySelector("#card-split"),
      ["Card", "Amount", "Txns", "Share"],
      this.charts.shareRows(rows),
    );
  }

  /** Weekly columns stacked by card, first card at the baseline. */
  renderWeekly() {
    this.legend("#weekly-cards-legend");
    const weeks = this.data.views.all.weeks;
    const perCard = this.cards.map((c) => this.data.views[c.id].weeks);
    document.querySelector("#weekly-cards-sub").textContent =
      `Weeks are ${WEEK_MODES[this.data.period.week_mode]}`;

    const box = document.querySelector("#weekly-cards-chart");
    box.innerHTML = "";
    const width = Math.max(280, box.clientWidth);
    const height = 300;
    const m = { top: 24, right: 4, bottom: 46, left: 52 };
    const plotH = height - m.top - m.bottom;
    const ticks = niceTicks(Math.max(...weeks.map((w) => w.total)));
    const yMax = ticks[ticks.length - 1];
    const y = (v) => m.top + plotH - (v / yMax) * plotH;
    const root = svg(
      "svg",
      {
        width,
        height,
        role: "img",
        "aria-label": "Stacked columns of weekly spending by card",
      },
      box,
    );
    for (const tick of ticks) {
      svg(
        "line",
        {
          class: tick ? "gridline" : "baseline",
          x1: m.left,
          x2: width - m.right,
          y1: y(tick) + 0.5,
          y2: y(tick) + 0.5,
        },
        root,
      );
      svg(
        "text",
        {
          class: "tick-label",
          x: m.left - 8,
          y: y(tick) + 4,
          "text-anchor": "end",
        },
        root,
      ).textContent = this.fmt.short(tick);
    }

    const band = (width - m.left - m.right) / weeks.length;
    const barW = Math.min(24, band * 0.6);
    const dense = weeks.length > 8;
    weeks.forEach((week, i) => {
      const cx = m.left + band * (i + 0.5);
      const parts = this.cards
        .map((card, c) => ({ card, total: perCard[c][i].total }))
        .filter((p) => p.total > 0);
      let base = y(0);
      parts.forEach((part, p) => {
        const full = (part.total / yMax) * plotH;
        // A 2px surface gap separates stacked segments; only the top one is rounded.
        const gap = p < parts.length - 1 ? 2 : 0;
        const h = Math.max(1, full - gap);
        const top = base - full;
        const seg = svg(
          "path",
          {
            d:
              p === parts.length - 1
                ? columnPath(cx - barW / 2, top, barW, h, 4)
                : `M${cx - barW / 2},${top + gap}h${barW}v${h}h${-barW}Z`,
            fill: series(part.card.index),
            class: "mark",
            role: "button",
            "aria-label": `${week.label}, ${part.card.label}: ${this.fmt.money(part.total)}`,
          },
          root,
        );
        base = top;
        this.tip.bind(
          seg,
          () =>
            `<b>${esc(part.card.label)}</b> <span class="muted">· ${esc(week.label)}, ${esc(week.range)}</span><br>` +
            `${this.fmt.money(part.total)} · ${this.fmt.pct(week.total ? part.total / week.total : 0)} of the week`,
        );
        clickable(seg, () =>
          this.table.setFilter(
            `${part.card.label} · ${week.label}`,
            (t) => t.card === part.card.id && t.week === week.id && counts(t),
          ),
        );
      });
      if (!dense) {
        svg(
          "text",
          { class: "value-label", x: cx, y: base - 6, "text-anchor": "middle" },
          root,
        ).textContent = this.fmt.short(week.total);
      }
      svg(
        "text",
        {
          class: "axis-name",
          x: cx,
          y: height - m.bottom + 18,
          "text-anchor": "middle",
        },
        root,
      ).textContent = dense ? `W${week.index + 1}` : week.label;
      if (!dense) {
        svg(
          "text",
          { x: cx, y: height - m.bottom + 34, "text-anchor": "middle" },
          root,
        ).textContent = week.range;
      }
    });

    this.charts.tableToggle(
      document.querySelector("#card-weekly-cards"),
      ["Week", ...this.cards.map((c) => c.label), "Total"],
      weeks.map((w, i) => [
        `${w.label} (${w.range})`,
        ...perCard.map((cardWeeks) => this.fmt.money(cardWeeks[i].total)),
        this.fmt.money(w.total),
      ]),
    );
  }

  /** Each category's bar split by the card it was charged to. */
  renderCategories() {
    this.legend("#category-cards-legend");
    const byCard = this.cards.map(
      (c) =>
        new Map(this.data.views[c.id].categories.map((row) => [row.name, row])),
    );
    const rows = this.data.views.all.categories;
    this.charts.stackedBars(
      document.querySelector("#category-cards-chart"),
      rows,
      {
        segments: (row) =>
          this.cards.map((card, c) => ({
            card,
            name: card.label,
            total: byCard[c].get(row.name)?.total ?? 0,
            color: series(card.index),
          })),
        onClick: (row, seg) =>
          this.table.setFilter(
            `${seg.card.label} · ${row.name}`,
            (t) =>
              t.card === seg.card.id && t.category === row.name && counts(t),
          ),
      },
    );
    this.charts.tableToggle(
      document.querySelector("#card-category-cards"),
      ["Category", ...this.cards.map((c) => c.label), "Total"],
      rows.map((row) => [
        row.name,
        ...byCard.map((m) => this.fmt.money(m.get(row.name)?.total ?? 0)),
        this.fmt.money(row.total),
      ]),
    );
  }
}

/** Route between all cards, a single card and the compare view via the URL hash. */
class App {
  constructor(data) {
    this.data = data;
    this.cards = new Map(data.cards.map((c) => [c.id, c]));
    this.multiCard = data.cards.length > 1;
    const charts = new Charts(new Format(data.currency), new Tooltip());
    this.table = new TransactionsTable(data, charts.fmt, this.cards);
    this.dashboard = new Dashboard(data, charts, this.table);
    this.comparison = new CardComparison(data, charts, this.table);
    this.scope = null;

    this.renderHeader();
    this.renderScopes();
    addEventListener("hashchange", () => this.select(this.hashScope()));
    this.select(this.hashScope());
    this.watchResize();
  }

  renderHeader() {
    const cards = this.data.cards;
    const eyebrow = this.multiCard
      ? `${cards.length} cards · ${cards.map((c) => c.label).join(" · ")}`
      : [cards[0].issuer, cards[0].last4 ? `•••• ${cards[0].last4}` : null]
          .filter(Boolean)
          .join(" · ") || cards[0].label;
    document.querySelector("#issuer").textContent = eyebrow;
    document.querySelector("#period").textContent = this.data.period.label;
  }

  /** The switcher: All cards, one tab per card, then Compare cards. */
  renderScopes() {
    const nav = document.querySelector("#scopes");
    nav.hidden = !this.multiCard;
    if (!this.multiCard) return;
    const tabs = [
      { id: "all", html: "All cards" },
      ...this.data.cards.map((c) => ({
        id: c.id,
        html: `<i class="sw" style="background:${series(c.index)}"></i>${esc(c.label)}`,
      })),
    ];
    nav.innerHTML =
      tabs
        .map(
          (t) =>
            `<button type="button" data-scope="${t.id}">${t.html}</button>`,
        )
        .join("") +
      `<span class="sep"></span><button type="button" data-scope="compare">Compare cards</button>`;
    nav.querySelectorAll("button").forEach((button) => {
      button.addEventListener("click", () => {
        // A "/" prefix keeps the hash from matching an element id and scrolling.
        location.hash = `/${button.dataset.scope}`;
      });
    });
  }

  hashScope() {
    return location.hash.replace(/^#\/?/, "");
  }

  /** Show one scope; unknown or single-card hashes fall back to all cards. */
  select(scope) {
    if (!this.multiCard || !(scope === "compare" || this.cards.has(scope)))
      scope = "all";
    if (scope === this.scope) return;
    this.scope = scope;
    document.querySelectorAll("#scopes button").forEach((button) => {
      if (button.dataset.scope === scope)
        button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    });
    const compare = scope === "compare";
    document.querySelector("#dashboard").hidden = compare;
    document.querySelector("#compare").hidden = !compare;
    this.table.setScope(this.cards.has(scope) ? scope : null);
    if (compare) this.comparison.show();
    else this.dashboard.show(this.data.views[scope]);
  }

  /** Re-render width-dependent charts when the viewport width changes. */
  watchResize() {
    let timer = null;
    let lastWidth = innerWidth;
    addEventListener("resize", () => {
      if (innerWidth === lastWidth) return;
      lastWidth = innerWidth;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (this.scope === "compare") this.comparison.resize();
        else this.dashboard.resize();
      }, 120);
    });
  }
}

new App(JSON.parse(document.querySelector("#data").textContent));
