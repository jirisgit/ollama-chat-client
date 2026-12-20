# Connecting to Ollama

## Ollama on this computer

1. Install Ollama from [ollama.com/download](https://ollama.com/download) and start it.
2. Start this app. The setup offers "This computer" and helps you download a first model.

## Ollama on another computer

By default Ollama only accepts connections from its own computer (`127.0.0.1`, port 11434). Do this on the computer that
runs Ollama:

**Windows**

1. Quit Ollama with its icon in the taskbar.
2. Search for "environment variables" in the Windows settings and choose "Edit environment variables for your account".
3. Create the variable `OLLAMA_HOST` with the value `0.0.0.0:11434`.
4. Start Ollama from the Start menu. If Windows asks, allow access for private networks only.

**macOS**

```
launchctl setenv OLLAMA_HOST "0.0.0.0:11434"
```

Then restart Ollama.

**Linux with systemd**

```
sudo systemctl edit ollama.service
```

Add these lines, save and close:

```
[Service]
Environment="OLLAMA_HOST=0.0.0.0:11434"
```

```
sudo systemctl daemon-reload
sudo systemctl restart ollama
```

Then enter the computer's name or address in the setup of this app, for example `http://192.168.1.20:11434`. A missing
`http://` or port is filled in.

> **Ollama has no password.** With `0.0.0.0`, everyone who can reach the port can use your models, and also delete them.
> Allow it only in a network you trust, and don't forward the port in your router.

### From outside your home: Tailscale

[Tailscale](https://tailscale.com) puts your own devices into a private network, so no port has to be open to the internet.
Install it on both computers and sign in with the same account. The setup then finds running Ollama servers by itself.
To type the address, use the full name that `tailscale status --json` shows as `DNSName`, such as
`http://ollama-pc.your-tailnet.ts.net:11434`.

## Downloading models

Open **Models** (the button with the boxes) to search [ollama.com](https://ollama.com/search), pick a version and download
it. The computer that runs Ollama downloads and stores the model, so it needs the internet connection and the disk space.

- The download goes on when you close the window or the page, but not when you stop this app. Downloading again continues
  where it stopped.
- As a rule of thumb, a model runs fastest if its size fits into the graphics memory of that computer.
- Ollama has no interface for searching, so the app reads the public pages of ollama.com. If those change and the search
  fails, type the exact name, such as `qwen3:4b`, and download it directly. `ollama pull qwen3:4b` in a terminal works too.
- To delete a model, run `ollama rm <name>` on that computer.

## Where the address comes from

The first one that is set counts:

1. the environment variable `OLLAMA_URL` (the setup can't change this one)
2. `OLLAMA_URL` in `.env`, which is what the setup saves
3. the environment variable `OLLAMA_HOST`
4. `http://127.0.0.1:11434`

## How the app talks to Ollama

The browser talks to this app's own server, which forwards to Ollama. So Ollama needs no `OLLAMA_ORIGINS` setting.

| Request | Used for |
|---|---|
| `GET /api/version` | testing the connection |
| `GET /api/tags` | the list of models and what they can do |
| `POST /api/chat` | chatting, streamed as one JSON object per line |
| `POST /api/pull` | downloading a model |
| `POST /api/show` | context size of a model, only for work on projects |

You can try the same from a terminal:

```
curl http://127.0.0.1:11434/api/chat -d '{"model": "qwen3:4b", "messages": [{"role": "user", "content": "Hello"}]}'
```

Each line holds a piece of the answer in `message.content`, or in `message.thinking` while the model reasons. The last line
has `"done": true` and the timings in nanoseconds. Ollama remembers nothing between requests, so the app sends the whole
chat each time. The full description is in the [Ollama API documentation](https://docs.ollama.com/api).

## Useful server settings

Set these like `OLLAMA_HOST` above, on the computer that runs Ollama.

| Variable | Meaning | Default |
|---|---|---|
| `OLLAMA_CONTEXT_LENGTH` | How much text a chat can hold, in tokens. Longer chats lose their beginning without a warning. More needs more memory | 4096 |
| `OLLAMA_KEEP_ALIVE` | How long a model stays in memory after use | 5 minutes |
| `OLLAMA_NUM_PARALLEL` | Requests one model answers at the same time | usually 1 |
| `OLLAMA_MAX_LOADED_MODELS` | Models in memory at the same time, if they fit | 3 per GPU |

Defaults are from the [Ollama FAQ](https://docs.ollama.com/faq) in December 2026 and may change.

## Common problems

| What you see | What to do |
|---|---|
| The computer answers, but Ollama doesn't | Start Ollama. If it runs on another computer, set `OLLAMA_HOST` there as shown above and restart Ollama |
| There is no computer with this name | Check the spelling. Is your VPN or Tailscale connected on both sides? |
| No answer | Is the other computer on and awake? Does its firewall allow port 11434? |
| Something answers, but it isn't Ollama | Check the port |
| The first answer takes long | The model is being loaded. The app shows this as "waited … for model" |
