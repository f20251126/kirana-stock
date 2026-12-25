# Kirana Stock

A stock register for kirana (grocery) stores that runs on a Google Sheet. Photograph a supplier's bill, let AI read it, check the details, and the sheet updates itself. It installs on Android, iPhone and Windows from one web link, and fits in free hosting tiers.

| Home | Stock | Bill read by AI | Report |
|---|---|---|---|
| ![Home screen](docs/home.jpg) | ![Stock list](docs/stock.jpg) | ![Items read from a bill](docs/bill.jpg) | ![Movement report](docs/report.jpg) |

*Screenshots use made-up demo data.*

## Try it in a minute

You need [Node.js](https://nodejs.org) 18 or newer. There is nothing to install and no account or API key to set up.

```
npm run demo
```

Open <http://localhost:8787> and sign in as `owner` / `demo123` (admin) or `helper` / `demo123` (staff). The demo keeps everything in memory and resets when you stop it. Bill reading is simulated there: any photo gives the same sample bill.

## What it does

- **Reads bills with AI.** Bill number, date, supplier, items and quantities, from a photo or PDF. It matches branded lines to your own item names and converts packs to your unit, so 4 bags of 25 kg becomes 100 kg. You check everything before it's saved.
- **Counts in real units.** Each item has its own unit (kg, litre, pack, pcs...), with fractions such as 2.5 kg.
- **Warns when to reorder.** Each item has its own reorder level.
- **Two kinds of login.** Staff record goods in and out. Admins approve those entries, correct counts, add items and manage users.
- **Catches double entry.** The same bill number can't be entered twice by accident.
- **Prints reports by date,** or exports them to CSV for Excel.
- **Keeps a history.** Corrections are added as log rows, and admin actions go to an audit trail.
- **Signs out** after 30 minutes without use.

It comes with 110 common kirana items in 12 categories. Edit [`backend/Catalog.gs`](backend/Catalog.gs) to suit your shop.

## Set it up for your shop

Follow [SETUP.md](SETUP.md). It takes about 30 minutes and needs a Google account.

## How it works

```
Phone / PC app  ──>  Google Apps Script  ──>  Google Sheet (stock and log)
 (frontend/)           (backend/)        ──>  Google Drive (bill copies)
                                         ──>  Gemini, or Claude as backup (reads bills)
```

| Folder | Contents |
|---|---|
| `backend/` | The server: `Code.gs` and the starter item list, `Catalog.gs` |
| `frontend/` | The app: plain HTML, CSS and JavaScript, no build step |
| `dev/` | Local demo server and tests |

The demo server runs the real `backend/` code against a stand-in for Google's services, so you can change and test it without deploying. Run the tests with `npm test`.

## Good to know

- **It tracks quantities, not money.** There are no prices, billing or GST.
- **Sales aren't recorded automatically.** Enter what went out, for example once at the end of the day.
- **Item names are generic.** "Biscuits" is one item. If you need stock by brand or pack size, add those as separate items.
- **Privacy:** bill photos go to Google's Gemini API, or Claude if you add a key. On Gemini's free tier Google may use them to improve its products. You can also type every entry by hand.
- **Security:** passwords are stored hashed and staff limits are enforced on the server, but there is no lockout after repeated wrong passwords. Use strong ones, and give Sheet access only to people you trust: anyone who can edit the Sheet can bypass the app.

## Licence

[MIT](LICENSE)
