# Updates

## Upgrading

1. **Read the [GitHub release notes](https://github.com/dev-marzahn/regent/releases)** for the target version and each intervening release. Check **Upgrade notes** for manual steps.
2. **Back up.** Use **Settings → Backup → Download full backup** or the [local CLI](../cli/README.md#backup-and-restore). Keep the archive private: it holds your encrypted secrets, including the redeploy hook URL and token, SMTP password and Resend key, and the keys that decrypt them. What a JSON export leaves out is under [Security](SECURITY.md#what-is-not-encrypted-at-rest).
3. **Update.** [Replace the Docker container](../DOCKER.md#image-tags-and-updates) or [reinstall the CLI](#cli-and-tray).
4. **Check.** Open the dashboard, look at **Providers** and **Usage** in the sidebar, and send one test request.

To roll back, stop the updated instance and run the previous version. To revert the database too, use **Settings → Backup → Restore full backup** or the [CLI restore command](../cli/README.md#backup-and-restore). You lose database changes since the backup. The archive is not a copy of the [data folder](ARCHITECTURE.md#persistence).

Neither `regent restore` nor **Restore full backup** signs you out of the dashboard. If you changed `JWT_SECRET` when you switched versions, sign in again.

In file mode, restore reinstates the archived key files. If you set `CREDENTIALS_KEY` on the target, restore leaves your keys alone. Supply the [matching keys](SECURITY.md#encryption-at-rest) before restoring or the server rejects an archive that needs them.

### Large backups

The database grows with your usage history. Without enough free space on the server, a backup or restore stops and changes nothing:

| Action | Where | Room for |
| --- | --- | --- |
| Backup | temp folder (`/tmp` on Linux, also in the Docker container) | a copy of the database |
| Restore | [data folder](ARCHITECTURE.md#persistence) | the unpacked backup, its indexes, the largest index a second time, a copy of the current database and some spare room |
| Restore | temp folder (`/var/tmp` on Linux, also in the Docker container) | the largest index |

Unpacked, a backup can be four times the size of its archive. On Linux and macOS, `TMPDIR` in the server's environment replaces both temp folders.

The copy of the current database stays in `db/backups/` until [pruning](ARCHITECTURE.md#persistence) removes it. If the server's `CREDENTIALS_KEY` differs from the key the backup was made with, leave room in the data folder for one more copy of the restored database.

A reverse proxy in front of Regent can refuse a large upload, and an upload that takes over 5 minutes can be cut off. [`regent restore`](../cli/README.md#backup-and-restore) on the server avoids the proxy and the slow connection. The Docker image doesn't include that command. To avoid the proxy with Docker, restore in the dashboard through the container's published port: run `ssh -N -L 20128:127.0.0.1:20128 <server>` on your computer and open `http://localhost:20128/dashboard`. The 5 minutes still apply.

Regent 102.12.1 and older can't make or restore a backup over 256 MB unpacked or 128 MB as an archive. To back up a larger database there, stop the server and copy the whole data folder.

## Update notice

The dashboard checks GitHub for a newer release about once a day and shows a quiet "vX available" line in the account menu and in **Settings → About**. The check fetches the release list and compares it with the [release the build is based on](#checking-the-running-version). That version is the only thing about your install it sends (in its `User-Agent`).

A canary, nightly or source build from before a release was tagged can offer that release even if it already has its changes.

Set `REGENT_UPDATE_CHECK=false` to turn the check (and the redeploy hook below) off.

## Docker image tags

Images are published to `ghcr.io/dev-marzahn/regent`. Versions use [epoch semver](https://antfu.me/posts/epoch-semver), so the major is a number like `100`.

| Tag | Tracks |
| --- | --- |
| `100.2.3` | that release. To pin the exact image, [use its digest](../DOCKER.md#pull-by-digest). |
| `100.2` | the newest patch of 100.2 |
| `100` | the newest release within major 100: new features, no breaking changes (recommended) |
| `latest` | the newest stable release, including new majors that may need manual steps |
| `nightly` | the newest published build that passed the nightly tests |
| `canary` | the newest published build of `master`, without the nightly tests |

To update automatically, pin a floating tag (`:100`) and let a watcher pull it:

- [Watchtower](https://containrrr.dev/watchtower/) pulls and restarts the container when the tag moves.
- [Diun](https://crazymax.dev/diun/) only notifies you, if you'd rather update by hand.

## Checking the running version

The running version and build tag appear in two places under **Elizabeth's Proxy**:

- **Settings → About**, available at every window size (on a phone, tap the menu button in the top bar and open **Settings**).
- **Settings & account** (the gear icon at the bottom of the left rail), available in windows at least 768px wide.

What each build shows in both places, and the version its [update check](#update-notice) compares:

| Build | Shows | Compares |
| --- | --- | --- |
| Release image | `v102.12.0` | `102.12.0` |
| `canary` image | `v102.12.0+5.<sha>` and a **Canary** tag | `102.12.0` |
| `nightly` image | `v102.12.0+5.<sha>` and a **Nightly** tag | `102.12.0` |
| Source checkout, or a [CLI package](../cli/README.md#install) built from one | the newest release tag in the checkout's history (`v102.12.0`) | `102.12.0` |
| Build without a release tag | `Development build` | nothing, so it offers no update |

Backups note the compared version too, and the update check and requests to Kimi, Cline and ClinePass send it. In a development build, backups note no version and those requests send `100.0.0`.

The published images set `APP_VERSION` and `APP_CHANNEL`, which the app reads when it starts. Leave both out of their environment: a value you set replaces the image's.

### Giving a development build a version

- **Shallow clone, or a clone without tags:** fetch the tags, then build again or restart the dev server. In a shallow clone, `git fetch --tags` alone isn't enough, because the tag must be in the checkout's history:
  ```bash
  git fetch --tags                 # full clone
  git fetch --unshallow --tags     # shallow clone
  ```
- **Downloaded source archive:** it has no Git history. Clone the repo instead.
- **Image you build yourself:** the build can't read the tags. Pass the release it is based on when you run it, for example `-e APP_VERSION=102.12.0`.

## Redeploy webhook

If your platform redeploys from a webhook (Coolify, Portainer, CapRover, Dokploy…), paste its deploy-hook URL in **Settings → Updates**. When the daily check finds a newer release on the channel you follow (**Same major** or **Any newer**), the dashboard sends one `POST` to the hook with a small JSON body (`{"event":"regent.update","version":"…","current":"…"}`), then shows the result. It calls the hook at most once per version and never for a version older than or equal to the one the [update check](#update-notice) compares with. A [development build](#giving-a-development-build-a-version) never calls it for a release. "Send test" calls it with `"event":"regent.test"`.

### Example: Coolify

1. Open the application → **Webhooks** and copy the deploy webhook (`https://<coolify>/api/v1/deploy?uuid=…&force=false`).
2. Create an API token with deploy permission under **Keys & Tokens**.
3. Paste both into **Settings → Updates**. The token goes in the optional token field and is sent as `Authorization: Bearer …`.
4. Deploy the image with a floating tag such as `:100`, so the redeploy pulls the new release.

### Rules for the hook

- After saving, the dashboard shows only the hook's host. Keep the full URL and token in a secret manager.
- It must be `https`. Plain `http` is accepted only for local network addresses (private IPs, `localhost`, `*.localhost`, `*.local`, `*.lan`, `*.internal`, `*.home.arpa`, single-label hostnames).
- Redirects are not followed.

## CLI and tray

The `regent` CLI launcher and tray don't update themselves: reinstall the new version by hand ([`cli/README.md`](../cli/README.md#install)).
