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

In the desktop app, choose **Cloud** and sign in using the server address. **Open online** opens the collaborative editor in a Quire window. **Local copy** downloads a project to a folder you choose and can keep it synced. Optional local-only projects use the same file workflow as before.

On the web, open a project from Cloud drive. Quire attempts to hand the project or file to the installed desktop app. If the browser keeps the tab active, it opens the web editor. **Edit in browser** opens it directly. Preferences for link handling are under **Account**. Linux desktop environments need Quire registered as the handler for `x-scheme-handler/quire-cloud`. [Electron deep links](https://www.electronjs.org/docs/latest/tutorial/launch-app-from-url-in-another-app)

The online editor in Quire and the browser uses the same source editor and supports simultaneous writing, named cursors, and remote selections. **History** contains saved file revisions, moves, and removals, with an author and timestamp. Restoring a version creates a new revision. Compile and preview document PDFs in the local desktop workspace. [Yjs editor bindings](https://docs.yjs.dev/ecosystem/editor-bindings/codemirror)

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
