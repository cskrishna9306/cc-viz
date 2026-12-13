# Category taxonomy

Use these names exactly. They're tuned for personal spending, and keeping them
fixed makes months comparable. If the user has their own categories, use theirs.
Otherwise, invent a new one only when 3+ transactions clearly don't fit, and tell
the user you did.

| Category | Includes | Typical descriptors |
|---|---|---|
| Grocery | supermarkets, grocery delivery, corner stores, warehouse clubs | TRADER JOE S, WHOLEFDS, SAFEWAY, KROGER, COSTCO WHSE, INSTACART, OXXO |
| Dining | restaurants, fast food, food halls, eaten-in meals | TST*, SQ * (restaurants), CHIPOTLE, most restaurant names |
| Cafes | coffee shops, bakeries, tea, juice bars | STARBUCKS, BLUE BOTTLE, PHILZ, PEETS |
| Bars | bars, breweries, wine bars, liquor stores, nightclubs | names with BAR, PUB, TAVERN, BREWING, TAPROOM, LIQUOR, BEVMO |
| Food Delivery | app-based restaurant delivery and its fees | DOORDASH, UBER *EATS, GRUBHUB, POSTMATES, DELIVEROO |
| Entertainment | movies, concerts, events, museums, games, streaming rentals, sports | AMC, TICKETMASTER, STUBHUB, STEAM, museum names |
| Shopping | retail goods. **Subcategory:** Electronics, Clothing, Home, Outdoor gear, Books, Gifts, General | AMZN MKTP, TARGET, UNIQLO, BEST BUY, IKEA, REI |
| Travel | flights, hotels, short-term rentals, car rental, travel booking. **Subcategory:** Flights, Hotels, Lodging, Car rental | airline names, MARRIOTT, AIRBNB, HERTZ, EXPEDIA |
| Transport | rideshare, transit, fuel, parking, tolls, bike/scooter share. **Subcategory:** Rideshare, Transit, Fuel, Parking, Tolls | UBER *TRIP, LYFT, CLIPPER, MTA, BART, SHELL, CHEVRON, FASTRAK |
| Subscriptions | recurring digital services and software | NETFLIX, SPOTIFY, APPLE.COM/BILL, OPENAI, GOOGLE *, ADOBE |
| Bills & utilities | power, gas, water, internet, phone, insurance | PG&E, COMCAST, VERIZON, T-MOBILE, GEICO |
| Health & Fitness | gym, pharmacy, doctor, dentist, therapy. **Subcategory:** Gym, Pharmacy, Medical | EQUINOX, CVS, WALGREENS, DUANE READE |
| Personal Care | haircuts, salons, spas, cosmetics | SALON, BARBER, SEPHORA |
| Education | courses, tuition, books for study | COURSERA, UDEMY |
| Home | rent paid by card, furniture, repairs, cleaning, hardware | HOME DEPOT, TASKRABBIT |
| Gifts & donations | charities, gifts | GOFUNDME, charity names |
| Fees & interest | annual fee, foreign transaction fee, late fee, interest | FOREIGN TRANSACTION FEE, INTEREST CHARGE, ANNUAL MEMBERSHIP FEE |
| Other | anything you can't place with confidence | |

## Disambiguation rules

- **Same company, different service:** "UBER *TRIP" is Transport and "UBER *EATS" is
  Food Delivery. "LYFT" is Transport. "AMAZON PRIME" is Subscriptions, while "AMZN
  MKTP" is Shopping. "APPLE STORE" is Shopping, while "APPLE.COM/BILL" is
  Subscriptions.
- **Bar or restaurant:** use the venue's primary identity. If it's ambiguous, pick
  Dining. If the user says it was a bar night, use Bars.
- **Warehouse clubs and big-box stores** (Costco, Target, Walmart): default to
  Grocery if the amount is mostly food-sized and the store is a grocery-type
  location. Otherwise use Shopping › General. Mention the guess.
- **Pharmacy chains** selling mixed goods: Health & Fitness › Pharmacy.
- **Gas station convenience** purchases under ~$15 at a fuel brand: Transport › Fuel
  is acceptable.
- **Unrecognized merchant** (e.g. "SQ *JMK LLC"): use "Other" and list it in your
  report for the user to label. Don't guess wildly.

## Location rules

Descriptors usually end with `CITY ST` (US) or `CITY CC` (two-letter country code).

- **Online, not a visit:** a phone number or URL in place of a city
  (`866-579-7172 CA`, `AMZN.COM/BILL WA`, `HELP.UBER.COM`), subscriptions,
  utilities, e-commerce, and airline or hotel *bookings* made online. Set
  `online: true`.
- **Rideshare/delivery:** the descriptor shows the company's HQ, not the ride. Use
  the city where the user was that day, inferred from nearby in-person charges. If
  you can't tell, mark it online.
- **Hotels:** use the hotel's actual city. The charge happened at a physical
  location even if it was prepaid.
- **Normalize names:** "CIUDAD DE MEXICO" or "CDMX" → "Mexico City", "NEW YORK NY",
  "BROOKLYN NY" → keep the borough or city as printed, but spell it the same way
  every time. Country codes → full English names (US → United States, MX → Mexico,
  GB → United Kingdom).
- **Region:** for US, Canada, and Australia, use the state or province code. Leave
  it null elsewhere.
