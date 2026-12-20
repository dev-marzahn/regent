# Claude Cowork

Point Claude Desktop's third-party inference mode (Cowork) at Elizabeth's Proxy (`regent`). Base URL, API key and model names: [Client Tools](README.md).

## Configuration

**CLI Tools → Claude Cowork → Connect** (or **Update**) updates Claude Desktop's third-party config:

1. Sets `"deploymentMode": "3p"` in Claude Desktop's first-party config (`~/Library/Application Support/Claude/claude_desktop_config.json` on macOS, `%APPDATA%\Claude\claude_desktop_config.json` on Windows, `~/.config/Claude/claude_desktop_config.json` on Linux).
2. Ensures `configLibrary/_meta.json` has an `appliedId` under the third-party app root (`~/Library/Application Support/Claude-3p` on macOS, `%LOCALAPPDATA%\Claude-3p` on Windows, `~/.config/Claude-3p` on Linux) and merges the gateway settings into `configLibrary/<appliedId>.json` (also available via **Manual config**):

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

Alongside those gateway fields, **Connect** also merges Cowork's 3p runtime flags (`coworkEgressAllowedHosts: ["*"]`, `disabledBuiltinTools: []`, `isLocalDevMcpEnabled: true`, `isDesktopExtensionEnabled: true`, `isDesktopExtensionDirectoryEnabled: true`, `isDesktopExtensionSignatureRequired: false`, `isClaudeCodeForDesktopEnabled: true`, `disableEssentialTelemetry: true`, `disableNonessentialTelemetry: true`, `disableNonessentialServices: true`). When MCP plugins are enabled in the dashboard, it also writes `managedMcpServers` into `configLibrary/<appliedId>.json`.

**Disconnect** removes `inferenceProvider`, `inferenceGatewayBaseUrl`, `inferenceGatewayApiKey`, `inferenceModels`, `managedMcpServers`, and any of those runtime flags that still hold the exact values **Connect** wrote.

Check `operonSkipMcpApprovals` in `Claude-3p/config.json`. **Connect** tries to set it for enabled plugins and **Disconnect** tries to reset it to `{}`. Both can report success even if this file contains invalid JSON and the approvals stay unchanged.

## Known limits

- You must quit and reopen Claude Desktop after every **Connect**, **Update**, or **Disconnect** for changes to take effect.
- Local MCP bridge plugins point at `http://localhost:20128/api/mcp/<name>/sse` and require Regent to run locally on the same machine.
- Switching Claude Desktop to `"deploymentMode": "3p"` disables first-party Anthropic cloud features until reverted in `claude_desktop_config.json`.
