#!/usr/bin/env python3
"""
Validate one or more normalized statement JSONs and build a self-contained static site.

Usage:
    python3 build_site.py card-a.json [card-b.json ...] -o out_dir [--weeks period|mon|sun]
                          [--summary overall-summary.json]

Each input file is one statement (see references/schema.md). Files for the same card
(same issuer and last 4 digits) merge into one card. With 2+ cards the page gets a
card switcher and a "Compare cards" dashboard.

Writes out_dir/index.html (CSS, JS and data inlined; no network requests) and prints
a plain-text summary for the agent to relay. Standard library only.
"""

# Import standard packages
import argparse
import json
import re
import sys
from collections import defaultdict
from datetime import date, timedelta
from pathlib import Path

# Charges count toward spend. A refund nets against the purchase it reverses;
# unmatched refunds (e.g. cash back) and payments only appear in the table.
CHARGE_TYPES = {"purchase", "fee", "interest", "cash_advance"}
CREDIT_TYPES = {"refund", "payment"}
ALL_TYPES = CHARGE_TYPES | CREDIT_TYPES

# The Summary card's two lists, written by the agent: observations, then advice.
NOTE_KINDS = ("insights", "recommendations")

# The compare-cards view has this many distinct categorical colors.
MAX_CARD_COLORS = 8

# Non-overlapping bands, highest first. "Exceeding" is strict: $100.00 is not over $100.
TIERS = [
    {"id": "over_1000", "label": "Over $1,000", "min": 1000, "max": None},
    {"id": "500_1000", "label": "$500 – $1,000", "min": 500, "max": 1000},
    {"id": "100_500", "label": "$100 – $500", "min": 100, "max": 500},
]

# Location breakdowns group online and card-not-present charges under this name.
ONLINE = "Online / unknown"

# The weekday() of a week's last day for each calendar week mode.
WEEK_ENDS = {"mon": 6, "sun": 5}

# Past this many days, weekly charts get long; suggest one site per month.
LONG_PERIOD_DAYS = 45

ASSETS = Path(__file__).resolve().parents[1] / "assets"

# Personal data that must never reach the page. A card number is 13–19 digits,
# optionally grouped by spaces or dashes, that passes the Luhn checksum; it is
# masked to its last 4. Labeled secrets (CVV, expiry, account and routing numbers)
# lose their value, and SSNs and email addresses are removed outright.
CARD_NUMBER = re.compile(r"(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)")
LABELED_SECRET = re.compile(
    r"\b(cvv2?|cvc2?|cid|csc|security code|exp(?:iry|iration|ires)?\.?|valid thru"
    r"|good thru|acct|account(?: number| no\.?)?|a/c|routing(?: number| no\.?)?|aba)"
    r"\b[\s:#.-]*\d[\d/ -]*\d",
    re.IGNORECASE,
)
SSN = re.compile(r"(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)")
EMAIL = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
REDACTED = "[redacted]"

# Currencies whose amounts print with a leading "$" in the terminal summary.
DOLLAR_CURRENCIES = {"USD", "CAD", "AUD", "NZD", "SGD", "HKD"}


class SchemaError(ValueError):
    """
    Raised when a statement file does not match references/schema.md.
    """

    def __init__(self, problems: list[str]):
        self.problems = problems
        listed = "\n".join(f"  - {problem}" for problem in problems[:50])
        super().__init__(f"Schema errors (fix the JSON and re-run):\n{listed}")


