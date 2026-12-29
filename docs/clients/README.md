# Client Tools

How to point each supported client tool at Elizabeth's Proxy (`regent`).

Every `/v1` client needs three values:

- **Base URL:** `http://localhost:20128/v1`, or your LAN, reverse-proxy or tunnel URL ending in `/v1`. Substitute your own host and port.
- **API key:** create one in **Endpoint & Key → Keys** (**New key**). The guides show it as `YOUR_REGENT_API_KEY`.
- **Model name:** `provider/model` (for example `cc/claude-sonnet-5-5`), or a combo name from **Combos**. In each example, substitute a chat model your key can call. Keep the `regent/` prefix where the client uses it to select its provider.

Use **CLI Tools → Connect** to write files on the machine running Regent. The `/api/cli-tools/*` routes accept only local requests. The dashboard adds `/v1` if missing. Cowork stores the URL it receives, including that suffix from the dashboard. Cline strips the suffix.

When the dashboard detects a connection, it shows **Update** and **Disconnect**. If it reports the tool as not installed, it shows a notice instead of the controls. For a remote or Docker installation, copy the settings from the guide below or use **Manual config** if available.

## Files Regent can't read

If Regent can't open a settings file it needs or finds a syntax error in it, **Connect**, **Update** and **Disconnect** leave the tool's files as they were, and the dashboard names the file. Fix it, then try again. Until then, the tool can show as not connected, and an API key in the file stays there. In JSON files, a comment counts as a syntax error, and trailing commas are accepted but not kept. VS Code's `settings.json` keeps both. A missing or empty file is fine. When you update all Hermes profiles at once, a broken file stops only its own profile.

## Backups

Regent keeps one rolling backup per existing file, `<file>.regent.bak`, with the content from before its last write. It skips missing files and repeat backups of the same file within five seconds. When available, **Restore previous** restores and consumes all backups for the tool. It doesn't remove files created by **Connect**.

A backup can hold your API key, even after **Disconnect**. Delete it when you don't need it.

## What Disconnect removes

Each guide lists what **Disconnect** removes. [`regent connect --reset`](../../cli/README.md#removing-the-settings) follows the same rules. Entries named `regent` or `9router` always go, with everything you changed or added in them, in Codex's `config.toml`, Kilo Code's `auth.json` and the files of Grok Build, jcode, Open Claw and OpenCode.

Where a guide links to this section, a value goes only if Regent wrote it and it hasn't changed since. A value you changed stays, and so does one of your own that **Connect** found already set to the same value. The exception is a Regent key next to a Regent address: both always go, also when you swapped the key for another one of the same server. [Cowork](cowork.md#configuration) has two more: plugins that run through Regent, and the provider setting of a gateway of your own.

**Disconnect** brings back these models that **Connect** replaced, if the setting still points at Regent. That includes a setting you switched to another Regent model:

- the default and subagent models in [Grok Build](grok-build.md#configuration)
- the default model and each agent's own in [Open Claw](openclaw.md#configuration)
- the default and explorer models in [OpenCode](opencode.md#configuration)

It also brings back two [Claude Code compaction settings](claude.md#configuration) and [Cowork's provider, models, runtime flags, approvals and `deploymentMode`](cowork.md#configuration), unless you changed them since. In two cases that the Cowork guide lists, `deploymentMode` stays `3p` instead. Other replaced values don't come back.

Regent has no record of a setup written by version 102.11.0 or older or by hand. It recognises such a setup in Codex's `config.toml` by a `model_provider` of `regent` or `9router`, and elsewhere by a Regent key or address. It then removes the values that go with it, including a model you changed. Outside Codex's `config.toml`, it does the same when neither the tool's address nor its key matches the record. A key or address it can't recognise, such as an old tunnel URL without a Regent key, stays: delete it by hand.

In Grok Build, jcode, Open Claw and OpenCode, Regent recognises such a setup by its entry names instead, and a model of another provider stays. The models that it replaced in Open Claw and OpenCode don't come back, and neither do the settings it replaced in Cowork.

## Test a key and model

To check a key and model before configuring a tool, send one request (the Anthropic Messages API at `/v1/messages` and the OpenAI Responses API at `/v1/responses` take the same key):

```bash
curl -sS http://localhost:20128/v1/chat/completions \
  -H "Authorization: Bearer YOUR_REGENT_API_KEY" \
  -H "content-type: application/json" \
  -d '{"model":"cc/claude-sonnet-5-5","messages":[{"role":"user","content":"Reply with ok"}]}'
```

`curl -sS http://localhost:20128/v1/models -H "Authorization: Bearer YOUR_REGENT_API_KEY"` returns a JSON list. Look for the model ID in `data`.

## Supported `/v1` clients

### Dashboard Connect (writes local config)

[Claude Code](claude.md) · [Claude Cowork](cowork.md) · [Cline](cline.md) · [CodeWhale](codewhale.md) · [Crush](crush.md) · [DeepSeek TUI](deepseek-tui.md) · [Factory Droid](droid.md) · [ForgeCode](forge.md) · [Grok Build](grok-build.md) · [Hermes Agent](hermes.md) · [jcode](jcode.md) · [Kilo Code](kilo.md) · [Oh My Pi](omp.md) · [Open Claw](openclaw.md) · [OpenAI Codex CLI / App](codex.md) · [OpenCode](opencode.md) · [Pi](pi.md) · [Smelt](smelt.md)

### Guided setup (configured inside the tool)

[Amp CLI](amp.md) · [Continue](continue.md) · [Cursor](cursor.md) · [GitHub Copilot](copilot.md) · [Qwen Code](qwen.md) · [Roo](roo.md)

## Other tools in the dashboard

A few entries on the **CLI Tools** page do not speak to `/v1` directly and therefore do not have client pages here:

- **Devin CLI (`devin`):** a local binary spawned by the Devin CLI provider over ACP/stdio, not a routed `/v1` client.
- **OpenDesign (`opendesign`):** a plugin/skills pack installed into a host agent (Claude Code, Cursor, Codex, Gemini CLI, or OpenCode) that inherits the host agent's `/v1` configuration.
- **Antigravity and Kiro (`MITM_TOOLS`):** desktop IDEs intercepted through the local MITM proxy rather than configured with a `/v1` base URL.
