# Choosing a gateway

## Run the gateway yourself

- **Elizabeth's Proxy (Regent):** To evaluate the dashboard before connecting a provider, try the [demo](DEMO.md). For a team deployment, check the [key handoff workflow](SHARING.md), [access controls](SECURITY.md) and [setup instructions for your client](clients/README.md).
- **[9Router](https://github.com/decolua/9router):** Choose the upstream project if you want to install its CLI from npm and follow its releases directly. Regent [identifies the upstream revision it uses](../package.json) under `forkedFrom`.
- **[LiteLLM Proxy](https://docs.litellm.ai/docs/proxy/quick_start):** Choose this if you want to define your model list in a YAML configuration file and run the proxy from the LiteLLM CLI or Docker.

## Use a hosted gateway

With **[OpenRouter](https://openrouter.ai/docs/quickstart)**, you point your client at OpenRouter's API instead of running a gateway. Check which requests you can send to a hosted service before choosing this option.
