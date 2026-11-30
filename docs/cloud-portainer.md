# Deploy Quire Cloud with Portainer

This setup uses Docker Standalone and Nginx Proxy Manager. GitHub Actions builds the images for AMD64 and ARM64, tests them, then updates the `deploy/quire-cloud` branch with the exact image digest. Portainer polls that branch. A failed CI run leaves the deployed revision in place. [Portainer GitOps updates](https://docs.portainer.io/faqs/troubleshooting/stacks-deployments-and-updates/how-do-automatic-updates-for-stacks-applications-work)

## Publish the first image

Push `main` and wait for **Publish Quire Cloud for Portainer** to finish in GitHub Actions. This creates the deploy branch and publishes `ghcr.io/wiaderekb/quire-cloud`. GitHub creates the package as private by default. Add `ghcr.io` under **Registries** in Portainer with your GitHub username and a classic GitHub token scoped to `read:packages`. For a private Git repository, enable Git authentication in the stack with a token that can read this repository. Enter credentials directly in Portainer. [GitHub Container Registry authentication](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry#authenticating-to-the-container-registry)

## Set up the stack

In the Docker environment, create a named volume `quire-cloud-data` under **Volumes**. If you already have a Quire Cloud volume with data, use its exact name. This volume stores accounts, projects and version history and is reused across stack updates.

In **Stacks → Add stack → Git repository**, use these values. [Add a Git stack in Portainer](https://docs.portainer.io/user/docker/stacks/add)

| Setting | Value |
| --- | --- |
| Name | `quire-cloud` |
| Repository URL | `https://github.com/WiaderekB/Quire.git` |
| Repository reference | `refs/heads/deploy/quire-cloud` |
| Compose path | `compose.yaml` |
| GitOps updates | On |
| Mechanism | Polling |
| Fetch interval | 5 minutes |

The digest changes with each published image. Docker Compose pulls the new digest when it is missing locally, so this setup works with Polling in Portainer Community Edition. [Docker Compose image pull policy](https://docs.docker.com/reference/compose-file/services/#pull_policy)

Set these variables under **Environment variables** before deploying.

| Variable | Value |
| --- | --- |
| `QUIRE_PUBLIC_URL` | `https://quire.wiaderek.xyz` |
| `QUIRE_BIND_ADDRESS` | `192.168.1.21`, the Docker host's LAN address reachable from the proxy |
| `QUIRE_PORT` | `8787` |
| `QUIRE_DATA_VOLUME` | `quire-cloud-data`, or your existing Quire volume name |
| `QUIRE_ADMIN_EMAIL` | Your administrator email |
| `QUIRE_ADMIN_PASSWORD` | A password of at least 12 characters |
| `QUIRE_ADMIN_NAME` | Your display name |

The bootstrap variables are used when the volume has no accounts. After the first successful login, you can remove them from the stack configuration. Keep the named volume when you redeploy.

## Route the public domain

Point the Quire domain to Nginx Proxy Manager through DNS. Add a Proxy Host for `quire.wiaderek.xyz` with scheme **http**, forward IP `192.168.1.21`, port `8787`, and **Websockets Support** enabled. Select a valid certificate for the domain and enable **Force SSL**. Set `client_max_body_size 64m;` in **Advanced** if the proxy's current upload limit is lower. The stack binds its backend to the Docker host's LAN address. Route public traffic through the proxy. [Nginx Proxy Manager setup](https://nginxproxymanager.com/setup/)

Open [the health endpoint](https://quire.wiaderek.xyz/api/health) and check for `"status":"ok"`. Sign in at [Quire Cloud](https://quire.wiaderek.xyz/) and use the same HTTPS address in the desktop app. Once another push to `main` passes CI, confirm that Portainer picked up the new deployment branch commit and that the same account can still sign in.