class Statements:
    """
    Load normalized statement files and merge them into cards and transactions.

    Files with the same issuer and last 4 digits are one card, so a card's
    consecutive statements merge, and rows repeated across its files are dropped.
    """

    def __init__(self, paths: list[Path]):
        """
        Initialize the Statements object and load every file.
        """
        self.errors: list[str] = []
        self.warnings: list[str] = []
        self.cards: list[dict] = []
        self.transactions: list[dict] = []
        self.currency = "USD"
        self.load(paths)

    def load(self, paths: list[Path]) -> None:
        """
        Routine responsible for reading, validating and merging the statement files.

        Args:
            paths (list[Path]): One normalized JSON file per statement.
        """
        cards: dict[str, dict] = {}
        currencies = set()
        # Rows from a card's earlier files, so overlapping statements don't double count.
        seen: dict[str, set] = defaultdict(set)

        for path in paths:
            doc = read_json(path)
            meta = doc.get("statement") or {}
            rows = self.parse(path, doc, meta)
            currencies.add((meta.get("currency") or "USD").upper())

            key, label = card_identity(meta, path)
            given = re.sub(r"\D", "", str(meta.get("card_last4") or ""))
            if len(given) > 4:
                self.warnings.append(
                    f"{path.name}: statement.card_last4 has {len(given)} digits; "
                    "kept only the last 4. Never record the full card number"
                )
            card = cards.get(key)
            if card is None:
                card = cards[key] = {
                    "id": f"c{len(cards) + 1}",
                    "label": label,
                    "issuer": clean(meta.get("issuer")),
                    "last4": last_four(meta.get("card_last4")),
                    "files": [],
                    "periods": [],
                    "notes": empty_notes(),
                }
            card["files"].append(path.name)
            card["notes"] = merge_notes(card["notes"], read_notes(doc, path.name))
            if meta.get("period_start") or meta.get("period_end"):
                card["periods"].append(
                    (meta.get("period_start"), meta.get("period_end"))
                )

            added, dupes = set(), 0
            for row in rows:
                signature = (
                    row["date"],
                    row["amount"],
                    row["type"],
                    row["description"],
                )
                if signature in seen[key]:
                    dupes += 1
                    continue
                added.add(signature)
                row["card"] = card["id"]
                self.transactions.append(row)
            seen[key] |= added
            if dupes:
                self.warnings.append(
                    f"{path.name}: skipped {dupes} row(s) already in an earlier file for {label}"
                )

        if self.errors:
            raise SchemaError(self.errors)
        if len(currencies) > 1:
            raise SchemaError(
                [
                    f"statements use different currencies {sorted(currencies)}; "
                    "use the billed amounts in one currency"
                ]
            )
        if len(cards) > MAX_CARD_COLORS:
            self.warnings.append(
                f"{len(cards)} cards; only {MAX_CARD_COLORS} get distinct colors when comparing"
            )
        if not any(row["type"] in CHARGE_TYPES for row in self.transactions):
            raise SchemaError(
                ["no charges (purchase, fee, interest, cash_advance) to analyze"]
            )

        self.cards = list(cards.values())
        self.currency = currencies.pop()
        for index, row in enumerate(self.transactions):
            row["id"] = index

    def parse(self, path: Path, doc: dict, meta: dict) -> list[dict]:
        """
        Routine responsible for validating one file's statement block and transactions.

        Args:
            path (Path): The file, for error messages.
            doc (dict): The parsed JSON document.
            meta (dict): Its statement block, whose period dates are parsed in place.

        Returns:
            list[dict]: The file's valid transactions, normalized.
        """
        for key in ("period_start", "period_end"):
            if meta.get(key):
                meta[key] = self.date(meta[key], f"{path.name}: statement.{key}")

        raw = doc.get("transactions")
        if not isinstance(raw, list) or not raw:
            self.errors.append(f"{path.name}: 'transactions' must be a non-empty list")
            return []

        rows = []
        for index, item in enumerate(raw):
            where = f"{path.name}: transactions[{index}]"
            row = self.transaction(item, where)
            if row is not None:
                rows.append(row)
        return rows

    def transaction(self, item, where: str) -> dict | None:
        """
        Routine responsible for validating and normalizing one transaction.

        Args:
            item: The raw transaction object.
            where (str): Its location, for error messages.

        Returns:
            dict | None: The normalized transaction, or None if it is invalid.
        """
        if not isinstance(item, dict):
            self.errors.append(f"{where}: not an object")
            return None

        when = self.date(item.get("date"), where)
        amount = item.get("amount")
        if not isinstance(amount, (int, float)) or isinstance(amount, bool):
            self.errors.append(f"{where}: amount {amount!r} is not a number")
            return None
        kind = item.get("type", "purchase")
        if kind not in ALL_TYPES:
            self.errors.append(f"{where}: type {kind!r} not one of {sorted(ALL_TYPES)}")
            return None
        if amount < 0:
            self.warnings.append(
                f"{where}: negative amount {amount}; using its absolute value (type carries the sign)"
            )
        merchant = clean(item.get("merchant")) or clean(item.get("description"))
        if not merchant:
            self.errors.append(f"{where}: needs merchant or description")
            return None
        category = clean(item.get("category"))
        if not category and kind in CHARGE_TYPES:
            self.warnings.append(f"{where} ({merchant}): no category; using 'Other'")
        if when is None:
            return None

        city, country = clean(item.get("city")), clean(item.get("country"))
        online = bool(item.get("online")) or (city is None and country is None)
        return {
            "date": when,
            "description": clean(item.get("description")) or merchant,
            "merchant": merchant,
            "amount": round(abs(float(amount)), 2),
            "type": kind,
            "category": category or ("Other" if kind in CHARGE_TYPES else kind.title()),
            "subcategory": clean(item.get("subcategory")),
            "city": None if online else city,
            "region": None if online else clean(item.get("region")),
            "country": None if online else country,
            "online": online,
        }

    def date(self, value, where: str) -> date | None:
        """
        Routine responsible for parsing an ISO date, recording an error if it isn't one.
        """
        try:
            return date.fromisoformat(str(value))
        except (TypeError, ValueError):
            self.errors.append(f"{where}: date {value!r} is not YYYY-MM-DD")
            return None


