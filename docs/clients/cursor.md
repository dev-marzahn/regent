# Cursor

Point Cursor at Elizabeth's Proxy (`regent`) using Cursor's custom OpenAI API key and base URL settings. API key and model names: [Client Tools](README.md).

## Configuration

Cursor uses guided setup in **CLI Tools** (there is no automatic **Connect** button):

1. Expose Regent on a reachable HTTPS URL (for example via **Public URL** or **Tailnet** on **Endpoint & Key**; see [`docs/SECURITY.md`](../SECURITY.md) before exposing beyond `localhost`).
2. In Cursor, open **Settings → Models**.
3. Enable **OpenAI API key** and paste `YOUR_REGENT_API_KEY`.
4. Override the **OpenAI Base URL** with `https://your-regent-host.example/v1`.
5. Click **View All Model → Add Custom Model** and add your `provider/model` name (or combo name).

## Known limits

- Cursor routes custom OpenAI API calls through Cursor's servers, so `localhost` / `127.0.0.1` endpoints are unreachable; you must use a tunnel or public reverse proxy.
- Requires a Cursor Pro account to use custom OpenAI API keys.
- No one-click **Connect** or **Disconnect** in the dashboard; settings are managed inside Cursor's UI.
