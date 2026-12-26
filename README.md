# Ollama Chat Client

A small web app for chatting with models on your own [Ollama](https://ollama.com) server, on this computer or another
one. Each tab is its own chat with its own model, and every answer shows how long it took. A model can also work on a
project folder: on a copy, inside a sealed container, and you decide which changes you take over.

![A chat with a code answer and its timings](docs/chat.png)

## Start

You need [Node.js](https://nodejs.org) 24 or newer and an Ollama server.

```
git clone https://github.com/jirisgit/ollama-chat-client.git
cd ollama-chat-client
npm ci
npm start
```

Then open <http://localhost:4620>. If Ollama can't be reached or has no models, the setup opens by itself. You can open
it later with the gear button.

1. **Connection:** finds Ollama on this computer and in your Tailscale network, or takes an address you type, and tests it.
2. **Models:** shows what is installed, searches ollama.com and downloads models to your Ollama server. The button with the
   boxes opens this later.
3. **Docker:** optional, only for letting a model work on a project folder.

<img src="docs/setup.png" alt="The second setup step with search results for models" width="640">

More help:

- [Connecting to Ollama](docs/ollama.md): another computer, Tailscale, the API, common problems
- [Installing Docker](docs/docker.md): Windows, macOS, Linux, common problems
- [Letting a model work on a project](docs/agent.md): what is isolated and what isn't
- [Comparing models](docs/benchmark.md): the overnight test suite and its page

The setup saves the address as `OLLAMA_URL` in `.env`, which git ignores. You can also set it by hand, see `.env.example`.
To use another port than 4620, set the environment variable `PORT`.

## What the times mean

| Label | Meaning |
|---|---|
| Bold time | From pressing send to the end of the answer |
| waited … for model | Loading the model, including queueing behind another model. Hidden under 0.5 s |
| first token after | From pressing send to the first output, so it includes any waiting |
| generated in | From first to last token, reasoning included. Compare models with this or tokens/s |
| tokens/s | Generation speed as reported by Ollama |

Chats send their requests in parallel, but the Ollama server decides how many it works on at once
(`OLLAMA_NUM_PARALLEL` per model, `OLLAMA_MAX_LOADED_MODELS` and available memory across models).

Chats are stored in the browser's local storage. Closing a tab deletes its chat; the undo button next to
the tabs brings it back until the page is reloaded.

Code blocks in answers have a copy button in their top-right corner (shown on hover). The download button in
the header saves the open chat as a Markdown file, with reasoning in a collapsed `<details>` section.

## Files and images

The paperclip next to the model picker attaches files. You can also drop files onto the message box or paste them.

- **Text files** (Markdown, plain text, code, JSON, CSV, up to 1 MB) are put in front of your message as
  `<file name="…">` blocks, so the model reads them as context. Ollama silently cuts off a prompt that is
  longer than the model's context window (`num_ctx`), so very long files may be only partly read.
- **Images** go to vision models, which have an eye icon in the model list. Images are scaled down to at most
  1536 px on the long side before sending. If a chat with images no longer fits in browser storage, it is
  saved without them.

Attachments are sent again with every later message in the chat, as Ollama keeps no history of its own.

## Let a model work on a project

Open **Projects** at the top, choose a folder and describe one small task. The model gets a copy of the folder inside a
Docker container without network access. You can watch each step, read the changes, and then apply them or not. Nothing
changes in your folder before that, and you can take applied changes out again. If the result is only partly right,
**Continue this task** starts a follow-up with what you write.

![A finished task with its result and the changed lines](docs/project.png)

It needs git, [Docker](docs/docker.md) and a model that can use tools. You can also choose to work without Docker, but
then the model's commands run directly on your computer with nothing to isolate them. The same works from the command line. See
[docs/agent.md](docs/agent.md).

## Compare models

```
npm run bench -- --until 07:30
```

Gives every chat model the same tests overnight: coding with hidden tests, knowledge, reasoning puzzles, an essay,
following instructions, and translations you rate yourself. The result is one page to look up which model to use for
which job, with scores, time and every answer. See [docs/benchmark.md](docs/benchmark.md).

For a quick speed comparison, one question per model:

```
node benchmark/run.mjs
node benchmark/report.mjs
```

The first command saves timings and answers to `benchmark/results.json`. Models already in that file are skipped: add
`--fresh` to start over, or name models to measure only those. The second command turns the file into
`benchmark/report.html`. Don't use the Ollama server during a run, as that distorts the timings. These files are yours
and ignored by git.

## Privacy and security

- The app sends your chats to your Ollama server and nowhere else. It has no accounts and no tracking.
- Searching for models sends your search words to ollama.com. Nothing is sent there until you search.
- The app only accepts connections from the computer it runs on, and refuses requests from other web sites.
- Models can only be downloaded from the computer the app runs on. The app can't delete models.
- The Projects view also only works on the computer the app runs on. It reads the folder you choose, and only writes to it
  when you press the button that applies or takes out changes. If you choose to work without Docker, the model's commands
  are not isolated and could reach any of your files. **New folder** makes one empty folder where you are.
- Ollama itself has no password. Anyone who can reach its port can use it. Don't make the port reachable from the internet.

## Development

```
npm run dev     # development server, opens the browser
npm run lint
npm run build
npm test        # container tests are skipped if Docker isn't running
```

## Code

- `src/lib/ollama.ts`: model list and answer streaming
- `src/lib/chats.ts`: chats, timing and storage
- `src/lib/attachments.ts`: reads attached files and images and puts them into the request
- `src/lib/export.ts`: turns a chat into Markdown and downloads it
- `src/components/`: the interface; `ui/` holds the shadcn components
- `server/main.ts`: serves the built app; `server/http.ts` forwards requests to Ollama and answers the setup. The
  development server (`vite.config.ts`) uses the same code
- `server/library.ts`, `server/downloads.ts`: model search on ollama.com, and downloads
- `server/config.ts`, `server/setup.ts`: the saved address, and the checks behind the setup
- `server/task.ts`: runs one task from copy to patch; `server/cli.ts` is its command line, and `server/runs.ts` runs it for
  the Projects view
- `shared/diff.ts`: reads a patch, so the page can show it
- `server/snapshot.ts`: what goes in and what comes out
- `server/container.ts`: the sealed container; `server/local.ts` stands in for it without Docker
- `shared/images.ts`: the Docker images to choose from, and how one is picked automatically
- `server/workspace.ts`, `server/tools.ts`: path checks and the tools the model can call
- `server/loop.ts`, `server/ollama.ts`: the conversation with the model
- `benchmark/agent-check.ts`, `benchmark/agent-cases.ts`: the model check and its tasks
- `benchmark/suite/`: the test suite: `tests.ts` the tests, `run.ts` runs them, `score.ts` counts, `report.ts` builds the page

## Licence

Copyright (C) 2026 the Ollama Chat Client contributors

This program is free software under the [GNU Affero General Public License](LICENSE), version 3 or any later version. You
may use, change and share it. If you pass it on, changed or not, or let others use a changed version over a network, you
must offer them the source code under the same licence. It comes without any warranty.

The app links to its source code in every new chat. If you publish a changed version, point `SOURCE_URL` in
`src/components/chat-view.tsx` to your own code.

This is an independent project. It is not made or endorsed by Ollama.
