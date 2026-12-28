# Jobs

Jobs reads recruiter mail, drafts the replies, collects Roles from job boards and pools pay data into market figures. Spec: `specs/001-jobs/`. Stack (ADR-0001): TanStack Start on Bun, Drizzle on the shared Postgres, Authentik sign-in through app-side OIDC, realtime over LISTEN/NOTIFY and SSE. [AGENTS.md](AGENTS.md) has the code conventions; its "Test locally first" lists the checks to run before a push.

## Requirements

Bun 1.4.3 or newer (`packageManager` in `package.json`). On the devvm `~/.bun/bin/bun` is 1.3.11 and first on PATH, so run `/usr/local/bin/bun` or put `/usr/local/bin` first: `bun run` uses the first `bun` on PATH, and the server and `rename` refuse an older one.

## Run locally

With a reachable Postgres (for example `docker run -e POSTGRES_PASSWORD=dev -p 127.0.0.1:5433:5432 postgres:18`):

```sh
bun install
export DATABASE_URL=postgres://postgres:dev@127.0.0.1:5433/postgres
bun run build && bun run migrate          # applies drizzle/ to that database
DEV_USER=me PORT=3100 bun run dev         # http://127.0.0.1:3100, signed in as "me"
```

`DEV_USER` replaces sign-in only when `NODE_ENV` is `development` or `test` and no OIDC client is set; `bun run dev` sets `development`.

Tests: `TEST_DATABASE_URL=<admin url> bun run test` (each test makes and drops its own database, a copy of a migrated template `jobs_tpl_<hash of drizzle/>` that stays on that server, older templates too, until `devpg stop` removes the server), then `bun run test:e2e`. Install Playwright's browser once with `bunx playwright install chromium-headless-shell`; on `ENOSPC` run it with `TMPDIR=/dev/shm`.

## Places data

Target locations and Role matching use Places from [GeoNames](https://www.geonames.org/), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/): every city over 15,000 people (cities15000), every country (countryInfo) and their alternate names. The app makes no call to GeoNames; migration `drizzle/0010_places_data.sql` holds the data. To refresh it, download `cities15000.zip`, `countryInfo.txt`, `admin1CodesASCII.txt` and `alternateNamesV2.zip` from https://download.geonames.org/export/dump/ into an empty folder outside the repo, unzip them, run `bun scripts/places/generate.ts <that folder> drizzle/<next>_places_refresh.sql` after `bunx drizzle-kit generate --custom --name places_refresh`, and add `delete from places;` and `update roles set place_ids = null;` lines at its top, so the `roles.match-places` backfill matches every Role again. `scripts/places/coverage.ts` reports how many Roles a location list matches.

## Deploy

On Cloud, every push to `master` builds and deploys, with no infra steps (AGENTS.md, "On Cloud"). On the homelab cluster, follow [docs/new-app.md](docs/new-app.md).

The app started from `viktor/app-template`, generated from `template/` in [viktor/app-stack](https://forgejo.viktorbarzin.me/viktor/app-stack). `bunfig.toml` points the `@viktorbarzin` scope at Forgejo's npm registry.
