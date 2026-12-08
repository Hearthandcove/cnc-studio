# Publishing CNC Studio Lite

The app is a static site — no server, no build step, no database. Any static host
works, and the folder that contains `index.html` is the site root.

> I can't create accounts or publish on your behalf: this machine has no `gh`/`git`
> and no credentials. Everything below takes a few minutes in a browser.

## Option A — GitHub Pages (free, permanent)

1. Create a free GitHub account, then **New repository** → name it `cnc-studio` → **Public** → Create.
2. In the empty repo choose **uploading an existing file**, then drag the **contents** of this
   folder (`index.html`, `kb.html`, `tour.html`, `styles.css`, `js/`, `vendor/`, `selftest.html`,
   `README.md`, `.nojekyll`) into the page and commit.
3. **Settings → Pages → Source: Deploy from a branch**, branch `main`, folder `/ (root)`, Save.
4. Wait a minute. The URL is `https://<username>.github.io/cnc-studio/`.

If you upload the folder itself rather than its contents, the URL gains a level
(`.../cnc-studio/cnc-studio/`). Uploading the contents is cleaner.

## Option B — Netlify Drop (fastest, no git)

1. Open <https://app.netlify.com/drop>.
2. Drag this whole folder onto the page.
3. You immediately get a URL like `https://calm-otter-123.netlify.app`. Sign in (free) to keep it.
4. **Site settings → Change site name** to something memorable.

## Option C — Cloudflare Pages

**Workers & Pages → Create → Pages → Upload assets**, drag the folder. Free, fast CDN,
same drag-and-drop idea.

## Short URL

Once it is online, paste the address into <https://tinyurl.com> or <https://is.gd> — both
are free and need no account. Or just keep the host's short name (Netlify/Cloudflare project
names are already short).

Caveats: shorteners can be blocked on locked-down shop networks, can expire after long
inactivity, and hide the real destination. For a workshop, a custom domain
(`cnc.yourshop.ca`) is more durable than a shortener.

## After publishing

- **Web Serial works on `https`** (and `localhost`). The browser asks for the port again on the
  new origin — that is normal.
- The **tool library and machine settings live in `localStorage`, per origin**, so they do not
  follow you from `file://`. Re-add tools once on the hosted copy.
- The app still works offline after the first load, but the first visit needs the network.
- There is no backend and no analytics: nothing is uploaded, and no job data leaves the browser.

## Before you publish

- Do **not** include customer DXF/SVG files or exported `.nc` jobs in the folder. The app itself
  contains no user data.
- Publishing makes the tool public. That is fine for a generic CAM app, but check it matches
  your shop's policy before putting it on a public URL.
