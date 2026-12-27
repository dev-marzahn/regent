# Share Regent with a Teammate

Give a teammate their own Elizabeth's Proxy (`regent`) API key with a budget cap, check their usage, and rotate or revoke the key when needed. Your upstream provider keys stay in Regent.

## Before you start

[Connect a provider](../README.md), review [provider terms](SECURITY.md#provider-terms-and-sharing) and complete the [hardening checklist](SECURITY.md#hardening-checklist). Choose a URL your teammate can reach. For a tunnel, open **Endpoint & Key → Who can reach it** and check **Public URL** or **Tailnet**. If locked, check the [tunnel requirements](SECURITY.md#dashboard-and-host-boundaries).

## 1. Create a key

1. Open **Endpoint & Key** in the sidebar.
2. Check that **Every request needs a key** is turned on.
3. In the **Keys** section, click **New key**.
4. Enter a **Name** that identifies your teammate (for example `Team share`), then click **Create key**.
5. Click the copy button on the new key card to copy the key.

_(Optional)_ To restrict which models or combos this key can call, toggle **Limit models** on the key card, confirm **Limit models**, and click **Add model or combo** to pick the allowed models or combos. Requests for any unlisted model fail with HTTP `403`.

## 2. Set a budget

1. On the teammate's key card, click **Set budget**.
2. Choose a **Period**: **Daily** (resets at `00:00 UTC`) or **Monthly** (resets on the 1st of the month at `00:00 UTC`).
3. Fill in one or more limits: **Spend limit (USD)**, **Token limit**, or **Request limit**.
4. Leave **Warn at (%)** at `80` (or enter up to three percentages, such as `50, 80`). If you configured email alerts in **Settings**, you can also add their address in **Customer email (optional)**.
5. Turn on [**Hard stop**](SECURITY.md#api-key-isolation) and keep **Enforced** on.
6. Click **Save budget**. The key card then shows a bar with the percentage used, and below it the amounts and the UTC reset time. With several limits, the bar shows the one with the highest percentage.

The word after the percentage says how the budget stands:

| Word               | Meaning                                                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| **On track**       | Usage is below the lowest **Warn at (%)** percentage, or below the limit if you set none.                                 |
| **Near the limit** | Usage has reached the lowest **Warn at (%)** percentage.                                                                  |
| **Blocked**        | Usage has reached the limit and the key's requests are refused. Click **Edit** to raise the limit, or wait for the reset. |
| **Limit reached**  | Usage is at exactly 100%, but this budget refuses nothing because **Hard stop** or **Enforced** is off.                   |
| **Over the limit** | Usage is past 100%, but this budget refuses nothing because **Hard stop** or **Enforced** is off.                         |

## 3. Hand the key over

Send your teammate the [client settings](clients/README.md) over a private channel.

They can verify access with one `curl` call, replacing the URL, the placeholder key `YOUR_API_KEY`, and the placeholder model `openai/gpt-4o-mini` with the values you sent:

```bash
curl http://localhost:20128/v1/chat/completions \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "openai/gpt-4o-mini",
    "messages": [{"role": "user", "content": "Say hello."}]
  }'
```

Look for the model's reply. For `budget_exceeded`, check the budget on the key card and the one for all keys under **Settings → Budget**.

## 4. Watch their usage

1. Open **Usage** in the sidebar. Check **Live traffic** for recent activity. Requests rejected at the key gate never reach the usage handler. Without request logs, the fallback list lacks latency details.
2. Pick a time window and click your teammate's key under **By key**. The **Requests**, **Est. cost**, token totals, **Trend**, and **By model** breakdown narrow to that key (the **Live traffic** list itself stays unfiltered).

To let your teammate check their spend, enable **Settings → Customer view** and ask them to enter their key at `/customer`. See [what they can see](SECURITY.md#api-key-isolation).

## 5. Rotate or revoke the key

For remote chat requests with a paused or deleted key and no CLI token, expect `401` with `API key required for remote API access`.

- **Pause temporarily:** on **Endpoint & Key**, toggle the switch at the top-right of the key card and confirm **Pause key**. Switch it back on to restore access.
- **Let them rotate it:** with **Customer view** on, your teammate can open `/customer`, click **Rotate key** under **Your key**, and confirm. Copy the replacement before closing the dialog. The old key stops working; the replacement keeps its name, model limits, budget and usage history. See [rotation limits](SECURITY.md#api-key-isolation).
- **Rotate it yourself without downtime:**
  1. Click **New key**, create a replacement key, and set the same **Limit models** and **Set budget** rules on the new card.
  2. Send the new key to your teammate so they can update their tool configuration.
  3. Once traffic moves to the new key on **Usage**, click **Delete** on the old key card and confirm **Delete key** (or pause it first if you want a grace window).
- **Revoke permanently:** click **Delete** at the bottom of the key card and confirm **Delete key**.
