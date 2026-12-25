# regent — Elizabeth's Proxy CLI

Launcher for [Elizabeth's Proxy](../README.md): starts the server, runs it in the tray, manages auto-start, and points local AI tools (Claude Code, Codex, OpenCode, …) at a running server.

## Install

The CLI isn't published to npm. Install the [build tools](../README.md#other-ways-to-run) (Node, Bun and a JDK), then build and install the CLI from the repo root:

```bash
bun install --frozen-lockfile
(cd cli && npm install --include=dev --no-package-lock)
bun run cli:pack                         # builds the app and the CLI, writes regent-<version>.tgz
npm install -g ./regent-*.tgz
regent
```

`<version>` is the newest release tag in the checkout's history, and `regent --version` prints it. Without one, the file is `regent-0.0.0-development.tgz` and `regent --version` prints `development build`: [fetch the tags](../docs/UPDATES.md#giving-a-development-build-a-version) before you build.

Or run the server in Docker (see [DOCKER.md](../DOCKER.md)).

## Starting the server

```bash
regent                                 # start the server and show the menu
regent --host 127.0.0.1 --port 8080    # this machine only, custom port
```

| Option | Default | Purpose |
|---|---|---|
| `-p`, `--port <port>` | `20128` | Port the server listens on |
| `-H`, `--host <host>` | `0.0.0.0` (all interfaces) | Address the server binds to |
| `-l`, `--log` | off | Show the server's logs in the terminal |
| `-t`, `--tray` | off | Show a tray icon instead of the menu. The command stays attached to the terminal |
| `-h`, `--help` | | Print the options and commands, then exit |
| `-v`, `--version` | | Print the version, then exit |

With the default port, the dashboard is at `http://localhost:20128/dashboard`.

Choosing **Hide to Tray** in the menu also turns on auto-start at login (on Linux, only in a graphical session). Both keep the host and port the server runs on.

**If you need loopback access only, rewrite an auto-start entry from version 102.11.0 or older.** It starts the server on all interfaces and the default port. Run `regent` with the `--host` and `--port` you want, then choose **Hide to Tray**.

---

## 🔌 Connect to a Remote Elizabeth's Proxy

Set `REGENT_URL` to your server's origin (for example `https://regent.example.com`). Back up your tool configs before connecting. Use HTTPS for remote access: plain HTTP exposes the dashboard password and API key in transit.

```bash
regent connect "$REGENT_URL"
regent connect "$REGENT_URL" --tools claude,codex --model openai/gpt-4o-mini
```

Choose tools at the prompt or specify `--tools`. After login, `connect` reuses or creates an API key and writes it to local tool configs. It backs up existing files once as `*.bak-regent` (an existing `*.bak-9router` counts).

Supported tools: `claude`, `codex`, `opencode`, `droid`, `crush`, `kilo`, `cline`, `pi`, `omp`, or `all`. Without `--tools` outside a terminal, only `claude` is configured.

### Models

With a dashboard login, `connect` reads model choices from the server's CLI Tools settings.

| Tool | Model taken from (first match wins) |
|---|---|
| `claude` | tier flag (`--opus` …) → server's Claude tier → *left unset* (Claude Code's own default) |
| others | `--model` → that tool's own model on the server → server's OpenCode model → *tool skipped* |

