# Contributing to Maru NAS

한국어: [CONTRIBUTING.ko.md](CONTRIBUTING.ko.md)

Thank you for your interest in Maru NAS, a desktop-like web dashboard for openmediavault 8. This document explains what you need to know before opening an issue or a pull request. Design rules for each area live in `CLAUDE.md` and `.claude/rules/`; they are written in Korean, so if something there is unclear, ask in an issue.

## Scope

- Maru NAS shows status and handles simple operations. Deep configuration stays in the OMV web UI (workbench). We do not rebuild OMV screens; we link to them.
- Local network only. We do not add features or settings that assume exposure to the internet.
- All OMV 8.x releases are supported. A new RPC call must exist in the OMV 8.0 sources as well.
- Open an issue before starting a new feature so we can agree on the design first.

## Development setup

You need Go 1.27.1 or later, Node.js 22.12 or later, npm, git and make. On Debian 13 (and OMV 8, which is built on it) with none of them installed:

```sh
sudo apt update
sudo apt install git make nodejs npm
sudo apt install -t trixie-backports golang-go
```

Debian's Node.js is 20.19. It builds the project and passes the tests, but Vitest 5 (the test runner) officially supports only 22.12 and later, so prefer the release from [nodejs.org](https://nodejs.org/) if you can. On other systems, install Go from [go.dev/dl](https://go.dev/dl/) and Node.js from nodejs.org. More about the tools (for example Go 1.24 from the default Debian repository) is in [docs/en/install.md](docs/en/install.md#build-tools).

Then get the code and start the development server:

```sh
git clone https://github.com/steamb23/maru-nas.git
cd maru-nas
git submodule update --init --depth 1
npm --prefix frontend ci
make dev-fake
```

`make dev-fake` starts the backend, the Vite dev server and a fake OMV, so you can develop without touching a real OMV. Open `http://<host>:5173/` and sign in with one of the fake accounts.

| Account | Password | Role | Note |
|---|---|---|---|
| `admin` | `admin` | administrator | |
| `user` | `user` | regular user | |
| `totp` | `totp` | administrator | second factor code `123456` |

To test against a real OMV, put `MARU_OMV_URL=<your OMV address>` in `frontend/.env.local` and run `make dev`. Never commit that file.

The development backend listens on `127.0.0.1:8090` by default, the same address as an installed maru service. If maru is installed on the same machine, either install it on a Unix socket or another port (`install.sh` warns when the port is taken), or start the development server on other ports, for example `MARU_LISTEN=127.0.0.1:8190 DEV_PORT=5174 make dev-fake`.

Useful commands (run from the repository root):

| Command | What it does |
|---|---|
| `make check` | lint (`gofmt`, `go vet`, oxlint, `tsc`) and tests (`go test`, Vitest) |
| `make build` | default target (plain `make`); production build into `bin/maru`, the privileged helper `bin/maru-helper` and the installer `bin/maru-install` |
| `make types` | regenerate TypeScript from Go structs and addon manifests |

## Documentation