def read_json(path: Path) -> dict:
    """
    Read a statement file, turning I/O and JSON problems into one-line errors.
    """
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise ValueError(f"{path} not found")
    except json.JSONDecodeError as error:
        raise ValueError(f"{path} is not valid JSON: {error}")
    if not isinstance(doc, dict):
        raise ValueError(f"{path} must contain a JSON object")
    return doc


def card_identity(meta: dict, path: Path) -> tuple[str, str]:
    """
    Key a statement's card by issuer and last 4 digits, and pick its display label.
    """
    issuer, last4 = clean(meta.get("issuer")), last_four(meta.get("card_last4"))
    if issuer or last4:
        key = f"{(issuer or '').lower()}|{last4 or ''}"
    else:
        key = f"file:{path.resolve()}"
    parts = [issuer, f"••{last4}" if last4 else None]
    label = clean(meta.get("card_name")) or " ".join(p for p in parts if p) or path.stem
    return key, label


def last_four(value) -> str | None:
    """
    Keep only the last 4 digits of a card number field, or None without 4 digits.
    """
    digits = re.sub(r"\D", "", str(value or ""))
    return digits[-4:] if len(digits) >= 4 else None


def empty_notes() -> dict:
    """
    An empty Summary card: no insights and no recommendations.
    """
    return {kind: [] for kind in NOTE_KINDS}


def read_notes(source: dict, where: str) -> dict:
    """
    Read the insights and recommendations lists from a statement or summary file.
    """
    notes = empty_notes()
    for kind in NOTE_KINDS:
        items = source.get(kind) or []
        if not isinstance(items, list):
            raise ValueError(f"{where}: '{kind}' must be a list of strings")
        notes[kind] = [str(item).strip() for item in items if str(item).strip()]
    return notes


def merge_notes(first: dict, second: dict) -> dict:
    """
    Concatenate two sets of notes, dropping repeated lines.
    """
    return {
        kind: list(dict.fromkeys(first[kind] + second[kind])) for kind in NOTE_KINDS
    }


def clean(value) -> str | None:
    """
    Strip a value to a string, or None when it is missing or blank.
    """
    if value is None:
        return None
    value = str(value).strip()
    return value or None


