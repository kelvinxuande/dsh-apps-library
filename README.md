<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/brand/readme-header@2x.png">
    <source media="(prefers-color-scheme: light)" srcset=".github/brand/readme-header-light@2x.png">
    <img src=".github/brand/readme-header@2x.png" width="100%" alt="dsh-apps: Not everything should be AI, every time.">
  </picture>
</p>

# dsh-apps-library

**Apps and connectors Apps Agent built once, kept as code you own and reused instead of rebuilt. The agent that builds a bundle never approves it: host code installs it only after its trial passes, and your commit accepts it.**

Every bundle here was built by **Apps Agent**, the builder mode of [dsh-apps](https://github.com/kelvinxuande/dsh-apps) for DeepSeek Harness (dsh). Its entry says how it was tried. Nobody wrote a bundle by hand. A maintainer edits an entry only to set it back to `proposed`, with a line that says why, removing any evidence the entry does not bear out ([the rules](https://github.com/kelvinxuande/dsh-apps/blob/main/docs/development.md#rules)).

For how the library fits with dsh and dsh-apps, see [the diagram in dsh-apps](https://github.com/kelvinxuande/dsh-apps#readme).

Apps Agent builds into this folder, installs from it, and looks here first when a new request comes in. It never commits, and only a committed, unchanged `proven` bundle is installed with no new trial.

This is the author's own library. To have one of your own, start an empty git repository with the three folders under [*Layout*](#layout) and point Apps Agent at it ([*Setting it up on a machine*](#setting-it-up-on-a-machine)): Apps Agent fills it as it builds.

## What is here

Each shelf (`connectors/`, `apps/`, `plugins/`) holds one folder for each bundle, with its entry beside it: open the entry to see what the bundle does, what it needs and its status. Apps Agent's `apps_library` reads the entries; `index.json`, when there is one, is written from them ([*Installing from Discover*](#installing-from-discover)).

A `proven` entry is taken without a trial only on a machine whose own run record bears it out, and run records are not kept here, so on any other machine Apps Agent trials each bundle before it installs it, whatever its status.

- **`proven`**: a trial passed, and the same trial failed on the broken twin, a copy broken on purpose. The entry's `evidence` names both. Only a `proven` bundle passes the install gate with no new trial. A connector's `proven_against` says what answered that trial: `real`, the service itself, or `stand-in`, a local server in its place. A connector proven against a stand-in is still `proven`, since its trial and its twin passed and failed as they must, but the service itself was not called: trial it with your own key before relying on it.
- **`proposed`**: tried without the twin, changed since its trial, or only planned. Apps Agent trials it before installing it.
- **`stale`**: proven on a dsh version outside the range now running.
- **`retired`**: wrong or replaced; its entry says why and what replaces it.

A fingerprint is taken of the exact folder that was tried, so any change to it voids the proof.

The sessions and trial numbers in an entry point at run records on the machine that ran them: take them on trust, or run the trial in the entry's *Prove it* section.

Each bundle names the dsh it needs in its `engines.dsh`: the version Apps Agent built it on, up to the next minor release. Each needs Node 22.19 or later. `node --test "test/**/*.test.mjs"` in a bundle's folder runs its tests, as `.github/workflows/test.yml` does on every push, on Node 24, the version the Harness runs plugins on; they need no key.

## Layout

| Shelf | One folder per | Its entry |
|---|---|---|
| `connectors/<name>/` | Outside system (HubSpot, WhatsApp, a model) | `connectors/<name>.md` |
| `apps/<name>/` | App built for end users | `apps/<name>.md` |
| `plugins/<name>/` | Single plugin | `plugins/<name>.md` |

An empty shelf is kept by its `.gitkeep`.

- A bundle is a dsh plugin package. Its version is the `version` in its `package.json`, raised with every change after its first commit.
- Its entry lies beside the folder, never inside it: a file inside would change the folder's fingerprint, and with it the proof. It says when to use the bundle, what it needs, and which trial proved it (`status`, `evidence`, the `dsh` versions it was checked on). The format is in Apps Agent's playbook, [`entry-format.md`](https://github.com/kelvinxuande/dsh-apps/blob/main/plugins/apps/playbook/apps-playbook/entry-format.md).
- A stand-in, the small local server a trial uses in place of the real service, also lies beside the folder, as `<name>.stand-in.mjs`. It is never part of the bundle, so it does not ship.
- Each bundle carries its own test samples, so a sample used by several bundles is repeated. What changed in a version is in the bundle's entry; there is no changelog.

## Setting it up on a machine

Clone it and, in the clone's folder, install each bundle's dependencies, then make it the library Apps Agent uses:

```sh
for d in */*/; do [ -f "$d/package.json" ] && (cd "$d" && npm ci); done
mkdir -p ~/.dsh/dsh-apps && ln -s "$PWD" ~/.dsh/dsh-apps/library
```

Without the first line a bundle installs and then does not load: `node_modules/` is not kept here.

The link puts the clone where Apps Agent looks last; a setting or an environment variable can name another folder ([where Apps Agent looks](https://github.com/kelvinxuande/dsh-apps/blob/main/plugins/apps/docs/reference.md#the-bundle-library)). With no library folder, Apps Agent builds in the session's working directory and reuses nothing. Reuse with no new trial, and the check for updates, also need the folder to be a git repository.

## Installing from Discover

`index.json` lists the library's `proven`, committed and pushed bundles in dsh's plugin index format, each at the commit its proof was made on. It is written by `npm run library:index` in dsh-apps (`plugins/apps`) and committed like everything else here. To install from it without cloning: in DeepSeek Harness, open **Plugins**, switch on **Custom plugin indexes** under **Experimental plugins**, and add the library as a source under **Discover**. On dsh 0.2 a source is a plain web address, so it must be the file's raw address in a public repository; from dsh 0.3 the repository address works too, a private one included for anyone whose git can reach it. An index is its owner's word, not dsh's: the entry of each bundle says how it was proven.

## Not kept here

`node_modules/`, broken twins (`*-twin/`), a stand-in's log and process id file, run records and sessions.

There is no Dependabot configuration either: a bundle's lockfile is part of its fingerprint, so an update to it voids the bundle's proof. A bundle's dependencies move when Apps Agent changes the bundle and trials it again.

## Contributions

See [CONTRIBUTING.md](CONTRIBUTING.md): pull requests from outside are not accepted here, and issues go to dsh-apps. For a security problem, see [SECURITY.md](SECURITY.md).

## Names

The services a connector reaches are their owners'; this project is not affiliated with or endorsed by any of them, and DeepSeek Harness is a separate project under its own license. Each connector is written from its service's public documentation. Using one sends your request to that service under its terms, and under your own key where it needs one; its entry names what it sends.

## License

[Apache License 2.0](LICENSE). The icons' glyphs are from the Lucide set, under its own license ([`NOTICE`](NOTICE), [`LICENSE-Lucide`](LICENSE-Lucide)).
