# Decryption server

This server runs next to your model. It decrypts the requests Regent encrypts for a custom endpoint, forwards them to a local server such as `llama-server`, and encrypts the replies. First read [what the encryption doesn't hide](../docs/SECURITY.md#what-the-encryption-doesnt-hide).

Start the local server with an API key (`llama-server --api-key`). Anyone who has the public key can encrypt a request, and the decryption server passes the API key on without checking it.

Copy this folder to the machine that runs the model and run the commands of one of the next two sections in it.

## With Docker

This example expects the local server in a container named `llama`, listening on port 8080 on all of the container's addresses.

```bash
docker build -t regent-sealed-server .
docker run --rm -v regent-sealed-keys:/keys regent-sealed-server node generate-key.js
docker network create llm
docker network connect llm llama
docker run -d --name sealed-server --network llm -p 8090:8090 \
  -v regent-sealed-keys:/keys -e LOCAL_SERVER=http://llama:8080 regent-sealed-server
```

The second command prints the public key and saves the private key in the volume `regent-sealed-keys`. If your host runs only one container, put both servers in it and follow the steps without Docker.

## Without Docker

You need Node.js 24 or later. This example expects the local server at `http://127.0.0.1:8080`, the default of `llama-server`.

```bash
npm install
node generate-key.js
HOST=0.0.0.0 node server.js
```

The second command prints the public key and saves the private key in the file `private-key`. Leave out `HOST=0.0.0.0` if an HTTPS proxy on the same machine forwards to the server.

## Settings

| Variable           | Default                                                | Sets                                                          |
| ------------------ | ------------------------------------------------------ | ------------------------------------------------------------- |
| `LOCAL_SERVER`     | `http://127.0.0.1:8080`                                | where decrypted requests go: an `http` address without a path |
| `HOST`             | `127.0.0.1`, in the Docker image `0.0.0.0`             | the address to listen on                                      |
| `PORT`             | `8090`                                                 | the port to listen on                                         |
| `PRIVATE_KEY_FILE` | `private-key`, in the Docker image `/keys/private-key` | the file with the private key                                 |
| `PRIVATE_KEY`      |                                                        | the private key itself, used instead of the file              |

## Make a new key pair

`generate-key.js` never overwrites a key. Delete the private key file, run it again, restart the server and [set the new public key in Regent](#set-the-public-key-in-regent). In between, requests fail. With Docker:

```bash
docker run --rm -v regent-sealed-keys:/keys regent-sealed-server rm /keys/private-key
docker run --rm -v regent-sealed-keys:/keys regent-sealed-server node generate-key.js
docker restart sealed-server
```

Without Docker, stop the server, then:

```bash
rm private-key
node generate-key.js
HOST=0.0.0.0 node server.js
```

## Set the public key in Regent

Give the server an HTTPS address, because the API key travels in a header, outside the encrypted body. Then use the dashboard or the API.

### In the dashboard

1. Open **Providers** and, with the list toggle on **In use**, click **Add OpenAI-compatible endpoint** or **Add Anthropic-compatible endpoint**.
2. Enter a **Name** and a **Model prefix**. **Base URL** is the server's HTTPS address with `/v1` at the end, **API key** is the local server's API key, and **Public key** is the key `generate-key.js` printed.
3. Click **Test first**. Regent sends a test request encrypted with the key. If the server can't decrypt it, the error shows under **Public key**.
4. Click **Create endpoint**. The endpoint's page shows the tag **Encrypted**.

For an embedding model, open **Media Providers**, then **Embeddings**, and click **Add custom embedding**. Enter a **Name**, a **Prefix** and the **Public key**, and replace the prefilled **Base URL**, which is OpenAI's, with the server's HTTPS address with `/v1` at the end. **Check** sends a test request to that address and needs the local server's API key and a model ID. It doesn't save that API key: add it on the endpoint's page after you click **Create**.

To add or change the key of an existing endpoint, click **Edit** on its page (**Edit endpoint** for a custom embedding), fill in **Public key** and click **Save**. To turn the encryption off, click **Remove** beside the key, then **Save without encryption**.

### With the API

Sign in to Regent:

```bash
REGENT=http://localhost:20128
curl -sS -c regent-cookies "$REGENT/api/auth/login" -H "Content-Type: application/json" \
  -d '{"password":"YOUR_DASHBOARD_PASSWORD"}'
```

Check the key. The answer is `{"valid":true}` or names the problem:

```bash
curl -sS -b regent-cookies "$REGENT/api/provider-nodes/validate" -H "Content-Type: application/json" \
  -d '{"type":"openai-compatible","apiType":"chat","baseUrl":"https://llm.example.com/v1","apiKey":"YOUR_LOCAL_SERVER_KEY","encryptionPublicKey":"YOUR_PUBLIC_KEY"}'
```

Create the endpoint, then add the local server's API key to it. `ENDPOINT_ID` is the `id` in the first answer:

```bash
curl -sS -b regent-cookies "$REGENT/api/provider-nodes" -H "Content-Type: application/json" \
  -d '{"type":"openai-compatible","apiType":"chat","name":"My server","prefix":"box","baseUrl":"https://llm.example.com/v1","encryptionPublicKey":"YOUR_PUBLIC_KEY"}'
curl -sS -b regent-cookies "$REGENT/api/providers" -H "Content-Type: application/json" \
  -d '{"provider":"ENDPOINT_ID","name":"My server","apiKey":"YOUR_LOCAL_SERVER_KEY"}'
```

Clients use the model `box/<model>`. For the Responses API, set `apiType` to `responses`. For the types `anthropic-compatible` and `custom-embedding`, leave `apiType` out. The check of a `custom-embedding` key also needs a `modelId`, the name of an embedding model on your server, and its answer adds `method` and `dimensions` to `"valid":true`.

To change an existing endpoint, get its `id` and settings from `GET /api/provider-nodes` and send them back with the key:

```bash
curl -sS -b regent-cookies -X PUT "$REGENT/api/provider-nodes/ENDPOINT_ID" -H "Content-Type: application/json" \
  -d '{"apiType":"chat","name":"My server","prefix":"box","baseUrl":"https://llm.example.com/v1","encryptionPublicKey":"YOUR_PUBLIC_KEY"}'
```

An empty `encryptionPublicKey` turns the encryption off. Without the field, the key stays as it is.

Delete the file `regent-cookies` when you are done: it signs in to your dashboard.
