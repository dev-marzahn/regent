# Roo

Point Roo Code at Elizabeth's Proxy (`regent`) from the Roo Settings panel. Base URL, API key and model names: [Client Tools](README.md).

## Configuration

Roo uses guided setup in **CLI Tools** (there is no automatic **Connect** button):

1. Open the **Roo Settings** panel in VS Code.
2. Under **API Provider**, select **Ollama**.
3. Set **Base URL** to `http://localhost:20128/v1`.
4. Set **API Key** to `YOUR_REGENT_API_KEY`.
5. Enter or select your `provider/model` ID (for example `cc/claude-sonnet-5-5`).

## Known limits

- No one-click **Connect** or **Disconnect** in the dashboard; configuration is stored inside Roo's VS Code extension settings.
- Switching between multiple Regent models requires updating the model field or creating separate profiles in Roo.
