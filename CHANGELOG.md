# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Every merge to main
publishes a `vX.Y.Z` release of the GHCR images
(`ghcr.io/rag-against-the-machine/asf-*`); see [`docs/UPGRADING.md`](docs/UPGRADING.md).

## [Unreleased]

### Added
- **Docs for several trackers and code hosts.** PROVIDERS.md explains connections, qualified
  ids and routing; PIPELINE.md says which tracker and host each step of a run talks to;
  UPGRADING.md says nothing changes on upgrade and how to add a second connection. A live-check
  log template is in `docs/runs/m12-multi-provider-live.md`.
- **GitLab group discovery.** Set `GITLAB_GROUPS` (e.g. `acme,acme/platform`) and the repo picker
  offers every project in those groups and their subgroups where the token can push, instead of
  listing each one in `GITLAB_REPOS`. `GITLAB_REPO_EXCLUDE` leaves projects out by glob (`*` within
  one path segment, `**` across them); projects named in `GITLAB_REPOS` are always kept. The list
  is cached for 5 minutes, and the connection check says plainly when a group can't be found.
- **Move a run to another repository from its run page.** While a run is waiting (queued, or at a
  gate or a question) and has no pull request, **Move to another repo** picks another connected
  repository, with an optional note and a Confirm step; the team starts again from the planner
  there. It is a card when the planner is asking, otherwise a header button, and a refusal says
  why. The run page now names its repository (with the host badge), and the event log shows
  "moved from X to Y by Z". The start page then suggests that repository for the epic's other
  tickets ("Moved here from X for an earlier ticket in this epic.").
- **Repositories grouped by code host, with host and tracker badges.** With more than one code
  host connected, every repository picker (Start, and the Planned tasks confirm panel) groups the
  repositories under each host's name and shows a `GitHub`/`GitLab` badge for the chosen one, and
  "why this repository" reasons say which host (`acme/web on GitLab`). With several trackers a
  run's page and Activity show which tracker it came from; a run's page shows the host beside its
  change request. With one of each nothing changes.
- **Planned tasks lists several trackers side by side.** With more than one tracker connected,
  a Source filter (All, or one tracker) sits before Team and is kept with the other filters, and
  each row carries a small badge (`Jira`, `GitHub`). All asks each tracker on its own, so a slow
  or failing one shows "GitHub: couldn't load: …" without emptying the others. Board, sprint and
  status controls appear when one tracker is chosen. A tracker added in Settings shows up within
  30 seconds. With one tracker the page is unchanged. `GET /api/connections` names the connected
  trackers and code hosts.
- **Pick several trackers and code hosts in Settings.** "Where do your tickets live?" and "Where
  does your code live?" now let you tick more than one (for example Jira and GitHub). Each one
  gets its own form, its own "Save and check it works" and its own token warning, and the first
  is the default ("Make default" changes it). An existing install opens with its one connection
  ticked. Saving writes `TICKET_PROVIDERS` / `SCM_PROVIDERS` along with the default.
- **Setup, credential checks and `/health` cover every tracker and code host.** With several
  connections, the setup checklist is done only when each one passes, and its reason names the
  failing ones (for example `GitHub: token rejected`). Each saved token is re-checked, and
  "Test connection" takes `?connection=`. `GET /health` now lists `tickets` and `scm` as
  `[{ connection, ok }]` instead of one kind each, and answers without waiting on a tracker.
- **Several trackers at once.** Set `TICKET_PROVIDERS` to a comma list (for example
  `jira,github`) and `/api/tickets` lists every tracker's tickets together, with each tracker's
  status in `sources`; a tracker that errors drops out and the rest still list. A run's comments
  and status moves go back to its own ticket's tracker, so a Jira ticket worked in a GitHub
  repository moves on Jira when the pull request merges. Blank keeps `TICKET_PROVIDER`.
- **Several code hosts at once.** Set `SCM_PROVIDERS` to a comma list (for example
  `gitlab,github`) and the repository list combines every host. Each run's pull or merge request,
  merge watch and team memory key use its repository's own host. A host that is down drops out
  and the rest keep working; nothing starts only when none is ready. Blank keeps `SCM_PROVIDER`.
- **Activity says how many runs finished today.** Next to "All work", a line like "3 finished today"
  counts runs that ended since your local midnight. It updates as runs end and clears at midnight.
