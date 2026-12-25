# Setup guide

You need a Google account and about 30 minutes. Use the account that should own the shop's data.

## 1. Create the sheet

Go to <https://sheets.new> and give the new, empty sheet a name.

## 2. Add the server code

1. In the sheet, open **Extensions → Apps Script**.
2. Replace the contents of `Code.gs` with [`backend/Code.gs`](backend/Code.gs).
3. Click **+ → Script**, name it `Catalog`, and paste in [`backend/Catalog.gs`](backend/Catalog.gs). Edit the items, units and reorder levels to suit your shop.
4. Open ⚙ **Project Settings** and tick **Show "appsscript.json" manifest file in editor**. Back in the editor, replace the contents of `appsscript.json` with [`backend/appsscript.json`](backend/appsscript.json).
5. Save everything.

## 3. Build the tabs

1. Open `Code.gs`, choose **`setupStockSheet`** in the function list at the top and click **Run**.
2. Google asks for permission. Choose your account, then **Advanced → Go to (project name) → Allow**. Google shows this warning for any script it hasn't reviewed.
3. The log ends with *Setup complete*. Your sheet now has a Daily Log, a tab per category, and tabs for users, requests and the audit trail. Bill copies will go to a Drive folder called **Kirana Stock - Bills**.

Type your opening stock into the **Initial Stock** column of each category tab, or set it later in the app.

## 4. Add your keys

1. Go to <https://aistudio.google.com>, click **Get API key** and create one. The free tier needs no card.
2. In Apps Script, open ⚙ **Project Settings → Script Properties** and add:

| Property | Value |
|---|---|
| `SETUP_CODE` | Any code you make up. You need it once, to create the first admin. |
| `GEMINI_API_KEY` | The key from AI Studio. Leave it out if you'll type entries by hand. |

3. Run **`testGeminiKey`** from the function list. It tests which models your key can use and saves the working ones.

Keep keys in Script Properties only. Never put them in the code or on GitHub.

<details>
<summary>Optional properties</summary>

| Property | Default | Purpose |
|---|---|---|
| `GEMINI_MODEL` | set by `testGeminiKey` | Models to try, in order, separated by commas |
| `ANTHROPIC_API_KEY` | none | Adds Claude as a paid backup when Gemini fails or reaches its limit |
| `AI_PROVIDER` | `gemini` | `claude` tries Claude first |
| `CLAUDE_MODEL` | `claude-opus-5-5` | Which Claude model to use |

</details>

## 5. Deploy the server

1. Click **Deploy → New deployment → ⚙ → Web app**.
2. Set **Execute as: Me** and **Who has access: Anyone**. The app has its own login, so visitors can't see anything without an account.
3. Click **Deploy** and copy the **Web app URL**, which ends in `/exec`.

After changing the code later, use **Deploy → Manage deployments → ✏ → Version: New version → Deploy**. The URL stays the same.

## 6. Publish the app

1. In `frontend/config.js`, set `API_URL` to your web app URL and `APP_NAME` to your shop's name. Keep that edited copy on your computer; don't commit it to a public repository.
2. Upload the `frontend` folder to a static host such as [Netlify Drop](https://app.netlify.com/drop) or Cloudflare Pages.

## 7. First login

1. Open your site. It shows **First-time setup**: enter the setup code and create your admin account.
2. Add your team under **Admin → Users**.
3. Install it on each device:
   - **Android (Chrome):** menu ⋮ → **Install app**
   - **iPhone (Safari):** Share → **Add to Home Screen**
   - **Windows (Edge or Chrome):** the install icon in the address bar

## Working in the sheet directly

- You can edit Initial Stock, Unit and Reorder At at any time.
- Don't move or insert columns, or rename the headers.
- Correct or delete log entries in the app, so the audit trail records it.
- To add a category, add it to `Catalog.gs` and run `setupStockSheet` again. Existing tabs keep their stock.
