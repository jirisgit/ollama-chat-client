# Letting a model work on a project

A model can also carry out a task in a project folder. It works on a copy inside a sealed Docker container, and you
decide whether its changes reach your files. This runs from the command line and needs Node 24, git and
[Docker](docker.md) with Linux containers.

```
npm run agent -- run ../my-project --model gpt-oss:20b --setup "npm ci" --check "npm test" --allow src --task "Fix the rounding in src/price.ts"
npm run agent -- show <id>
npm run agent -- apply <id>
```

| | What is controlled |
|---|---|
| **In** | A copy of the folder without ignored files, dependencies, links and files that usually hold secrets (`.env`, keys). `--include` narrows it further, and `npm run agent -- inputs <folder>` lists it without starting anything. Model settings and the random seed are fixed |
| **Inside** | Commands run only in the container. It sees the copy and no other files, has no network after `--setup`, is limited to 4 GB of memory and 4 CPUs, and is frozen except while a command runs |
| **Out** | One patch. Changes outside `--allow`, links and secret files are thrown away before the check runs, so the check tests exactly what you get |

The program runs `--check` itself and gives the model up to two more tries if it fails. Without a check, the result is
marked as not verified. Changed tests are pointed out, because a model can make a check pass by weakening the test.

Each task leaves a record in `~/.ollama-agent/tasks/<id>`: `inputs.json` (files, settings and first messages),
`transcript.json`, `result.json` and `changes.patch`.

## Which models can do it?

```
npm run agent:check
npm run agent:check -- gpt-oss:20b qwen3.5:9b
```

Gives each model with tool support the same four small tasks: find a function, fix one line, change two files, and fix
a failing test. Results go to `benchmark/agent-results.json`, and finished ones are skipped next time (`--fresh` starts
over). Each task has a limit of 15 steps and 8 minutes. One try per task is a rough guide, not a ranking.

## Things to know

- `--setup` runs code from your project and its packages with network access. That includes the internet, your computer
  and your local network, so only use it with projects you would also install normally. It ends before the model starts.
- The model gets 16,384 tokens of context, or less if it supports less. Keep tasks small and name the files if you can.
- The model itself runs on your Ollama server, which receives the files the model reads.
- The container can't limit how much disk space the copy takes up.
- Secret files are recognised by name. A password inside an ordinary source file is copied like any other text.
- Read the patch before you apply it. Once applied, the code runs with your rights, not in the container.
- Only models with tool support work. Run several tasks with a model before you rely on it.

`npm run agent -- --help` lists all options.