class Analysis:
    """
    Precompute every chart's numbers for the combined view and each card's view.
    """

    def __init__(self, statements: Statements, week_mode: str, notes: dict):
        """
        Initialize the Analysis object with merged statements and build options.
        """
        self.statements = statements
        self.week_mode = week_mode
        self.notes = notes
        self.warnings = statements.warnings

    def build(self) -> dict:
        """
        Routine responsible for building the payload embedded in the site.

        Returns:
            dict: The period, cards, one view per scope, and every transaction.
        """
        cards, transactions = self.statements.cards, self.statements.transactions
        start, end = self.period()
        days = (end - start).days + 1
        weeks = week_buckets(start, end, self.week_mode)
        match_refunds(transactions, self.warnings)
        annotate(transactions, weeks)

        # One card shows its own notes on the main view; several cards keep theirs
        # on their own views, and --summary fills the combined view.
        multi = len(cards) > 1
        own = empty_notes() if multi else cards[0]["notes"]
        notes = merge_notes(own, self.notes)
        views = {"all": aggregate(transactions, weeks, days, notes)}
        if multi:
            for card in cards:
                rows = [row for row in transactions if row["card"] == card["id"]]
                views[card["id"]] = aggregate(rows, weeks, days, card["notes"])

        total = views["all"]["summary"]["total"]
        return {
            "currency": self.statements.currency,
            "period": {
                "start": start.isoformat(),
                "end": end.isoformat(),
                "label": f"{range_label(start, end)}, {end.year}",
                "week_mode": self.week_mode,
                "days": days,
            },
            "cards": [
                card_summary(card, index, views[card["id"] if multi else "all"], total)
                for index, card in enumerate(cards)
            ],
            "views": views,
            "transactions": [
                {**row, "date": row["date"].isoformat()} for row in transactions
            ],
        }

    def period(self) -> tuple[date, date]:
        """
        Routine responsible for spanning every statement period and transaction date.

        Returns:
            tuple[date, date]: The combined first and last day.
        """
        periods = [p for card in self.statements.cards for p in card["periods"]]
        dates = [row["date"] for row in self.statements.transactions]
        starts = [p[0] for p in periods if p[0]]
        ends = [p[1] for p in periods if p[1]]
        start = min(starts) if starts else min(dates)
        end = max(ends) if ends else max(dates)

        if min(dates) < start or max(dates) > end:
            self.warnings.append(
                "some transactions fall outside the statement period; widening it to include them"
            )
            start, end = min(start, min(dates)), max(end, max(dates))
        days = (end - start).days + 1
        if days > LONG_PERIOD_DAYS:
            self.warnings.append(
                f"combined period is {days} days ({(days + 6) // 7} weeks); build one site "
                "per month if month-by-month views are wanted"
            )
        return start, end


def week_buckets(start: date, end: date, mode: str) -> list[dict]:
    """
    Split [start, end] into weeks: 7-day blocks from the start ('period'), or
    calendar weeks starting Monday ('mon') or Sunday ('sun') cut at the edges.
    """
    last_weekday = WEEK_ENDS.get(mode)
    buckets, current = [], start
    while current <= end:
        length = 6 if last_weekday is None else (last_weekday - current.weekday()) % 7
        week_end = min(current + timedelta(days=length), end)
        number = len(buckets) + 1
        buckets.append(
            {
                "id": f"w{number}",
                "index": number - 1,
                "label": f"Week {number}",
                "start": current,
                "end": week_end,
                "days": (week_end - current).days + 1,
                "range": range_label(current, week_end),
            }
        )
        current = week_end + timedelta(days=1)
    return buckets


