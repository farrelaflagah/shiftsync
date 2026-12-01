# ShiftSync 2.0

Trade a shift you can't work for one you can. Only the person posting needs ShiftSync. Coworkers open a link in their browser.

## What's in here

| File | What it does |
|---|---|
| `index.html` | The whole app: post a shift, share it, the coworker swap page, the summary and the manager text |
| `netlify/functions/posts.mjs` | The small online database (Netlify Blobs), so a link works on any phone and only the first swap counts |
| `package.json`, `netlify.toml` | Settings Netlify reads when it builds the site |

## Put it online (Netlify)

The database part only runs if Netlify **builds** the site, so dragging the folder onto Netlify Drop is **not enough**. On a drag-and-drop site, the app falls back to "preview mode" and posts stay in one browser. Use one of these two options:

### Option A: GitHub (easiest to keep updating)
1. Create a new GitHub repository and upload everything in this folder (keep the `netlify` folder structure).
2. In Netlify, choose **Add new site → Import an existing project → GitHub** and pick the repository.
3. Leave the build settings as they are and click **Deploy**. Netlify installs `@netlify/blobs` and turns on the database automatically.

### Option B: Netlify CLI (from your computer)
1. Install Node.js, then run `npm install -g netlify-cli`.
2. In this folder, run `npm install`, then `netlify login`.
3. Run `netlify deploy --build --prod`. To replace the old ShiftSync site, link that site when the CLI asks.

## Check it works
- Post a shift on your phone, share it, and open the link on a different phone. The coworker page should load.
- Swap from the second phone, then open the original link again. It should say "This shift has been picked up!"
- If you see a yellow **"Preview mode"** bar, the database isn't running. Redeploy with Option A or B.

## How the links work
- `…/#/s/<id>`: the link coworkers get. It stops working for everyone else after one swap.
- `…/#/swap/<id>`: the summary link the coworker sends back. It shows both shifts and the manager text.
