# Edge Add-ons and Firefox: publishing the extension

The texts to paste are in [listing.md](listing.md). The Chrome Web Store has its own page: [../CHROME_WEB_STORE.md](../CHROME_WEB_STORE.md).

The first submission in each store is made by hand, by the owner, in the store's dashboard. After that the
`extension-store` workflow sends every new version by itself (when the version in
`apps/browser-extension/manifest.json` changes on `main`). Without a store's secrets its job does nothing and stays green.

## Edge Add-ons

1. Register once at Partner Center (free, with a Microsoft account): https://partner.microsoft.com/dashboard/microsoftedge/
2. Make the zip (the Chrome one): in KesherAI, Settings › Browser › download the Chrome zip.
3. **Create new extension**, upload the zip, paste the texts from listing.md, add the screenshots from this folder, submit.
4. After it is published: Partner Center › **Publish API** › create the API credentials.
5. GitHub › Settings › Secrets and variables › Actions, three repository secrets: `EDGE_PRODUCT_ID` (the product's GUID,
   on its overview page), `EDGE_CLIENT_ID`, `EDGE_API_KEY`. The API key expires: when the job answers 401, make a new one.

## Firefox (addons.mozilla.org, listed)

1. **Before the first submission:** the add-on id cannot change later. The Firefox zip is packed with
   `kesherai@deadchu-r.github.io` (`packExtension` in packages/core/src/routes/browser.ts) while `manifest.json` says
   `kesherai@kesherai.app`. Decide which one, and keep `FIREFOX_ID` in scripts/store-publish.mjs the same.
2. Make the zip: Settings › Browser › download the Firefox zip.
3. https://addons.mozilla.org/developers/ › **Submit a new add-on** › **On this site** (listed), upload, paste the texts.
   The code is plain files (not minified or bundled), so no source upload is asked for.
4. Developer Hub › **Manage API keys**, then two repository secrets: `AMO_JWT_ISSUER`, `AMO_JWT_SECRET`.

A version number can be sent to a store only once.