`README.md` keeps only the introduction, the quick start, the documentation index and pointers for contributors. User documentation lives in `docs/` and is built into a site with [Zensical](https://zensical.org/). The README comes in English (`README.md`) and Korean (`README.ko.md`), and the pages in `docs/en/` and `docs/ko/`, with the same file names in both folders. Each language is a separate site with its own navigation and search: `zensical.toml` builds `docs/en/` into `en/`, and `zensical.ko.toml` builds `docs/ko/` into `ko/`. The site root (`docs/index.html`) opens one of them depending on the browser language. The site at <https://steamb23.github.io/Maru-NAS/> is published from the `stable` branch, so a documentation change in `main` shows up there with the next release, unless the maintainer publishes `main` earlier by running the Documentation workflow manually.

- Change the English and the Korean page together. If you do not write Korean, change only the English page and say so in the pull request; the maintainer updates the Korean page before merging.
- Pages must stay readable on GitHub without building the site. Use only Markdown that GitHub renders: GitHub alerts (`> [!NOTE]`, `> [!TIP]`, `> [!WARNING]`) are fine, Zensical-only syntax (`!!!` admonitions, `===` tabs, attribute lists) is not.
- Indent nested lists, and code blocks inside lists, by four spaces. GitHub accepts two, but the site's Markdown engine needs four.
- Do not put `|` in a table cell, even inside code.
- Link pages with relative `.md` paths and their heading anchors, within the same language folder (`configuration.md#opening-the-omv-workbench` in `docs/en/`, `configuration.md#omv-워크벤치-열기` in `docs/ko/`). Link files outside `docs/` with absolute GitHub URLs. Do not repeat the same heading within a page, or its anchor will differ between GitHub and the site.
- User pages describe what users do, the conditions and limits, and the risks. Internal details belong in the design notes under `.claude/`.
- If you add or change an installer option or a flag, update the tables in `install-options.md` (a test checks it) and `configuration.md`, in both `docs/en/` and `docs/ko/`.
- If you add a page, add it to the navigation of both `zensical.toml` and `zensical.ko.toml`.

To preview and check the site, install the pinned Zensical version with pipx or in a virtual environment (Debian and Ubuntu refuse a system-wide `pip install`):

```sh
python3 -m venv .venv
.venv/bin/pip install zensical==0.0.71
.venv/bin/zensical serve                                   # English preview at http://localhost:8000/
.venv/bin/zensical serve -f zensical.ko.toml -a localhost:8001  # Korean preview at http://localhost:8001/
# the checks CI runs; they fail on broken links and anchors
.venv/bin/zensical build --strict
.venv/bin/zensical build --strict -f zensical.ko.toml
```

## Branches and pull requests

- Work on a branch from `main` named `<type>/<short-description>`, lowercase with hyphens. Types: `feat` (new feature or app), `fix` (bug fix), `docs`, `i18n` (translations), `chore` (build, CI, cleanup), `refactor` (no behavior change).
- Fork the repository and open a pull request against `main`. One change per pull request.
- Pull requests are rebased onto `main` without merge commits. Force-pushing your own pull request branch is fine.
- CI runs `make check` and `make build`, and builds both documentation sites with `zensical build --strict`, on every pull request. All must pass. Run `make check` locally before pushing, and the documentation builds too if you changed `docs/`, `zensical.toml` or `zensical.ko.toml`.
- `main` is the development branch. Every version is tagged `v<version>`, and the `stable` branch points at the latest release. Versions leading up to a release carry `-alpha.N` (for example `0.11.0-alpha.1`) and never go to `stable`. Not every tagged version is released to `stable`.

## Commit messages and language

- Write commit messages and pull request descriptions in English or Korean. Other languages are accepted, but one of those two helps review.
- The maintainer writes commits and code comments in Korean, so you will see Korean throughout the history and the code. You may write your own comments in English or Korean.
- The first line of a commit message says what changed and why, in one sentence.

## Code rules

- The backend uses the Go standard library, plus `golang.org/x/crypto/ssh` and `github.com/coder/websocket` for the web terminal only. The privileged helper links neither. The installer (`installer/`, a separate Go module run by `install.sh`) uses `charm.land/huh/v2` for its terminal UI; that dependency lives only in `installer/go.mod`, and the installer uses nothing from the backend except `backend/config`. The frontend is TypeScript, Vite, React and Zustand, plus xterm.js for the web terminal, uqr for the authenticator-app QR code, and CodeMirror 6 for the compose file editor in Container Manager.
- Before adding a dependency, explain in the pull request why it is needed and what the alternatives were.
- If you change a struct under `backend/internal/api`, an addon manifest or the addon package manifest format, run `make types` and commit the generated files (`frontend/src/api/types.gen.ts`, `frontend/src/addons/manifests.gen.ts`, `sdk/js/schema/manifest.schema.json`). Tests check that they are up to date.
- Identifiers, log messages and error messages stay in English.
- Every string shown on screen, including `aria-label` and `title`, goes through `t()` and gets a key in both `en.json` and `ko.json`. If you do not write Korean, put the English text into `ko.json` under the same key and say so in the pull request; the maintainer translates it before merging.

## Privileges and security

Maru NAS runs as an unprivileged system user and must stay that way.

- The service process never escalates privileges. Information and changes that need root go through the OMV RPC API, using the signed-in user's own OMV session.
- Do not add code that calls `omv-rpc`, connects to the OMV engine socket or reads the Docker or Podman socket directly. We do not accept pull requests that add the service user to the `docker` or `openmediavault-engined` group.
- Privileged work that OMV RPC cannot do (a user's own files, root operations) goes only through the privileged helper (`backend/cmd/maru-helper`), as typed operations from its fixed list. There is no generic command execution. Adding a root operation must be discussed in an issue first.
- The backend runs an external program only for a built-in addon that declares it in `requires.tools` (the `knownTools` table in `backend/internal/addons/tools.go`, currently the Tailscale CLI): from a fixed path, root-owned, without a shell, with fixed arguments, and read-only commands only. Changes go through the privileged helper. Do not make the service user an operator of such a tool (for example `tailscale set --operator`).
- Never put passwords, OMV session IDs or tokens in logs, test fixtures or commits. Authenticator-app secrets and recovery codes of the security hardening mode count as secrets too.
- Test fixtures (`testdata/` and the like) contain synthetic data only. Replace disk serials, MAC and IP addresses, host names and user names with fake values.
- Personal environment details (domains, IP addresses) belong in `*.local.md` files, which are ignored by git. Do not hardcode them in committed files.

## Addon packages and the SDK

- Built-in addons (`backend/internal/addons/<id>/`, `frontend/src/addons/<id>/`) are status and operation features built together with the dashboard. Features meant to be distributed separately, outside this repository, should be addon packages ([Addon development](docs/en/addon-dev.md)).
- `sdk/` (the SDK runtime, types, schema, CLI and examples) is MIT licensed. By contributing to `sdk/`, you agree to provide your contribution under the MIT license. Do not copy the dashboard's GPL code (`frontend/src`, `backend`) into `sdk/`.
- `sdk/js` has no dependencies and uses only Node built-in modules and browser APIs. `make check` checks it with the frontend tools.
- Please discuss in an issue first before shrinking the table of OMV methods not allowed for addon packages (`backend/internal/addons/packagerpc.go`) or widening the sandbox or CSP of package frames.
- If you change the package format or its checks, update the shared test vectors (`sdk/testdata/manifests/`) and the packed fixture (`sdk/testdata/packed/`) too.

## Translations

Translations are the easiest way to contribute.

- Catalogs are in `frontend/src/i18n/locales/<language>.json`. `en` and `ko` are maintained by the maintainer and are always complete; every other language may be partially translated, and missing keys fall back to English.
- Translate from `en.json`. Do not translate product and technology names (OpenMediaVault, OMV, SMART, SSH, SMB/CIFS, NFS, systemd, Go), paths, commands, units or example domains.
- Plural forms use the i18next v4 suffixes (`key_one`, `key_other` and so on). The set of categories depends on the language. If you translate a plural key, include every category your language uses.
- Terminology and tone per language are listed in the "번역 기준" table of `.claude/rules/i18n.md`.
- Check your work with the catalog tests:

  ```sh
  cd frontend && npx vitest run src/i18n
  ```

- To add a language, create `locales/<code>.json` (BCP 47 tag, for example `pt-PT` or `zh-Hant`) and add it to `SUPPORTED_LANGUAGES` in `frontend/src/i18n/languages.ts`.
- Keep JSON escapes such as the soft hyphen as escapes in the file. Do not paste the invisible character itself; the catalog test reports such characters with their line number.

## Icons and third-party assets

- Icons come from the Colloid theme only and are referenced by freedesktop name through `getIcon(name)`. Do not add other icon themes or inline icon paths.
- A third-party asset (for example a brand logo) is accepted only when its license is compatible with GPL-3.0. Put the unmodified original under `vendor/icons/<source>/` with a `LICENSE` or `NOTICE` file, add a section to `vendor/icons/README.md` and a source table under `frontend/src/icons/sources/`. Details are in `.claude/rules/icons.md`.

## License

Maru NAS is licensed under the GNU General Public License v3.0 (see `LICENSE`). By contributing, you agree that your contribution is licensed under the same terms. `sdk/` is MIT licensed (`sdk/LICENSE`).
