# cc-viz

A Claude Code / Codex skill that turns one or more credit card statements into a
local, single-file, dark-themed website. It shows:
- spending by week, with a sort toggle
- each week's share of the month
- a city/country breakdown
- spending by category
- large-transaction tiers ($100 / $500 / $1,000)
- a Summary card with highlights and ways to spend less

Spending is net of refunds: each refund is subtracted from the purchase it reverses.

With several cards, it adds a card switcher and a *Compare cards* dashboard (spend
per card, weekly spend stacked by card, and categories split by card).

## Install

This repository is the skill. Link it into your skills folder:

```bash
# Claude Code (user-level)
ln -s "$PWD" ~/.claude/skills/cc-viz
# Codex
ln -s "$PWD" ~/.codex/skills/cc-viz
```

## Usage

Start a new Claude Code session (skills load at startup) in the folder that holds
your statements. Then run the skill and attach the statements with `@`:

```
/cc-viz @statement.pdf
```

Several statements (different cards, or consecutive months of one card) go in one
command:

```
/cc-viz @chase-nov.pdf @amex-nov.pdf
```

You can also add instructions after the files:

```
/cc-viz @chase-nov.pdf @amex-nov.pdf use calendar weeks starting Monday
```

Or just ask in plain English, e.g. *"analyze my credit card statements in this
folder"*. Claude picks the skill up from its description.

Claude writes one `*.transactions.json` per statement, builds the site, opens
`index.html` in your browser, and reports the headline numbers. To fix a category
or location, say so (e.g. *"move Costco to Shopping"*). Claude edits the JSON and
rebuilds.

In Codex, mention the skill by name in your prompt (e.g. *"use cc-viz on
statement.pdf"*).

## How it works

1. The agent reads each statement (PDF, CSV, OFX, or screenshots). It writes one
   normalized `*.transactions.json` per statement, with clean merchant names,
   categories, and locations ([schema](references/schema.md),
   [categories](references/categories.md)).
2. `scripts/build_site.py` validates those files, merges statements for the same
   card, computes every total, and writes `index.html` with all CSS, JS and data
   inlined. It uses only the Python standard library, and the page makes no network
   requests.

Try it with the fictional two-card sample:

```bash
python3 scripts/build_site.py examples/sample-visa.json examples/sample-mastercard.json \
  --summary examples/sample-summary.json -o /tmp/sample-viz
open /tmp/sample-viz/index.html
```

| Path | What it is |
|---|---|
| `SKILL.md` | The agent's instructions |
| `scripts/build_site.py` | Validate, merge, analyze, and render the site |
| `scripts/extract_pdf.py` | PDF text extraction (pdfplumber → pypdf → pdftotext) |
| `assets/` | Page template, styles, and chart code (no chart library) |
| `references/` | JSON schema and category/location rules |
| `examples/` | Fictional statements |

## Privacy

Everything runs locally. The skill keeps only the last 4 digits of each card, and
never carries full card numbers, CVVs, expiry dates, account numbers or the
cardholder's personal details into the dashboard. The build script masks or
redacts any that slip through, and refuses to write a page that still contains a
card number. `.gitignore` excludes PDFs, OFX files,
`*.transactions.json`, and `*-viz/` output folders, so real statements don't end
up in git.
