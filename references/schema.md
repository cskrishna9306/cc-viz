# Normalized transactions JSON

Write one file per statement. `scripts/build_site.py` takes any number of them.
Fictional examples: `examples/sample-visa.json` and `examples/sample-mastercard.json`.

```json
{
  "statement": {
    "issuer": "Chase Sapphire Preferred",   // identifies the card (with card_last4)
    "card_last4": "1234",                   // identifies the card; never the full number
    "card_name": "Sapphire",                // optional short label for the switcher
    "period_start": "2026-11-01",           // optional; defaults to earliest txn date
    "period_end": "2026-11-30",             // optional; defaults to latest txn date
    "currency": "USD",                      // ISO 4217; defaults to USD
    "home_city": "San Francisco",           // optional, informational
    "home_country": "United States"         // optional, informational
  },
  "insights": ["optional: 2–4 factual highlights for this card's Summary card"],
  "recommendations": ["optional: 2–5 specific ways to spend less, with dollar figures"],
  "transactions": [
    {
      "date": "2026-11-03",                 // required, YYYY-MM-DD (transaction date, not post date)
      "description": "TST* NOPA SAN FRANCISCO CA",  // raw statement text
      "merchant": "Nopa",                   // required (or description)
      "amount": 84.60,                      // required, positive number
      "type": "purchase",                   // purchase | refund | payment | fee | interest | cash_advance
      "category": "Dining",                 // see categories.md
      "subcategory": null,                  // optional
      "city": "San Francisco",              // null if unknown/online
      "region": "CA",                       // state/province code, or null
      "country": "United States",           // full English name, or null
      "online": false                       // true for card-not-present
    }
  ]
}
```

## Rules

- **No personal data:** the file holds only what the dashboard needs. Never add
  fields for, or text containing, a full card number, CVV, expiry date, account or
  routing number, or the cardholder's name, address, phone, email, date of birth or
  SSN. `card_last4` is the only card identifier. The build masks or redacts
  anything that slips through and warns, but the JSON must be clean too.

- **Card identity:** files with the same `issuer` and `card_last4` (compared
  case-insensitively) are one card. Their transactions merge, and rows repeated
  across those files (same date, amount, type and description) are kept once. Rows
  repeated *within* one file are kept, since two identical coffees on one day are
  real. Keep `issuer` spelled the same across a card's statements. A file with
  neither field is treated as its own card.
- **Currency:** every file must have the same `currency`. The build refuses to mix
  currencies.
- **Sign:** `amount` is always positive. If a bank shows charges as negative, flip
  them. Refunds and payments are identified by `type`, not by sign. The script
  takes the absolute value of negative amounts and prints a warning.
- **Charges vs credits:** charts total only `purchase`, `fee`, `interest` and
  `cash_advance`, each net of refunds. `payment`s appear only in the table.
- **Refund matching:** each `refund` is subtracted from a purchase on the same card
  with the same `merchant` (case-insensitive), dated on or before the refund, that
  still has enough left to refund. An exact amount is preferred, then the most
  recent purchase. Unmatched refunds are *other credits*: shown in the table and in
  the headline note ("$25.00 other credits"), but not subtracted from any chart.
- **Foreign transactions:** use the amount billed in the statement currency. You
  can mention the original amount in `description`. Foreign transaction fees are
  separate `fee` rows in the "Fees & interest" category.
- **Pending or authorization rows:** leave them out. Use posted transactions only.
- **Location:** if `online` is true, or `city` and `country` are both null, the
  transaction is grouped as "Online / unknown". City and country breakdowns appear
  only when physical charges cover at least 2 distinct cities or countries. Spell
  them the same way every time ("New York", never also "NYC" or "New York City").
  Use the common English name ("Mexico City", not "Ciudad de Mexico").
- **Dates outside the period** are allowed (e.g. a late-posting charge). The period
  widens to include them, and the script prints a warning.
