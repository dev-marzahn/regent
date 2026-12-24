# Docker

Run Elizabeth's Proxy (`regent`) in a container. Published image: [`ghcr.io/dev-marzahn/regent`](https://github.com/dev-marzahn/regent/pkgs/container/regent), for `linux/amd64` and `linux/arm64`.

## Quick start

The `docker run` command, first login and first request are in the [README quick start](README.md#quick-start-5-minutes). Pointing clients at the container: [`docs/clients/`](docs/clients/README.md).

## Docker Compose

For a fresh install, create a private `.env` beside [`docker-compose.yml`](docker-compose.yml). **Edit an existing file in place**, preserving `CREDENTIALS_KEY` and other secrets. Set `INITIAL_PASSWORD` to a unique password and `JWT_SECRET` to a long random value (`openssl rand -hex 32`), or export those two variables in your shell.

Compose passes `.env` entries to the container unless `environment` overrides them. It fixes `DATA_DIR`, `PORT`, `HOSTNAME` and `NODE_ENV`, and takes the password and session secret from the shell in preference to `.env`. The published port binds to `127.0.0.1:20128`.

```bash
docker compose up -d
```

## Manage container

```bash
docker logs -f regent        # view logs
docker stop regent           # stop
docker start regent          # start again
docker rm -f regent          # remove
```

## Data persistence

The image sets `DATA_DIR=/app/data`. Mount either a named volume (`-v regent-data:/app/data`) or a host directory (`-v "$HOME/.regent:/app/data"`). In [`docker-compose.yml`](docker-compose.yml), the `regent-data` volume is named `9router-data`, so Compose installs made under the 9Router name keep their data volume.

See [data layout](docs/ARCHITECTURE.md#persistence), [environment variables](docs/ARCHITECTURE.md#environment) and [example values](.env.example).

## Optional Headroom sidecar

To add Headroom to the Compose setup, save this as `headroom.yml` beside `docker-compose.yml`:

```yaml
services:
  regent:
    environment:
      HEADROOM_URL: http://headroom:8787
    depends_on:
      - headroom
  headroom:
    image: ghcr.io/chopratejas/headroom:latest
```

```bash
docker compose -f docker-compose.yml -f headroom.yml up -d
```

In the dashboard, open **Token Saver**, check that **Headroom server** → **Address** is `http://headroom:8787`, click **Check again**, and turn on **Compress the whole conversation**.

If Headroom runs on the Docker host instead of as a sidecar, use `http://host.docker.internal:8787` on macOS/Windows. On Linux, add `--add-host=host.docker.internal:host-gateway` or the equivalent Compose `extra_hosts` entry.

## Image tags and updates

Follow the [upgrade steps](docs/UPDATES.md#upgrading) and [choose a tag](docs/UPDATES.md#docker-image-tags). For the README setup, pull the image before removing the container:

```bash
docker pull ghcr.io/dev-marzahn/regent:102 && docker rm -f regent
```

Repeat your `docker run` command with the chosen image, the same volume and the same secrets.

---

## For developers

### Build image locally

The Dockerfile brings its own Node, Bun and JDK, so the host needs only Docker.

```bash
docker build -t regent .

docker run --rm -p 20128:20128 \
  -e INITIAL_PASSWORD='pick-a-real-password' \
  -e JWT_SECRET="$(openssl rand -hex 32)" \
  -v regent-data:/app/data \
  regent
```

The Dockerfile uses the official Alpine and npm registries by default. Regional mirrors can be supplied when needed:

```bash
docker build \
  --build-arg ALPINE_MIRROR=mirrors.aliyun.com \
  --build-arg NPM_REGISTRY=https://registry.npmmirror.com/ \
  -t regent .
```

`NPM_REGISTRY` also covers the npm packages of the [Kotlin library](kotlin/README.md)'s build. Its other downloads have no mirror argument: Gradle from `services.gradle.org`, and dependencies from Maven Central and the Gradle plugin portal.

### Publishing

A [release](CLAUDE.md#releasing) publishes a tested nightly's image with the release version added. It isn't rebuilt: its layers are the nightly's.

To rebuild the image of an existing release, run [`Republish a release image`](.github/workflows/docker-publish.yml) by hand:

```bash
gh workflow run docker-publish.yml --ref master -f release_tag=v102.11.0 -f promote_latest=false
```

It builds each platform image on a native runner from the tagged commit and its Dockerfile, health-checks it, then publishes and checks the multi-platform manifest.

- **What it replaces:** the `X.Y.Z` image tag, even when that release came from a nightly. The rebuilt image has its own layers and digest.
- **`promote_latest`:** when `true`, `latest`, `X` and `X.Y` can move to the rebuilt image too: `latest` if this is the highest stable release overall, `X` if it is the highest in that major, `X.Y` if it is the highest in that minor. When `false` (the default), they stay on the image they have, so they can differ from `X.Y.Z`.
- **What it refuses:** a tag whose commit isn't on `master` or has no green nightly run.
- **What it leaves alone:** the git tag and the GitHub release.

To pull by digest, set `REGENT_DIGEST` to the verified digest including `sha256:`:

```bash
docker pull "ghcr.io/dev-marzahn/regent@${REGENT_DIGEST:?Set REGENT_DIGEST}"
```

GHCR publishing uses the workflow's `GITHUB_TOKEN` with package write permission; no extra secrets are needed. Optional repository variables `ALPINE_MIRROR` and `NPM_REGISTRY` override the package mirrors of the CI Docker build.
