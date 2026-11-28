<p><img src="assets/icon.png" width="80" height="80" alt="Quire app icon"></p>

# Quire

A local-first LaTeX editor for macOS and Linux. Edit ordinary folders offline, preview your PDF beside the source, and sync changes back to the same Overleaf project when connected.

[GitHub Releases](https://github.com/WiaderekB/Quire/releases) · [User guide](docs/usage.md) · [What's new in 0.4.0](docs/releases/v0.4.0.md)

![Quire in dark mode with Vim Normal mode, a project outline, two LaTeX tabs, and a side-by-side PDF preview](docs/screenshots/workspace.png)

## Download

| Platform | 0.4.0 package |
| --- | --- |
| macOS, Apple Silicon and Intel | [Universal DMG](https://github.com/WiaderekB/Quire/releases/download/v0.4.0/Quire-0.4.0-mac-universal.dmg) |
| Linux, Intel and AMD | [x64 archive](https://github.com/WiaderekB/Quire/releases/download/v0.4.0/Quire-0.4.0-linux-x64.tar.gz) |
| Linux, 64-bit ARM | [ARM64 archive](https://github.com/WiaderekB/Quire/releases/download/v0.4.0/Quire-0.4.0-linux-arm64.tar.gz) |

Ready-to-upload packages are staged locally in `release/v0.4.0/`. Published builds are listed on GitHub Releases. [Build and release guide](docs/releasing.md)

On macOS, open the DMG and drag Quire into Applications. The developer build may require approval on first launch. [macOS installation guide](https://github.com/WiaderekB/Quire/releases/tag/v0.4.0)

Ubuntu 24.04 requires an AppArmor profile for the Chromium sandbox. [Linux installation guide](docs/install-linux.md)

Editing and autosave work offline. Install `latexmk` and the TeX packages your projects use to compile PDFs locally. Overleaf sync requires Git. [MacTeX](https://tug.org/mactex/) · [TeX Live](https://tug.org/texlive/)

## Work in Quire

- **Write.** Choose Standard or Vim keybindings, search across the project, and complete LaTeX commands, labels, citations, and file paths. Pin, reorder, or reopen tabs. Quick Open finds files, recent projects, headings, and commands.
- **Format.** Use **Settings → Formatter** to set a 2-, 4-, or 8-space indent, opening-brace placement for multiline LaTeX definitions, and blank lines in the preamble. Indentation applies to the open source when you save new style settings. Use **Format** in the editor, or turn on formatting after a pause in typing or on Save. The formatter preserves paragraph breaks and literal blocks. You can undo each formatting pass as one edit.
- **Compile.** Choose pdfLaTeX, XeLaTeX, or LuaLaTeX. Jump directly from a build issue to the offending line. SyncTeX connects source and PDF in both directions, and automatic compilation keeps the preview current while you edit.
- **Organize.** Create a named project in a folder you choose. Start with a blank document, a built-in class for an article, report, book, or letter, or import your own `.cls` files into the template library.
- **Sync.** Use **Connect Overleaf** with a project URL and a Git token. Your edits save to disk first and sync back to the original project. Overleaf Cloud requires Git access on the project. Self-hosted Overleaf requires Server Pro with Git Bridge. [Overleaf Git integration](https://docs.overleaf.com/integrations-and-add-ons/git-integration-and-github-synchronization/git-integration) · [Server Pro Git Bridge](https://docs.overleaf.com/on-premises/configuration/overleaf-toolkit/server-pro-only-configuration/git-integration)
- **Connect an AI client.** Under **Settings → MCP for AI**, copy the local server configuration for a single project. The server requires Node.js 24 and provides read access by default. Enable source edits when you need them.

<details>
<summary>Appearance and editor settings</summary>

![Quire’s searchable Settings with Vim keymap, editor typography, and line-number controls](docs/screenshots/settings.png)

</details>

## Run from source

Install Node.js 24 and use the pnpm version pinned in `package.json`.

```sh
pnpm install --frozen-lockfile
pnpm start
```

On first launch, create a project or open an existing LaTeX folder. Run `pnpm build` and `pnpm test` to check changes locally. The integration tests use a disposable HTTPS Git remote and an MCP client. The Git test requires OpenSSL.

[User guide and shortcuts](docs/usage.md) · [Build and release guide](docs/releasing.md) · [Report a bug](https://github.com/WiaderekB/Quire/issues/new?template=bug-report.yml)