def match_refunds(transactions: list[dict], warnings: list[str]) -> None:
    """
    Net each refund against the purchase it reverses: same card and merchant, on
    or before the refund date, with enough left to refund. An exact amount wins,
    then the most recent purchase. Sets "refunded" and "net" on charges and
    "refund_of" (the purchase's id, or None) on refunds.
    """
    charges = [row for row in transactions if row["type"] in CHARGE_TYPES]
    for row in transactions:
        row["refunded"] = 0.0
        row["refund_of"] = None

    unmatched = []
    refunds = [row for row in transactions if row["type"] == "refund"]
    for refund in sorted(refunds, key=lambda row: (row["date"], row["id"])):
        merchant = refund["merchant"].casefold()
        candidates = [
            charge
            for charge in charges
            if charge["card"] == refund["card"]
            and charge["merchant"].casefold() == merchant
            and charge["date"] <= refund["date"]
            and charge["amount"] - charge["refunded"] >= refund["amount"] - 0.005
        ]
        if not candidates:
            unmatched.append(refund)
            continue
        best = min(
            candidates,
            key=lambda charge: (
                abs(charge["amount"] - charge["refunded"] - refund["amount"]) > 0.005,
                -charge["date"].toordinal(),
            ),
        )
        best["refunded"] = round(best["refunded"] + refund["amount"], 2)
        refund["refund_of"] = best["id"]

    for row in transactions:
        is_charge = row["type"] in CHARGE_TYPES
        row["net"] = round(row["amount"] - row["refunded"], 2) if is_charge else 0.0
    if unmatched:
        listed = ", ".join(
            f"{row['merchant']} {row['amount']:.2f} on {row['date']}"
            for row in unmatched
        )
        warnings.append(
            f"{len(unmatched)} refund(s) match no earlier purchase on the same card, so "
            f"they count as other credits and are not netted from the charts: {listed}. "
            "If one does reverse a purchase, give it the purchase's exact merchant name"
        )


def annotate(transactions: list[dict], weeks: list[dict]) -> None:
    """
    Attach the keys every view shares, so a chart click can filter the table.
    """
    for row in transactions:
        row["week"] = next(
            w["id"] for w in weeks if w["start"] <= row["date"] <= w["end"]
        )
        row["tier"] = tier_of(row["net"]) if row["type"] in CHARGE_TYPES else None
        physical = not row["online"]
        row["country_key"] = row["country"] if physical and row["country"] else ONLINE
        if physical and row["city"]:
            place = row["region"] or row["country"]
            row["city_key"] = f"{row['city']}, {place}" if place else row["city"]
        else:
            row["city_key"] = ONLINE


def aggregate(
    transactions: list[dict], weeks: list[dict], days: int, notes: dict
) -> dict:
    """
    Compute one view: summary tiles, weeks, categories, locations and tiers.
    """
    # Spending is net of matched refunds; fully refunded purchases drop out.
    charges = [
        row for row in transactions if row["type"] in CHARGE_TYPES and row["net"] > 0
    ]
    total = sum(row["net"] for row in charges)

    by_week = group(charges, "week")
    view_weeks = []
    for week in weeks:
        spent = by_week.get(week["id"], {"total": 0.0, "count": 0})
        view_weeks.append(
            {
                **{k: week[k] for k in ("id", "index", "label", "range", "days")},
                "start": week["start"].isoformat(),
                "end": week["end"].isoformat(),
                "total": round(spent["total"], 2),
                "count": spent["count"],
                "share": spent["total"] / total if total else 0,
            }
        )

    # Only in-person charges decide whether a location breakdown appears.
    physical = [row for row in charges if not row["online"]]
    countries = {row["country"] for row in physical if row["country"]}
    cities = {row["city_key"] for row in physical if row["city"]}

    tiers = []
    for tier in TIERS:
        members = [row for row in charges if row["tier"] == tier["id"]]
        if members:
            spent = sum(row["net"] for row in members)
            tiers.append(
                {
                    **tier,
                    "count": len(members),
                    "total": round(spent, 2),
                    "share": spent / total,
                }
            )

    refunds = [row for row in transactions if row["type"] == "refund"]
    refunded = sum(row["amount"] for row in refunds if row["refund_of"] is not None)
    credits = sum(row["amount"] for row in refunds if row["refund_of"] is None)
    payments = sum(row["amount"] for row in transactions if row["type"] == "payment")
    largest = max(charges, key=lambda row: row["net"], default=None)
    categories = ranked(group(charges, "category"), total)
    return {
        "summary": {
            "total": round(total, 2),
            "count": len(charges),
            "gross": round(total + refunded, 2),
            "refunded": round(refunded, 2),
            "credits": round(credits, 2),
            "payments": round(payments, 2),
            "net": round(total - credits, 2),
            "days": days,
            "per_day": round(total / days, 2),
            "largest": largest
            and {
                "merchant": largest["merchant"],
                "amount": largest["net"],
                "date": largest["date"].isoformat(),
            },
            "top_category": categories[0] if categories else None,
            "over_100": sum(1 for row in charges if row["net"] > 100),
        },
        "weeks": view_weeks,
        "categories": categories,
        "countries": ranked(group(charges, "country_key"), total, ONLINE)
        if len(countries) >= 2
        else None,
        "cities": ranked(group(charges, "city_key"), total, ONLINE)
        if len(cities) >= 2
        else None,
        "tiers": tiers,
        "notes": notes,
    }


