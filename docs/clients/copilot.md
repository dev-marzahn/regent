# GitHub Copilot

Point GitHub Copilot Chat in VS Code at Elizabeth's Proxy (`regent`) via the companion VS Code extension. Base URL, API key and model names: [Client Tools](README.md).

## Configuration

GitHub Copilot uses guided setup in **CLI Tools** (there is no automatic **Connect** button):

1. In VS Code, open **Extensions** (`Cmd+Shift+X` / `Ctrl+Shift+X`), search for **9Router for Github Copilot** (`hotrungnhan.9router-for-github-copilot`), and install it.
2. Open the Command Palette (`Cmd+Shift+P` / `Ctrl+Shift+P`), run **`9Router: Configure Server`**, and enter:
   - **Server URL:** `http://localhost:20128/v1`
   - **API Key:** `YOUR_REGENT_API_KEY`
3. Open **Copilot Chat**, click the model picker at the bottom, choose **Manage Models...**, and check the models you want to use.

## Known limits

- Requires VS Code and the third-party `hotrungnhan.9router-for-github-copilot` extension (which still uses the upstream `9Router` command name in VS Code).
- No one-click **Connect** or **Disconnect** in the dashboard; change or clear the server URL from the VS Code Command Palette.
- If the API key has a model/combo allow-list, only allowed models appear under **Manage Models...**.
