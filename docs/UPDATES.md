# Updates

## Upgrading

1. **Read the [GitHub release notes](https://github.com/dev-marzahn/regent/releases)** for the target version and each intervening release. Check **Upgrade notes** for manual steps.
2. **Back up.** Use **Settings → Backup → Download full backup** or the [local CLI](../cli/README.md#backup-and-restore). Keep the archive private: it holds your encrypted secrets, including the redeploy hook URL and token, SMTP password and Resend key, and can hold the keys that decrypt them. What a JSON export leaves out is under [Security](SECURITY.md#what-is-not-encrypted-at-rest).
3. **Update.** [Replace the Docker container](../DOCKER.md#image-tags-and-updates) or [reinstall the CLI](#cli-and-tray).
4. **Check.** Open the dashboard, look at **Providers** and **Usage** in the sidebar, and send one test request.

To roll back, stop the updated instance and run the previous version. To revert the database too, use **Settings → Backup → Restore full backup** or the [CLI restore command](../cli/README.md#backup-and-restore). You lose database changes since the backup. The archive is not a copy of the [data folder](ARCHITECTURE.md#persistence).

Neither `regent restore` nor **Restore full backup** signs you out of the dashboard. If you changed `JWT_SECRET` when you switched versions, sign in again.

In file mode, restore reinstates the archived key files. If you set `CREDENTIALS_KEY` on the target, restore leaves your keys alone. Supply the [matching keys](SECURITY.md#encryption-at-rest) before restoring or the server rejects an archive that needs them.

## Update notice

The dashboard checks GitHub for a newer release about once a day and shows a quiet "vX available" line in the account menu and in **Settings → About**. The check fetches the release list and compares it with one version, the only thing about your install it sends (in its `User-Agent`):

- A release image uses its [release version](#checking-the-running-version).
- Any other build uses the `version` in its `package.json`. `master` gets a release's version there [after the release](../CLAUDE.md#after-the-release), so a canary, nightly or source build from before that change can offer a release whose changes it already has.

Set `REGENT_UPDATE_CHECK=false` to turn the check (and the redeploy hook below) off.

## Docker image tags

Images are published to `ghcr.io/dev-marzahn/regent`. Versions use [epoch semver](https://antfu.me/posts/epoch-semver), so the major is a number like `100`.

| Tag | Tracks |
| --- | --- |
| `100.2.3` | that release version; a republish can change its manifest. For immutable contents, [pin a digest](../DOCKER.md#publishing). |
| `100.2` | the newest patch of 100.2 |
| `100` | the newest release within major 100: new features, no breaking changes (recommended) |
| `latest` | the newest stable release, including new majors that may need manual steps |
| `nightly` | the last image that passed the nightly tests; the Git prerelease can be ahead if no matching canary image was available |
| `canary` | the latest published `master` build, without a nightly test requirement |

To update automatically, pin a floating tag (`:100`) and let a watcher pull it:

- [Watchtower](https://containrrr.dev/watchtower/) pulls and restarts the container when the tag moves.
- [Diun](https://crazymax.dev/diun/) only notifies you, if you'd rather update by hand.

## Checking the running version

The running version and build tag appear in two places under **Elizabeth's Proxy**:

- **Settings → About**, available at every window size (on a phone, tap the menu button in the top bar and open **Settings**).
- **Settings & account** (the gear icon at the bottom of the left rail), available in windows at least 768px wide.

What each build shows in both places:

- A `canary` image shows its full build version (for example `v102.11.0+5.<sha>`) beside a **Canary** tag.
- A `nightly` image adds a `REGENT_CHANNEL=nightly` layer on top of the tested `canary` image, so it shows the same build version beside a **Nightly** tag (with its own manifest digest).
- A release image shows its release version (`v102.11.0`) untagged, also when it was made from a nightly. The version comes from `REGENT_RELEASE_VERSION`, which the image sets: leave it out of your own environment. The app also uses it for the update check, backups and the version it sends to providers. A value that isn't a plain `x.y.z` is ignored.
- A source checkout, or an image you build yourself, shows the `version` in `package.json` untagged if you set neither `APP_VERSION` nor `REGENT_RELEASE_VERSION`. A checkout of a release tag can show an older version than the tag, because `package.json` gets the version [after the release](../CLAUDE.md#after-the-release).

## Redeploy webhook

If your platform redeploys from a webhook (Coolify, Portainer, CapRover, Dokploy…), paste its deploy-hook URL in **Settings → Updates**. When the daily check finds a newer release on the channel you follow (**Same major** or **Any newer**), the dashboard sends one `POST` to the hook with a small JSON body (`{"event":"regent.update","version":"…","current":"…"}`), then shows the result. It calls the hook at most once per version and never for a version older than or equal to the one the [update check](#update-notice) compares with. "Send test" calls it with `"event":"regent.test"`.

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