def card_summary(card: dict, index: int, view: dict, total: float) -> dict:
    """
    Summarize one card for the switcher and the compare-cards dashboard.
    """
    summary = view["summary"]
    return {
        "id": card["id"],
        "index": index,
        "label": card["label"],
        "issuer": card["issuer"],
        "last4": card["last4"],
        "files": card["files"],
        "periods": [
            f"{range_label(start, end)}, {end.year}"
            for start, end in card["periods"]
            if start and end
        ],
        "total": summary["total"],
        "count": summary["count"],
        "share": summary["total"] / total if total else 0,
        "refunded": summary["refunded"],
        "credits": summary["credits"],
        "over_100": summary["over_100"],
        "top_category": summary["top_category"] and summary["top_category"]["name"],
    }


def group(charges: list[dict], key: str) -> dict:
    """
    Sum charges (net of refunds) and count them by one transaction field.
    """
    groups = defaultdict(lambda: {"total": 0.0, "count": 0})
    for row in charges:
        groups[row[key]]["total"] += row["net"]
        groups[row[key]]["count"] += 1
    return groups


def ranked(groups: dict, total: float, pin_last: str | None = None) -> list[dict]:
    """
    Order groups largest first, keeping pin_last (the online bucket) at the bottom.
    """
    rows = [
        {
            "name": name,
            "total": round(spent["total"], 2),
            "count": spent["count"],
            "share": spent["total"] / total if total else 0,
        }
        for name, spent in groups.items()
    ]
    rows.sort(key=lambda row: (row["name"] == pin_last, -row["total"]))
    return rows


def tier_of(amount: float) -> str | None:
    """
    Name the large-transaction band an amount falls in, if any.
    """
    for tier in TIERS:
        if amount > tier["min"] and (tier["max"] is None or amount <= tier["max"]):
            return tier["id"]
    return None


def range_label(start: date, end: date) -> str:
    """
    Format a date range compactly: "Nov 3", "Nov 3–9" or "Oct 29 – Nov 4".
    """
    if start == end:
        return f"{start:%b} {start.day}"
    if start.month == end.month:
        return f"{start:%b} {start.day}–{end.day}"
    return f"{start:%b} {start.day} – {end:%b} {end.day}"