`omp` (Oh My Pi) needs no model: it uses proxy discovery, so every server model appears under `regent` in `/model`. A Claude tier left unset is removed from your config [if it is Regent's](../docs/clients/README.md#what-disconnect-removes). A skipped tool makes the command exit `1`.

### Overriding the server's models

Substitute [model IDs from your server](../docs/clients/README.md). Use `--fable`, `--opus`, `--sonnet` or `--haiku` for individual Claude tiers. For different `--model` values, run once per tool.

```bash
regent connect "$REGENT_URL" --tools claude --sonnet cc/claude-sonnet-5-5
regent connect "$REGENT_URL" --tools codex,opencode,kilo --model openai/gpt-4o-mini
```

If the server returns a list without your model, `connect` warns `not listed by server` but still writes the ID.

### Removing the settings

```bash
regent connect --reset --tools claude,codex
regent connect <server-url> --api-key <key> --reset   # an older setup that a plain reset misses
```

A reset removes the settings that `connect` or **Connect** on the dashboard's **CLI Tools** page wrote to the selected tools, API keys included, by [the same rules as **Disconnect**](../docs/clients/README.md#what-disconnect-removes). Entries named `regent` or `9router` go whole. [Codex profile files](../docs/clients/codex.md#configuration) and the comments in VS Code's `settings.json` stay.

As with **Disconnect**, OpenCode's [default and explorer models](../docs/clients/opencode.md#configuration) and two [Claude Code compaction settings](../docs/clients/claude.md#configuration) come back. Other replaced values don't: copy those from the backup. Backups stay and can hold an API key.

### Checking the current config

`regent show` prints what each CLI tool on this machine is currently set to — base URL, masked API key and models. It only reads local files and never contacts a server.

```bash
regent show                 # every supported tool
regent show claude          # one tool
regent show claude codex    # several
regent show claude --json   # machine-readable (key still masked)
```

A check mark means the CLI found a base URL, key or model. Even a Claude base URL for another service counts. Compare the printed URL with your server's address and [send a test request](../README.md#5-send-your-first-request) to check connectivity.

### Other options

| Option | Purpose |
|---|---|
| `--password <pw>` | Dashboard password (or `NINE_ROUTER_PASSWORD`); prompted if omitted — preferred, keeps it out of shell history |
| `--save` | Save the dashboard password in plain text. Delete `connect.env` at the path printed when saving or reusing it to forget it. Check `DATA_DIR` first; without it, check the [platform data folder](../docs/ARCHITECTURE.md#persistence) or its legacy counterpart if only that one exists |
| `--api-key <key>` | Use this key and skip login. The server's models can't be read without a login, so pass model flags |
| `--key-name <name>` | API key name to reuse/create (default `cli-<hostname>`) |
| `--print-env` | Also print `OPENAI_BASE_URL` / `OPENAI_API_KEY` for other CLIs |

See `regent connect --help` for the full list.

---

## Backup and restore

Run `regent backup [file]` to download a full backup or `regent restore <file>` to restore one. Use the same [data folder](../docs/ARCHITECTURE.md#persistence) as the running local server. Both commands take `-p <port>`. When to use them: [`docs/UPDATES.md`](../docs/UPDATES.md#upgrading).

`regent backup` saves to the current folder unless you name a file, and needs room for the archive there. The server needs [free space of its own](../docs/UPDATES.md#large-backups) for both commands.

## Other tools

The dashboard's **CLI Tools** page configures more tools than `connect`; the full list and a guide per tool are in [`docs/clients/`](../docs/clients/README.md).

---

## For maintainers: the Mac tray icon

On Apple Silicon, the CLI downloads a native tray binary from the [`tray-binaries` release](https://github.com/dev-marzahn/regent/releases/tag/tray-binaries) and installs it only if its checksum matches `ARM64_TRAY_SHA256` in [`hooks/trayRuntime.js`](hooks/trayRuntime.js). Otherwise it keeps the Intel binary, which needs Rosetta 2.

A new binary is needed only when the tray library changes. Build it on a Mac with Go, Git and Xcode's command line tools:

1. Set `UPSTREAM_COMMIT` in `scripts/buildTrayArm64.js` to the library commit to build, then run the build in `cli/`:
   ```bash
   npm run build:tray-arm64
   ```
   The binary goes to `cli/.tray-build/tray_darwin_arm64`. The checksum depends on the Go and macOS versions, and the script doesn't check either: to reproduce the current binary, use the versions in the script's `PINNED_BUILD`.
2. The script prints the checksum and exits with an error if it differs from `ARM64_TRAY_SHA256`. For a new binary, set `ARM64_TRAY_SHA256` to the printed checksum, and `PINNED_BUILD` and `comment_tray_arm64` (in `package.json`) to your Go and macOS versions. Merge this into `master` with the new `UPSTREAM_COMMIT` before you upload anything.
3. The upload replaces the file at the one address every CLI version downloads from:
   - A CLI version with the old checksum rejects the new file. If it hasn't installed the native binary yet, it stays on the Intel one.
   - An Apple Silicon Mac that already has a native binary keeps it, even after a CLI update.

   On the merged `master`, run the build again on the same Mac. Once the checksum matches, upload the binary from `cli/`:
   ```bash
   gh release upload tray-binaries .tray-build/tray_darwin_arm64 --clobber -R dev-marzahn/regent
   ```
   The script prints this command without `-R`. Keep `-R`: clients download from that repo, and `gh` can pick another one in a clone with several remotes.
4. Compare the public file's checksum with `ARM64_TRAY_SHA256`. Right after an upload, the download can fail or return the old file, so try again after a few seconds if they differ:
   ```bash
   curl -fsSL https://github.com/dev-marzahn/regent/releases/download/tray-binaries/tray_darwin_arm64 | shasum -a 256
   ```

---

## 🙏 Acknowledgments

- **[CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI)** - Original Go implementation

## 📄 License

MIT License - see [LICENSE](LICENSE) for details.
