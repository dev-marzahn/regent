# Claude Cowork

Point Claude Desktop's third-party inference mode (Cowork) at Elizabeth's Proxy (`regent`). Base URL, API key and model names: [Client Tools](README.md).

## Configuration

**CLI Tools → Claude Cowork → Connect** (or **Update**) updates Claude Desktop's third-party config:

- Sets `"deploymentMode": "3p"` in Claude Desktop's first-party config (`~/Library/Application Support/Claude/claude_desktop_config.json` on macOS, `%APPDATA%\Claude\claude_desktop_config.json` on Windows, `~/.config/Claude/claude_desktop_config.json` on Linux).
- Ensures `configLibrary/_meta.json` has an `appliedId` under the third-party app root (`~/Library/Application Support/Claude-3p` on macOS, `%LOCALAPPDATA%\Claude-3p` on Windows, `~/.config/Claude-3p` on Linux) and merges the gateway settings into `configLibrary/<appliedId>.json` (also available via **Manual config**):

```json
{
  "inferenceProvider": "gateway",
  "inferenceGatewayBaseUrl": "http://localhost:20128/v1",
  "inferenceGatewayApiKey": "YOUR_REGENT_API_KEY",
  "inferenceModels": [
    {
      "name": "cc/claude-sonnet-5-5"
    }
  ]
}
```

Alongside those gateway fields, **Connect** also merges Cowork's 3p runtime flags (`coworkEgressAllowedHosts: ["*"]`, `disabledBuiltinTools: []`, `isLocalDevMcpEnabled: true`, `isDesktopExtensionEnabled: true`, `isDesktopExtensionDirectoryEnabled: true`, `isDesktopExtensionSignatureRequired: false`, `isClaudeCodeForDesktopEnabled: true`, `disableEssentialTelemetry: true`, `disableNonessentialTelemetry: true`, `disableNonessentialServices: true`).

**Connect** adds the MCP plugins enabled in the dashboard to `managedMcpServers` in `configLibrary/<appliedId>.json`, and sets each one to `true` in `operonSkipMcpApprovals` in `Claude-3p/config.json`. Your own servers and their approvals stay. If one of your servers has the same name as a plugin, yours is kept and the plugin isn't added. If you had set an approval for the name of a plugin that is added, it becomes `true` until **Disconnect**.

If the third-party app root has no `configLibrary`, **Connect** copies the one from the `Claude` folder beside it and leaves the original as it was. On Windows it looks in `%APPDATA%\Claude-3p` first, then in `%LOCALAPPDATA%\Claude` and `%APPDATA%\Claude`.

**Connect** and **Update** change nothing if `managedMcpServers` isn't a list or `operonSkipMcpApprovals` isn't an object. The error names the file, the field and the type it needs.

Cowork's config library can hold several entries, and `appliedId` names the applied one. **Connect** and **Update** write only to that entry. The dashboard shows Cowork as connected while any entry holds Regent's address or API key, applied or not.

**Disconnect** cleans every entry that Regent connected, applied or not. If it can't read one of the library's files, it changes nothing, and [the dashboard names the file](README.md#files-regent-cant-read). It follows [the shared rules](README.md#what-disconnect-removes) in each entry and in the two files that all entries share, `Claude-3p/config.json` (approvals) and `claude_desktop_config.json` (`deploymentMode`):

- **Removed:** the gateway address and API key, the plugins and their approvals, and the provider, models, runtime flags and `deploymentMode` that **Connect** wrote. A plugin that runs through Regent, such as Browser MCP, goes even if you edited it, because it holds a Regent token.
- **Brought back:** the provider, models, runtime flags, approvals and, except in the two cases below, `deploymentMode` you had before.
- **Kept:** your own servers and approvals, what you changed after connecting, and the rest of each file. If you switched an entry to another provider, that provider stays, and the rest of Regent's setup goes.

`"deploymentMode": "3p"` stays in two cases:

- The applied entry uses a provider or gateway of your own when you disconnect.
- Regent had already set `3p` when **Connect** or **Update** replaced a provider or gateway of your own, for example because you connected another entry first. If one of the entries is a setup [Regent has no record of](README.md#what-disconnect-removes), this holds only when **Disconnect** brings back the applied entry's provider.

If **Connect** replaced a gateway of your own, **Disconnect** doesn't bring back its address, key or `"inferenceProvider": "gateway"`. [**Restore previous**](README.md#backups) does, until the next **Update** or **Disconnect**.

## Known limits

- You must quit and reopen Claude Desktop after every **Connect**, **Update**, or **Disconnect** for changes to take effect.
- Local MCP bridge plugins point at `http://localhost:20128/api/mcp/<name>/sse` and require Regent to run locally on the same machine.
- Switching Claude Desktop to `"deploymentMode": "3p"` disables first-party Anthropic cloud features. If `3p` stays after **Disconnect**, they stay off until you change it in `claude_desktop_config.json`.
- In a setup [Regent has no record of](README.md#what-disconnect-removes), **Disconnect** also removes any server that looks like a plugin: one identical to the default Exa or Tavily plugin, or one with `"custom": true` or an approval of `true`, and no fields that a plugin doesn't have.