class Site:
    """
    Render the analysis payload into one self-contained HTML file.
    """

    def __init__(self, payload: dict):
        """
        Initialize the Site object with the payload from Analysis.build(), scrubbing
        personal data from every string in it before anything is rendered.
        """
        self.redactions: list[str] = []
        self.payload = self.scrub(payload, "")

    def scrub(self, value, where: str):
        """
        Routine responsible for redacting personal data from every string in a value.

        Args:
            value: A payload value: dict, list, string or scalar.
            where (str): Its path in the payload, for the redaction report.

        Returns:
            The value with card numbers masked and other secrets removed.
        """
        if isinstance(value, dict):
            return {
                key: self.scrub(item, f"{where}.{key}") for key, item in value.items()
            }
        if isinstance(value, list):
            return [self.scrub(item, f"{where}[{i}]") for i, item in enumerate(value)]
        if not isinstance(value, str):
            return value

        found = []

        def mask_card(match: re.Match) -> str:
            digits = re.sub(r"\D", "", match.group())
            if not luhn_valid(digits):
                return match.group()
            found.append("card number")
            return f"••••{digits[-4:]}"

        def drop_secret(match: re.Match) -> str:
            found.append(match.group(1).lower())
            return f"{match.group(1)} {REDACTED}"

        text = CARD_NUMBER.sub(mask_card, value)
        text = LABELED_SECRET.sub(drop_secret, text)
        for pattern, kind in ((SSN, "SSN"), (EMAIL, "email")):
            text, count = pattern.subn(REDACTED, text)
            found += [kind] * count
        # Report where and what kind, never the value itself.
        self.redactions += [f"{kind} at {where.lstrip('.')}" for kind in found]
        return text

    def redaction_notes(self) -> list[str]:
        """
        One warning summarizing what was redacted, so the agent can fix the JSON.
        """
        if not self.redactions:
            return []
        listed = ", ".join(self.redactions[:10])
        more = (
            f" and {len(self.redactions) - 10} more"
            if len(self.redactions) > 10
            else ""
        )
        return [
            f"redacted {len(self.redactions)} piece(s) of personal data from the page "
            f"({listed}{more}). Remove them from the transactions JSON too"
        ]

    def write(self, out_dir: Path) -> Path:
        """
        Routine responsible for writing index.html with its CSS, JS and data inlined.

        Args:
            out_dir (Path): The directory to write into; created if missing.

        Returns:
            Path: The written index.html.
        """
        # "<" only occurs inside JSON strings, where \u003c is equivalent; this keeps
        # a merchant name like "</script>" from ending the data block.
        data = json.dumps(self.payload, ensure_ascii=False, separators=(",", ":"))
        # Last line of defense: never write a page whose text still holds a card
        # number. Only strings are checked; numbers like shares are not card data.
        leaks = [
            m.group()
            for text in strings(self.payload)
            for m in CARD_NUMBER.finditer(text)
            if luhn_valid(re.sub(r"\D", "", m.group()))
        ]
        if leaks:
            raise ValueError(
                f"refusing to write the site: {len(leaks)} possible card number(s) "
                "remain in the page data"
            )
        title = "Statements · " + self.payload["period"]["label"]
        html = (ASSETS / "template.html").read_text(encoding="utf-8")
        for token, value in (
            ("/*__CSS__*/", (ASSETS / "style.css").read_text(encoding="utf-8")),
            ("/*__JS__*/", (ASSETS / "app.js").read_text(encoding="utf-8")),
            ("__TITLE__", title.replace("&", "&amp;").replace("<", "&lt;")),
            ("/*__DATA__*/", data.replace("<", "\\u003c")),
        ):
            html = html.replace(token, value, 1)

        out_dir.mkdir(parents=True, exist_ok=True)
        out_file = out_dir / "index.html"
        out_file.write_text(html, encoding="utf-8")
        return out_file

    def summary(self, warnings: list[str]) -> str:
        """
        Routine responsible for the plain-text summary the agent relays to the user.

        Args:
            warnings (list[str]): Problems noticed while loading and analyzing.

        Returns:
            str: The period, totals, cards, weeks, categories, locations and tiers.
        """
        cur = self.payload["currency"]
        view = self.payload["views"]["all"]
        s = view["summary"]
        period = self.payload["period"]
        lines = [
            f"Period: {period['label']}  ({s['days']} days, weeks={period['week_mode']})",
            f"Spending: {money(s['total'], cur)} across {s['count']} transactions "
            f"({money(s['per_day'], cur)}/day)",
        ]
        if s["refunded"]:
            lines.append(
                f"Refunds netted: {money(s['refunded'], cur)} matched to purchases "
                f"(gross charges {money(s['gross'], cur)})"
            )
        if s["credits"]:
            lines.append(
                f"Other credits: {money(s['credits'], cur)} not matched to a purchase "
                f"-> net after credits {money(s['net'], cur)}"
            )
        largest = s["largest"]
        lines.append(
            f"Largest: {largest['merchant']} {money(largest['amount'], cur)} on {largest['date']}"
        )

        if len(self.payload["cards"]) > 1:
            lines.append("Cards:")
            for card in self.payload["cards"]:
                lines.append(
                    f"  {card['label']:<26} {money(card['total'], cur):>12}  "
                    f"{card['share']:6.1%}  ({card['count']} txns, top: {card['top_category']}, "
                    f"files: {', '.join(card['files'])})"
                )

        lines.append("Weeks:")
        for week in view["weeks"]:
            lines.append(
                f"  {week['label']:<8} {week['range']:<16} {money(week['total'], cur):>12}  "
                f"{week['share']:6.1%}  ({week['count']} txns, {week['days']}d)"
            )
        lines.append("Categories:")
        for cat in view["categories"]:
            lines.append(
                f"  {cat['name']:<22} {money(cat['total'], cur):>12}  "
                f"{cat['share']:6.1%}  ({cat['count']})"
            )
        for key, title in (("countries", "Countries"), ("cities", "Cities")):
            if not view[key]:
                lines.append(f"{title}: fewer than 2 distinct; section hidden")
                continue
            lines.append(f"{title}:")
            for place in view[key]:
                lines.append(
                    f"  {place['name']:<28} {money(place['total'], cur):>12}  {place['share']:6.1%}"
                )
        if view["tiers"]:
            lines.append("Big purchases:")
            for tier in view["tiers"]:
                lines.append(
                    f"  {tier['label']:<14} {tier['count']} txns  "
                    f"{money(tier['total'], cur):>12}  {tier['share']:6.1%} of spend"
                )
        else:
            lines.append("Big purchases: none over $100; section shows a note")
        if warnings:
            lines.append("Warnings:")
            lines += [f"  - {warning}" for warning in warnings]
        return "\n".join(lines)