- **Planned tasks shows how many tickets are in Up next.** Beside the title, for example
  "4 in Up next"; it updates as tickets are added, start or are removed, and is hidden when the
  queue is empty.
- **See and fix starts that were refused.** Activity has a "Couldn’t start" list above Up next with
  each ticket's reason and **Try again** / **Dismiss**; on Planned tasks such a ticket's pill reads
  "Couldn’t start" with the reason, and once the monthly budget is spent the Start panel says so,
  with a link to the spending settings.
- **The bell tells you when a queued start was refused.** If the queue can't start a ticket (over
  the monthly budget, no repository, ticket gone), a "couldn’t start" notification says why, instead
  of the ticket quietly leaving the queue.
- **The browser tab names the run.** On a run page the tab title starts with the ticket key, for
  example `PROJ-123 · Agentic Software Factory`, so open runs are easy to tell apart. Other pages
  keep the app title.
- **Activity shows how long each run took.** A new Took column reads like "13 min" or "1 h 5 min";
  a run still going reads "4 min so far" (time waiting at a gate counts) and keeps counting.
- **The run page shows how long the run took.** Next to the status, a finished run reads
  "Took 13 min" and an unfinished one "Running for 4 min", counting up as you watch.
- **Set your name without signing in.** With `AUTH_MODE=none`, **Set your name** in the sidebar
  keeps a name in this browser and sends it with every request, so gates, chat replies and dispatches
  show who did them instead of `operator`. Nothing checks it. See
  [docs/SELF_HOSTING.md](docs/SELF_HOSTING.md).
- **Copy a run's link.** A small link icon next to the ticket key, on the run page and on each
  Activity row, copies the run page's full address. It turns into a green check for a moment
  (or a crossed-out link if the browser refuses). On an Activity row it doesn't open the run. This
  is handy on a phone or in the installed app, where there is no address bar.
