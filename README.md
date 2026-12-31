<div align="center">
  <img src="./resources/icon.png" height="128"/>
  <samp>
    <h1>GING</h1>
    <h3>A visual Git extension focused on Git sidebar integration and multi-repository workflows</h3>
  </samp>
</div>

> Independent MIT-licensed fork lineage. Not affiliated with, endorsed by, or maintained by the
> original Git Graph project, (neo) Git Graph, or Microsoft. See
> [Fork lineage and attribution](#fork-lineage-and-attribution).

[![](https://img.shields.io/github/license/0Miles/vscode-ging-git-view)](https://github.com/0Miles/vscode-ging-git-view?tab=MIT-1-ov-file)
[![GitHub release](https://img.shields.io/github/v/release/0Miles/vscode-ging-git-view)](https://github.com/0Miles/vscode-ging-git-view/releases)

## What GING is

GING is a Source Control extension for Visual Studio Code. Its focus is bringing the Git history
workflow into the **native Source Control sidebar** — including dedicated **Branches**,
**Remotes** and **Stashes** side views — so you can inspect history and manage branches, remotes and
stashes without leaving the sidebar, with first-class support for **workspaces that contain many
repositories**.

It also includes a commit-graph webview for visualizing history, but the design direction is
deliberately sidebar- and multi-repo-first, rather than centered on a single dedicated graph panel.

## Why this fork exists

This project is maintained as a separate fork rather than a direct pull request to `(neo) Git Graph`
because the changes are not limited to isolated fixes. The product direction differs in its VS Code
integration model.

Git Graph-style extensions are primarily centered around operations inside a dedicated Webview
Panel. This extension focuses on exposing part of the Git history workflow through the VS Code Git
sidebar view and integrating with the native Git sidebar repository view, especially for
multi-repository workflows:

- **Sidebar-first.** Branches, Remotes and Stashes live as side views in the Source Control
  container; history follows the repository selected in the Source Control view.
- **Multi-repository workflows.** Designed for workspaces with several repositories, with per-repo
  selection and grouping.
- **Localized UI.** English, Simplified Chinese, and Traditional Chinese.
- **Devcontainer / remote ready.** Works in remote and container environments.

This is a difference in product integration direction, not a criticism of the upstream project or
its maintenance. Keeping this work in a separate fork makes the product direction, compatibility
tradeoffs, and release process clearer.

## Features

- **Branches view**: A sidebar view with search, multi-select, remote/local grouping, and independent filters for inactive and already-merged branches
- **Merged-branch marking**: Branches already merged into the repo's default branch are badged in the sidebar and dimmed in the graph, so you can see what is safe to delete (ancestry only — squash and rebase merges are not detected)
- **Remotes view**: Add, edit, rename, and remove remotes from the sidebar
- **Stashes view**: Every stash in the repository. Expand a stash to list its files and open their diffs; apply, pop, drop, rename, or copy its name from the context menu
- **Source Control integration**: History follows the repository selected in the Source Control view
- **Multi-repo**: Work with multiple repositories in one workspace
- **Graph view**: See branches, tags, stashes, and uncommitted changes in one graph
- **Commit details**: Click a commit to see message, files, and diffs
- **Branch actions**: Create, checkout, rename, delete, merge, rebase, and push
- **Move a branch by dragging**: Drag a local branch's label onto another commit to point the branch there, after a confirmation (`git branch -f`). Dropping the checked-out branch opens the Reset dialog for that commit instead
- **Tag actions**: Create, delete, and push tags
- **Commit actions**: Checkout, cherry-pick, revert, and reset
- **Rebase**: The dialog lists the commits git will actually replay and lets you untick any of them, with the command that will run printed above the list
- **Rebase a range**: CTRL/CMD-click two commits to bound a range, and the rebase entry on a third commit — or on a branch — replays that range onto it instead of the whole branch (`git rebase --onto`)
- **Pull requests**: Open a pre-filled "create pull request" page for a branch on GitHub, GitLab, Bitbucket, Gitea/Forgejo, or a self-hosted host you configure
- **Avatar support**: Optional avatars from GitHub, GitLab, or Gravatar
- **Devcontainer ready**: Works in remote and container environments

## Configuration

All settings live under the `ging-git-view.*` prefix. The easiest way to configure the extension is
the Settings UI — open Settings and search for **GING**.

The gear on the graph's toolbar slides out **Repository Settings**, which overrides the settings that decide
what the graph loads — first parent only, reflog commits, stashes, tag-only commits, remote branches and
remote HEADs — for the current repository alone, next to its commit order, its name, and the Branches
view's inactive and merged filters. Each change applies as you make it. The pencil beside **Author**
overrides the name and email you commit with in this repository, and those of the committer if they
differ, and goes back to your global ones.

The graph draws a stash only once it has loaded the commits the stash belongs among. The **Stashes**
view lists every stash whatever the graph has loaded, and the stashes setting above does not affect
it.

A few commonly adjusted settings:

| Setting                                    | Default       | Description                                      |
| ------------------------------------------ | ------------- | ------------------------------------------------ |
| `ging-git-view.history.fetchAvatars`       | `false`       | Fetch avatars (sends email to external services) |
| `ging-git-view.dates.format`               | `Date & Time` | Date format shown in the date column             |
| `ging-git-view.dates.type`                 | `Author Date` | `Author Date` or `Commit Date`                   |
| `ging-git-view.graph.edgeStyle`            | `rounded`     | `rounded` or `angular`                           |
| `ging-git-view.history.initialCommitCount` | `300`         | Commits to load on open                          |
| `ging-git-view.history.loadMoreOnScroll`   | `true`        | Load the next page on scrolling to the bottom    |
| `ging-git-view.repoSearchDepth`            | `0`           | Folder depth for repository search               |
| `ging-git-view.statusBarButton`            | `true`        | Show the status bar button                       |
| `ging-git-view.pullRequests.providers`     | `[]`          | Which host serves pull requests for which forge  |

See `contributes.configuration` in `package.json` for the full list of settings.

### Pull request providers

"Create Pull Request" opens the forge's own page with the branch pre-filled. `github.com`,
`gitlab.com`, `bitbucket.org`, `gitea.com` and `codeberg.org` work with no configuration.
For a self-hosted host, map it to the forge running there — one entry, no URL to write:

```jsonc
"ging-git-view.pullRequests.providers": [
  { "host": "git.example.com", "type": "gitea" },
  { "host": "gitlab.internal", "type": "gitlab" }
]
```

`type` is one of `github`, `gitlab`, `bitbucket`, `gitea` (also Forgejo), or `custom`. A `custom`
entry spells the URL out itself, with `{scheme}`, `{host}`, `{path}`, `{owner}`, `{repo}` and
`{branch}` placeholders — and it must contain `{branch}`, or the entry is ignored:

```jsonc
{
  "host": "git.example.com",
  "type": "custom",
  "urlTemplate": "https://review.example.com/{owner}/{repo}/pr?from={branch}"
}
```

An entry replaces the built-in mapping for the same host. Rather than editing the list by hand, run
**Manage Pull Request Providers...** — from the Remotes view's title `...` menu, or from the Command
Palette. It lists the built-in and configured hosts, writes to the settings scope it names, and can
open the setting afterwards. Attempting to create a pull request on an unconfigured host offers the
same command, with that host already filled in.

## Installation

### VS Code extension

- [GitHub Releases](https://github.com/0Miles/vscode-ging-git-view/releases) (`.vsix` manual install)

### Desktop app

Download the installer for your platform from the
[latest release](https://github.com/0Miles/vscode-ging-git-view/releases/latest).

| Platform              | File                           | Updates                                      |
| --------------------- | ------------------------------ | -------------------------------------------- |
| Windows (x64)         | `GING-Setup-<version>-x64.exe` | Updates itself                               |
| macOS (Apple silicon) | `GING-<version>-arm64.dmg`     | Tells you of a new version; you download it  |
| macOS (Intel)         | `GING-<version>-x64.dmg`       | Tells you of a new version; you download it  |
| Linux (x64)           | `GING-<version>.AppImage`      | Updates itself                               |
| Linux (x64, Debian)   | `ging_<version>_amd64.deb`     | Download new versions from the releases page |

The installers are not signed, so the first launch needs one extra step:

- **macOS.** Open the DMG and drag GING to Applications. The first time you open it, macOS says it
  cannot verify GING and does not open it: choose **Done** (not Move to Trash), then go to
  **System Settings › Privacy & Security**, find "GING.app was blocked" near the bottom and choose
  **Open Anyway**. Do this again after installing each new version.

  If you would rather skip that step, you can clear the download's quarantine flag yourself in
  Terminal. This tells macOS not to check this copy of GING, so only do it for a DMG you downloaded
  from the releases page above:

  ```bash
  xattr -dr com.apple.quarantine /Applications/GING.app
  ```

- **Windows.** If SmartScreen says "Windows protected your PC", choose **More info › Run anyway**.
- **Linux.** Make the AppImage executable (`chmod +x GING-<version>.AppImage`) before running it.
  Install the `.deb` with `sudo apt install ./ging_<version>_amd64.deb`.

**Help › Check for Updates...** (on macOS, **GING › Check for Updates...**) looks for a new version
now.

#### Installing from a clone (for developers)

Building GING yourself avoids the unsigned installers' extra steps: a `GING.app` built on your Mac
is not quarantined, so macOS opens it without the trip to Privacy & Security, now and after every
update. It works the same way on Windows and Linux, and lets you follow `main` between releases.
You need Git and [bun](https://bun.sh) 1.4.4 or later.

```bash
git clone https://github.com/0Miles/vscode-ging-git-view.git ging
```

```bash
cd ging && bun run desktop:install --channel release
```

This builds the checked-out source and installs it, replacing the copy installed before:

| Platform | Installed at                          | `ging` command                                                                          |
| -------- | ------------------------------------- | --------------------------------------------------------------------------------------- |
| macOS    | `/Applications/GING.app`              | **GING › Install 'ging' Command in PATH** (linked for you if `/usr/local/bin` is yours) |
| Windows  | `%LOCALAPPDATA%\Programs\GING-source` | Added to your `PATH`; a Start menu shortcut too                                         |
| Linux    | `~/.local/share/ging-source`          | Linked at `~/.local/bin/ging`; a desktop entry too                                      |

`GING_INSTALL_DIR` puts it elsewhere (on macOS, the folder `GING.app` goes in). Quit GING before
installing.

The copy updates itself from the clone, as the released ones do from the releases page: it looks a
minute after it starts and once a day, and **Check for Updates...** looks now. A newer version is
built in the clone in the background; once it is built, choose **Restart Now**, or **Later** to
install it when GING quits. What it follows is the clone's channel:

- `release` — the newest `vX.Y.Z` tag.
- `main` (the default) — the newest commit on `main`.

Change it with `--channel` on `bun run desktop:install` or `bun run desktop:update`, or with
`git config ging.updateChannel main|release` in the clone. GING moves the clone itself (a fast-forward
of `main`, or a checkout of the tag), so it updates only while the clone has no uncommitted changes;
keep a separate clone for your own work. `bun run desktop:update` does the same from a terminal.

On Linux systems that restrict unprivileged user namespaces (Ubuntu 24.04 and later), the install
prints the one `sudo` command Electron's sandbox needs; updates keep it while Electron is unchanged.

#### The `ging` command

`ging [path]` opens the repository at `path`, or the one the terminal is in, in GING. The Windows
installer and the `.deb` put it on your `PATH`; on macOS, choose **GING › Install 'ging' Command in
PATH**, which links it at `/usr/local/bin/ging` (asking for an administrator's password where that
folder is not yours to write to).

## Fork lineage and attribution

This project is an independent MIT-licensed fork lineage based on `(neo) Git Graph`, which is a
clean MIT fork of the original `Git Graph`. Its code lineage is, in order:

1. [Git Graph](https://github.com/mhutchie/vscode-git-graph) by Michael Hutchison — the original
   project. Everything up to and including
   [commit 4af8583](https://github.com/mhutchie/vscode-git-graph/commit/4af8583a42082b2c230d2c0187d4eaff4b69c665)
   was MIT-licensed; the project changed its license in May 2019, and nothing after that commit is used here.
2. [(neo) Git Graph](https://github.com/asispts/neo-git-graph) by Asis Pattisahusiwa — a clean MIT
   fork based on that last MIT commit.
3. **GING** — this project, forked from (neo) Git Graph.

Original copyright notices and license information are preserved. This section exists to **give
credit to the upstream authors** as the MIT license requires. The names "Git Graph" and
"(neo) Git Graph" refer to those separate projects and their authors; they do not indicate any
affiliation with, sponsorship by, or endorsement from them.

This project is independently maintained and is not affiliated with, endorsed by, or maintained by
the original `Git Graph` project, `(neo) Git Graph`, or Microsoft.

## License

MIT — see [LICENSE](LICENSE).

The webview's icon artwork is derived from [GitHub Octicons](https://github.com/primer/octicons)
(MIT, © GitHub Inc.), except the worktree icon, which is VS Code's
[Codicons](https://github.com/microsoft/vscode-codicons) `worktree` icon (CC BY 4.0, © Microsoft
Corporation). The VS Code extension's cloud icons are drawn from the same Codicons `cloud` icon.
The desktop app's theme colours are taken from
[Visual Studio Code](https://github.com/microsoft/vscode) (MIT, © Microsoft
Corporation). The desktop app's editor and diff viewer use the
[Monaco Editor](https://github.com/microsoft/monaco-editor) (MIT, © Microsoft
Corporation), which carries its own third-party notices. These notices are
reproduced under "Third-party notices" in [LICENSE](LICENSE).

---

**Disclaimer:** GING is an independent, community-maintained project. It is not affiliated with,
endorsed by, or connected to the "Git Graph" extension by Michael Hutchison, the "(neo) Git Graph"
project, or Microsoft. All product names, trademarks, and registered trademarks are the property of
their respective owners and are used here only for identification and attribution.