def strings(value):
    """
    Yield every string inside a payload value, however deeply nested.
    """
    if isinstance(value, dict):
        for item in value.values():
            yield from strings(item)
    elif isinstance(value, list):
        for item in value:
            yield from strings(item)
    elif isinstance(value, str):
        yield value


def luhn_valid(digits: str) -> bool:
    """
    Check the Luhn checksum that every payment card number satisfies.
    """
    if not 13 <= len(digits) <= 19:
        return False
    total = 0
    for i, char in enumerate(reversed(digits)):
        n = int(char)
        if i % 2:
            n = n * 2 - 9 if n > 4 else n * 2
        total += n
    return total % 10 == 0


def money(value: float, currency: str) -> str:
    """
    Format an amount for the terminal, e.g. "$1,234.50" or "1,234.50 EUR".
    """
    if currency in DOLLAR_CURRENCIES:
        return f"${value:,.2f}"
    return f"{value:,.2f} {currency}"


def parse_args() -> argparse.Namespace:
    """
    Parse the statement files and build options.
    """
    parser = argparse.ArgumentParser(
        description="Build a local static site from normalized statement JSON files."
    )
    parser.add_argument("inputs", type=Path, nargs="+", help="one JSON per statement")
    parser.add_argument(
        "-o", "--out", type=Path, required=True, help="output directory"
    )
    parser.add_argument(
        "--weeks",
        choices=["period", "mon", "sun"],
        default="period",
        help="period: 7-day blocks from the period start (default); mon/sun: calendar weeks",
    )
    parser.add_argument(
        "--summary",
        type=Path,
        help='JSON {"insights": [...], "recommendations": [...]} for the combined view',
    )
    return parser.parse_args()


def main() -> None:
    """
    Main function to load the statements, analyze them, write the site and print
    the summary.
    """
    args = parse_args()
    try:
        notes = empty_notes()
        if args.summary:
            notes = read_notes(read_json(args.summary), args.summary.name)
        statements = Statements(args.inputs)
        payload = Analysis(statements, args.weeks, notes).build()
        site = Site(payload)
        statements.warnings += site.redaction_notes()
        out_file = site.write(args.out)
    except SchemaError as error:
        print(error, file=sys.stderr)
        raise SystemExit(2)
    except (ValueError, OSError) as error:
        print(f"Error: {error}", file=sys.stderr)
        raise SystemExit(1)
    print(site.summary(statements.warnings))
    print(f"\nWrote {out_file.resolve()}")


if __name__ == "__main__":
    main()