- **Skills can come from private repositories.** Settings → Skills now reads a private GitHub or
  GitLab folder with the token you already saved for that host (`GITHUB_TOKEN`, or `GITLAB_TOKEN`
  for the `GITLAB_BASE_URL` host). The token goes only to its own host, in a header, with redirects
  off; a link to any other host is still fetched anonymously. Skills are still fetched by the api and
  stored pinned to a commit, so workers never see the token. If the host refuses the token, the error
  says so. See [docs/PIPELINE.md](docs/PIPELINE.md#role-skills--standing-per-role-guidance).
- **The planner and implementer read Hive's briefing.** With `HIVE_URL` set, they get a
  `TEAM MEMORY (Hive)` section with what the team already settled for the ticket's repo (playbook,
  gotchas, facts, where to look, past runs, tests), and cite `[hive:<id>]`. 2 s timeout; turn it off
  with `HIVE_BRIEF=off`. See [docs/HIVE.md](docs/HIVE.md#what-the-planner-reads).
- **The planner splits library work first.** For a ticket that changes a shared library and an app
  that uses it, the planner now splits it library first: a part for the library, then one part per
  consuming repository that waits for it to merge. It checks how the consumer gets the library first.
  For a pinned, published package, the library part says how it releases (and is delivered as
  `feat`/`fix` so the version bumps), and the consumer part bumps the dependency, checks that the
  version is published, and asks instead of pointing at a branch or a local path if it isn't out
  yet. See [docs/PIPELINE.md](docs/PIPELINE.md#splits-and-hand-offs).
- **Roles can read the other repositories a ticket names.** When a ticket names other connected
  repositories (for example the `shared-ui` library an app uses), the planner, implementer and
  reviewer get a read-only copy of each one's default branch next to their own checkout, up to 3,
  and their prompt says where. A planner can now read the library's real components and types
  before it plans the split instead of guessing them. The copies are thrown away after each step,
  and a repository that can't be fetched is skipped without failing the step.
- **Any ticket can be split across repositories.** The planner now sees the connected
  repositories on every run, with its own marked, so a Jira or GitHub ticket can hand parts of
  an `asf-split` off to another repository, not only a task started from the chat. With one
  repository connected the planner is told every part stays there. Chat tasks no longer get the
  repository list appended to their body; older ones are shown and planned without the old copy.
- **The Start page preselects the repository a ticket names, and says why.** When a ticket's
  title or description names a connected repository, by its full path (also in a link or
  backticks) or by its own name (`shared-ui`), that repository is selected on the Start page,
  with a note such as "The ticket title mentions shared-ui." and any other repositories the
  ticket mentions. You still confirm before work starts. Before, a Jira ticket always started
  with the first repository selected. A chat message that names a repository now starts there too.
- **Sort Planned tasks by ticket, priority or last update.** Click a column header to sort by
  it, and click again to flip the direction. A new **Updated** column shows how long ago each
  ticket changed (hover for the exact time). Columns start in their natural direction: newest
  first, priority 1 first, ticket numbers counting up (DCP-9 before DCP-10). Tickets with no
  priority or date go last. The sort is kept with the other filters.

### Changed
- **Refusals name the field in plain words.** A bad request now says `title is required` or
  `schedule.kind must be one of daily, weekly, monthly` instead of Zod's `Invalid input: expected
  string, received undefined`. This covers ad-hoc and recurring tasks, Ollama models, skills, themes,
  splits and `MODEL_CATALOG_EXTRA`. The README no longer says to add every repository to Hive first:
  Hive learns repositories from the first run, and adding one only makes its docs and code searchable.
- **Node 26 LTS.** The images, CI and `engines` move from Node 22 to Node 26 ("Lithium"), the
  current LTS. Running ASF on the host (setup modes 2 and 3) now needs **Node ≥ 26**. Node ≥ 25 no
  longer ships corepack, so run `npm i -g corepack` before `corepack enable`; the images do this
  for you.
- **Planned tasks has a one-line description under its title, like Activity.**
- **A ticket's link tells same-named repositories on GitHub and GitLab apart.** With `acme/web` on
  both, a URL in the ticket picks the repository on that host; the bare `acme/web` no longer counts
  as naming either, so you're asked which one.

### Fixed
- **One live stream per tab, none while hidden.** The bell, the active-work panel and the page now
  share one event stream instead of opening one each, so several open tabs no longer use up the
  browser's connections and stall reloads. A hidden tab (or one being left) holds no stream; when
  it is shown again the stream reopens and the page re-reads what it missed. The api also cancels
  the registry stream when a browser leaves before it is connected.
  ([#181](https://github.com/bennybrau/agentic-software-factory/issues/181))
- **No Node-only code in the web bundle.** The finished-today count imported `isTerminal` from the
  main `@asf/shared` entry, which pulled Node-only modules (`node:fs/promises`, `node:path`,
  `node:zlib`) into the browser build. It now comes from `@asf/shared/ui`, and `pnpm lint` fails on
  any runtime import from `@asf/shared` in the web app.
- **One unreachable repository no longer takes the whole connection down.** A configured GitHub
  repository or GitLab project (or group) that was deleted, renamed, made private or is closed to
  the token (404, 410, 451, or a 403 that isn't a rate limit) is now left out, and the others keep
  working for tickets and code. The connection check, Settings (one ⚠ line per repository) and
  "Save and check it works" say which were left out and why; the repository picker leaves out a
  repository the token can't push to, and starting work there is refused with the reason. A dead
  token, a rate limit, a server error or a network error still fails the check, and if every
  repository is left out the check fails naming them.
- **A run moved to another repository starts there with a clean checkout.** Its next step used to
  carry on in the old repository's checkout; the worker now discards that checkout and sets up a
  fresh one from the new repository. Nothing is pushed or deleted on either remote.
- **A split ticket closes once every part is merged.** The parent's ticket (a GitHub issue, a Jira
  ticket) used to stay open forever; it now moves to Done with a comment listing the parts' pull requests.
- **Up next and its count update at once when tickets are added or removed from elsewhere.**
  Starting, removing, retrying or reordering a ticket in another tab, an approved split, or a
  scheduled task firing now shows on open pages straight away, without a reload.
- **Settings → Skills fits a phone screen.** The example link and each skill's source link wrap
  instead of pushing the page sideways, and **Preview** stays on screen next to the link box.
- **The bell shows a failing credential right away.** When a tracker or SCM token stops working,
  the bell updates as soon as the alert is written instead of waiting for some run to change.
- **The bell shows a refused start right away.** When the queue can't start a ticket, the bell,
  Activity's "Couldn’t start" list and the Planned tasks pill update at once instead of waiting for
  some other run to change.
- **Uploading a role's avatar twice in quick succession now always shows the new picture.**
- **A refused ticket's row on Planned tasks now reads "Couldn’t start".** This works for tracker tickets
  and for tasks added here, with the reason under it. The page also updates on its own while something
  waits to start.
- **Replacing the same theme picture twice in quick succession now always shows the new picture.**
- **A stale run's page stops counting.** A run the sweeper marked stale now reads "Ran for 7 min",
  measured to its last event, instead of "Running for …" growing forever.
- **A planner chat reply no longer reads as a rejection.** Replying to the planner at the plan gate
  shows "Asked for a change" in the gate notes instead of "Rejected by".
- **Runs on the same repository no longer fail setting up at the same time, and Retry works after
  a lost worktree.** Workers now set up a repository's shared clone one at a time (a lock beside
  it, taken over if its holder dies), so parallel tasks no longer fail on git's `config.lock`. If
  the run's branch already exists, Retry checks it out with its commits instead of failing with
  "a branch named … already exists".
- **A ticket no longer picks up another ticket's merge or pull request.** ASF found a ticket's
  change requests by looking for its key anywhere in the title or branch, so PROJ-12 also matched
  `PROJ-123: …` and `agent/PROJ-123-…`. The key now has to stand on its own, on GitLab and GitHub:
  `PROJ-12: …` and `agent/PROJ-12-…` still match, a longer key that starts with it doesn't, and
  the same goes for GitHub issue keys (`acme/web#42` vs `#420`) and ad-hoc keys.
- **Tickets queued from Planned tasks start in the right repository.** With several repositories
  connected, every ticket started with **Start all at once** or **Start one at a time** failed with
  "Choose which repository … should change", because the queue never knew which one. Now a panel
  shows the repository each ticket will start in and why (the tracker's own, or the one the ticket
  names) before anything is queued. You can change any of them or use one for all, and **Start** waits until
  every ticket has one. A queued ticket that names exactly one connected repository (or one in its
  title) starts there; when it names several, the reason lists them. With one repository connected,
  nothing changes. See [docs/PIPELINE.md](docs/PIPELINE.md#queued-tickets).
- **Planned tasks stays filtered when you come back to it.** After opening a task and going
  back, the board and status filters still showed your choices, but the list could show every
  board's tickets. On load, the page fetched all boards before your saved board was applied,
  and that slower answer arrived after the filtered one and replaced it. Tickets now load only
  once the saved board is applied, and only the newest load can update the list.
- **An agent can no longer kill the worker.** In the worker container, agents now run as their
  own user (`agent`, uid 1001) instead of the worker's (`node`), and Linux only lets a process
  signal its own user's processes. Before, an implementer stopping its own test server with a
  kill-by-name loop also matched the worker (`node apps/worker/dist/index.js`); the worker
  shut down and the run went `stale`. The agent also can't read the worker's environment any
  more. Cancel and timeout still kill the agent's whole process group. Existing worktree and
  run volumes are shared with the agent user on the first start, once. **Vertex on a Linux
  host:** give uid 1001 read access to your Google login
  (`setfacl -m u:1001:r ~/.config/gcloud/application_default_credentials.json`); it's now
  mounted at `/etc/asf/gcloud`. See
  [docs/SELF_HOSTING.md](docs/SELF_HOSTING.md#agents-run-as-their-own-user). A worker on the
  host (hybrid mode) is unchanged.
- **The agents' test database has pgvector.** `testdb` (`ASF_TEST_DB=1`) now runs
  `pgvector/pgvector:pg16` instead of `postgres:16-alpine`, so repos whose migrations run
  `create extension vector` can run their database tests. Before, every such test run
  failed at the first migration, the tester reported `Verified: no`, and the reviewer
  escalated work that was fine. Run `asf up` to pick it up (the database is scratch, so
  nothing is lost).
- **The worker image ships `pdftotext`.** `poppler-utils` is now installed next to git,
  so a target repo whose code or tests extract PDF text (`pdftotext`, `pdfinfo`) can run
  them in the tester's run instead of failing on a missing binary. Adds about 10 MB.

### Security
- **Zod 4.** `@asf/shared` moves from `zod@3.25.76` to `^4.6.6`, which fixes GHSA-mrhx-c7xc-m3w5;
  `pnpm audit --prod` is clean. What the schemas accept and fill in is unchanged (pinned by
  `zod4-contract.test.ts`). Validation messages in a 400's `reason`/`issues` use Zod 4's wording
  (e.g. "Required" now reads "Invalid input: expected string, received undefined").

### Added
- **The worker image ships Python and uv.** `python3` (Debian's 3.13) and a pinned `uv`
  (0.11.26) are installed, so Python target repos can install and run their tests
  (`uv sync`, `uv run pytest`, or plain `python3`). uv fetches another Python version on
  first use when a repo pins one. Adds about 36 MB.
- **Saved tokens are encrypted at rest** (#9). Tokens entered in Settings (`org_secret`)
  are stored as AES-256-GCM envelopes under a new registry-only `ASF_SECRET_KEY`, the
  row name bound as authenticated data. `setup.sh` generates the key; existing installs
  run `asf secret-key` once and the registry encrypts the plaintext rows at boot,
  keeping each token's saved date. `asf secret-key --rotate` rotates the key via
  `ASF_SECRET_KEY_PREVIOUS`. `asf doctor` reports plaintext / encrypted / key-mismatch,
  `asf backup` reminds you to back the key up apart from the dumps, and `asf restore`
  checks a dump's key before replacing anything. A missing or wrong key is a loud,
  specific error, never an "unset" token. The api and worker drop the key at boot so
  agents never inherit it.

## [1.0.0] - 2026-10-11

First public release, under the MIT license. Everything below shipped before the
repository went public (earlier versions were published as private v0.x images).

### Added
- Open-source release under the MIT license: `LICENSE`, `NOTICE`, `CONTRIBUTING.md`,
  `CODE_OF_CONDUCT.md`, `SECURITY.md`, issue/PR templates, CODEOWNERS and Dependabot.
- `docs/CLAUDE_USAGE.md`: which Claude credential to use under Anthropic's terms. Settings
  now recommends a Claude API key, labels a subscription as personal use, and warns (in
  Settings, `/api/setup/status` and `asf doctor`) when a subscription token serves a
  multi-operator factory (`AUTH_MODE=header`).
- Themes (M12): the agent crew gets names, pictures, lines and an accent colour.
  Two built-ins: **classic** (the default) and **hive** (The Queen, Scout,
  Builder, Guard, Inspector). Custom themes upload as a zip. Pick one in
  Settings → "How should the factory look?" or set `THEME`. See
  [`docs/THEMES.md`](docs/THEMES.md).
- The crew stage on each job page: the member with the work is lit and animated,
  handoffs fly from the orchestrator, and a caption says what is happening.
  Respects reduced motion.
- A crew strip on each "Working on now" row ("Builder is writing code").
- A theme can set the app title (`appTitle`, shown in the sidebar and browser
  tab) and the page colours (`background`, `text`; refused below 4.5:1
  contrast). The Hive is now "The Hive Mind", warm dark with cream text.

### Changed
- Every merge to main cuts a semver release. Factory commits are now
  `<type>: <KEY> <title>` and PR titles `<type>: <KEY>: <title>`, with the
  Conventional Commits type taken from a `Change-Type:` line the reviewer (else
  the planner) writes; default `fix`. The `images` workflow bumps major for
  `!`/`BREAKING CHANGE`, minor for `feat`, patch otherwise, and tags the images
  `vX.Y.Z`, `X.Y.Z`, `X.Y` and `latest` once all three are built. So the
  update check now sees new releases. Pushing a `v*` tag by hand no longer builds
  images.
- Agent avatars are now a theme's crew pictures. Migration `018_theme` copies
  existing avatars onto the classic theme.
- `pnpm lint` is clean and runs in CI.

## [0.1.0] - 2026-09-22

First tagged release. Cutting this `v0.1.0` tag publishes the GHCR service
images so a self-hosted install pulls prebuilt images instead of building.

### Added
- One-command install (M10): `scripts/setup.sh` interactive wizard (prereq
  checks → generated `.env` → `compose up` → health wait → next steps) and a
  `scripts/asf` operator CLI (`up`/`down`/`restart`/`logs`/`status`/`doctor`/
  `update`/`backup`/`restore`/`reset`/`open`).
- Prebuilt multi-arch service images published to GHCR on push to `main` and on
  `v*` tags; installs pull them via compose `image:` instead of building locally
  (`build:` stays for contributors — `asf update --from-source`).
- `ASF_VERSION` pins the image tag in `docker-compose.self-host.yml`
  (defaults to `latest`).
