# bloop

Open your own file on a shared screen, approved from your phone. The screen shows a code, your phone scans it, you pick your files and tap Open on Screen, and the screen gets a short-lived link to each, which dies when the session ends.

Runs on Cloudflare Workers (static assets, Durable Objects, D1, R2). Everything works locally with no Cloudflare account.

## Quickstart

Prerequisites: Node 24 or newer (`.nvmrc` pins the CI version) and npm.

```sh
npm ci
cp .dev.vars.example .dev.vars   # fake local secrets
npm run dev                      # http://127.0.0.1:8787
npm run gate                     # format, build, typecheck, tests, html-validate, size budgets
```

| command | does |
|---|---|
| `npm run dev` | applies `migrations/` to the local D1 (`predev`), then `wrangler dev` on 127.0.0.1:8787, state in `.wrangler/state` |
| `npm run typecheck` | `tsc` for the Worker, for tests and tools, and for the browser JS (JSDoc, `checkJs`) |
| `npm run lint` / `npm run format` | Biome check / check and fix |
| `npm test` | builds, then the Vitest suite: the Worker in workerd (`@cloudflare/vitest-plugin`), time moved with fake `Date`; `TEST_TIMING=1` relaxes limits for tests only and is refused off localhost |

## Try the demo locally

The demo needs no account and runs on the sample deck. With `npm run dev` running, open `http://127.0.0.1:8787/about` and click Live Demo, which opens `/s?mode=demo`: a demo screen with a live code. Scan it with a phone on the same network and tap Open on Screen, or click Approve Here, and the screen shows the sample deck's slides in the page. `DEMO_ENABLED=false` in `wrangler.jsonc` (or `--var DEMO_ENABLED:false`) turns every demo route off, and the demo screen then says it cannot start.

## Where things live

| thing | place |
|---|---|
| pages | `public/*.html`, their CSS in `public/css/`, their scripts in `public/js/` (the Screen `screen*.js` and `viewer*.js`, the phone `phone/`) |
| legal pages, articles, nav and footer links | `content/` (`npm run build` turns them into pages) |
| the Worker: routes, rules, spend limits | `src/worker/` (`routes/`, `machine/`, `spend/`) |
| database schema | `migrations/` |
| file conversion | `container/` |
| settings per deploy | `wrangler.jsonc` |

`npm run facts` lists settings, error codes, routes and tables as the code has them.

## How to change things

- **A limit:** what a phone without an account may send is in `src/worker/spend/guest-limits.ts`; daily and monthly caps, with the reason for each number, are in `src/worker/spend/caps.ts`; Library and timing settings are `vars` in `wrangler.jsonc`.
- **A screen:** the page is in `public/`, its styles in `public/css/base.css` (shared) and the page's own file, its behavior in `public/js/`.
- **A text:** words the app shows are in `public/js/core/copy-*.js`, then the page's HTML; refusals in `public/js/shared/errors*.js`; emails in `src/worker/auth/templates.ts`; legal pages and articles in `content/`. Write numbers in `content/` as `{{facts}}`, read from the settings (`tools/build-pages-facts.mjs`).

## Release and go back

Set `releaseDay` in `content/site.json` when the legal pages change, run `npm run gate`, and push to `main`: CI tests, deploys and checks the live site. To go back, revert the commit and push, or run `npx wrangler rollback`. Migrations only add before they remove, so the version before still runs; Cloudflare refuses a rollback across a new Durable Object class.

## How it works and how it is secured

- [How bloop works](https://bloop.here/articles/how-bloop-works)
- [Threat model for IT teams](https://bloop.here/articles/threat-model-for-it-teams)
- [Security](https://bloop.here/security)

## License

[MIT](LICENSE). Third-party: Inter (OFL, [public/fonts/inter-90ef5e81.LICENSE.txt](public/fonts/inter-90ef5e81.LICENSE.txt)), the Lucide icons (ISC, [public/js/core/Lucide.LICENSE.txt](public/js/core/Lucide.LICENSE.txt)) and the word list that nicknames are checked against (MIT, [src/worker/do/blocked-words.LICENSE.txt](src/worker/do/blocked-words.LICENSE.txt)).
