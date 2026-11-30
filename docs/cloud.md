# Quire Cloud

For automated deployments on a Docker host managed with Portainer, see [Deploy Quire Cloud with Portainer](cloud-portainer.md).

## Run your server

Copy `.env.example` to `.env`. Set your administrator email and a password of at least 12 characters. Then run:

```sh
docker compose up -d --build
docker compose logs -f quire-cloud
```

Open **http://localhost:8787** and sign in. Use **Administration → Add account** to create accounts for your team. The bootstrap credentials create the first superuser when the volume is empty. Change its password from **Account** afterwards. Keep `.env` private.

For access from other devices, point a domain with HTTPS to a reverse proxy on the server. Forward HTTP and WebSocket upgrades to the Compose service at `127.0.0.1:8787`. Set `QUIRE_PUBLIC_URL` in `.env` to the public HTTPS origin, such as `https://quire.example.com`, then recreate the container with `docker compose up -d`. Use that same HTTPS address in Quire. The default Compose port is bound to loopback.

The named volume `quire-cloud-data` holds the SQLite database with accounts, projects, source updates, and version history. Run one service instance per volume. Stop the service before copying the volume for a filesystem backup. Preserve the volume when upgrading.

## Accounts and storage

| Account | Access | Quota |
| --- | --- | --- |
| Superuser | Manage accounts and projects across the instance | Unlimited |
| Pro | Create, share, and edit projects | Unlimited |
| User | Create, share, and edit projects | 1 GB |

An account's quota covers the distinct file contents retained by its projects, including history. Shared edits count against the project owner's quota. Individual files can be up to 64 MiB. UTF-8 source files up to 4 MiB can be edited live. The instance administrator changes account roles and quotas through **Administration**.

Owners share projects by adding an existing account's email with **Can edit** or **Can view**. A project link carries the location of a project or file. Access is checked for the signed-in account.

## Open projects

In Quire, open **Quire Cloud**, enter the server address and choose **Continue in browser**. Match the short code in your browser and approve the connection. The code expires after five minutes. You can also sign in with your email and password in Quire.

**Open in Quire** takes a project or file from the browser to the desktop app. Choose **Edit on server** to use the full editor with live collaboration, your editor settings, LaTeX compilation and PDF preview. Quire prepares a temporary working directory for compilation and saves source changes to the server. **Save a local copy** lets you choose a folder and optionally keep it synced. **Open in browser** uses the web editor. **Account** controls which app opens ordinary project links. Linux desktop environments need Quire registered as the handler for `x-scheme-handler/quire-cloud`. [Electron deep links](https://www.electronjs.org/docs/latest/tutorial/launch-app-from-url-in-another-app)

An unavailable folder in **Recent projects** offers to locate the folder again or remove the shortcut. For a linked project, you can also open the server version or download a new copy.

## Organize and recover projects

Use **New** to create a project or collection folder, or upload files or a folder. Drop items onto a folder to move them. Drop files from your computer onto a project to upload them. Select multiple items with checkboxes, Shift or Command/Ctrl. The action menu offers renaming, starring, moving, copying, sharing, and ZIP downloads. **Shared**, **Recent**, and **Starred** are shortcuts to your projects. Collection folders and stars belong to your account.

**Trash** lets you restore projects with their files and versions. Trashing a project suspends access for its collaborators until it is restored. In the editor, **Version history** records changes, moves, and removals. Use **Deleted files** to find and restore a removed file. The web and desktop editors support simultaneous writing with named cursors and selections. [Yjs editor bindings](https://docs.yjs.dev/ecosystem/editor-bindings/codemirror)

While Quire is running, synced folders receive updates and upload locally saved changes. The mirror includes visible project files and folders, plus `.gitignore` and `.latexmkrc`. Generated build output, other hidden files, symlinks, and oversized files stay local. Projects from the previous connectivity implementation remain usable as local folders. Use **Add this folder to Cloud…** to upload a folder you want to sync.

## Development

Use Node.js 24 and the pinned pnpm version.

```sh
pnpm install --frozen-lockfile
pnpm build:cloud
node --env-file=.env server/start.mjs
pnpm test
```

`GET /api/health` is the health check. Use `QUIRE_DATA_DIR` to select a separate data directory for test runs.
