# Letting a model work on a project

A model can also carry out a task in a project folder. It works on a copy inside a sealed Docker container, and you
decide whether its changes reach your files. You need git, [Docker](docker.md) with Linux containers, and a model that can
use tools. It also works [without Docker](#without-docker), but then nothing is isolated.

## In the app

Open **Projects** at the top and fill in the form:

- **Project folder:** the form shows how many files the model would get, and which ones are left out. To start a new project, make an empty folder with **New folder** in **Browse**: the model then starts from scratch. Pick a **Docker image** below the folder, such as Python or Node, because an empty folder gives no hint.
- **Task:** one small, clear step. Name the files if you know them.
- **Check:** a command that only succeeds if the task is done, such as `npm test`. Optional. Without a check, the model
  has to write a test of its own and name its command when it finishes. The app runs that test, and if it fails, the
  model gets the output and two more tries. A test the model wrote is weaker than yours, so the result says which it was.
- **Preparation:** installs what the check needs, such as `npm ci`.
- **System packages** and **Virtual screen:** what the project needs to run, such as `ffmpeg` for a media converter. The
  app builds a Docker image with them the first time, which takes a few minutes and needs the network, and reuses it
  afterwards. With the virtual screen, programs with a window can run and be tested. In Python, an error in a Tkinter
  button handler then ends the program with exit code 70, instead of being printed while the program goes on, so a
  test that presses the button notices it. Message boxes print their text and answer OK or yes at once, and file
  dialogs return nothing, because nobody can click there and a test would otherwise wait forever. Packages work with images based on Debian or Ubuntu, such as
  `python:3.13-slim` or `node:24-slim`.
- **Limits and options:** which files may change, which files are copied, the Docker image and the time limit. The
  image list has Node, Python, Go, Rust and plain Linux, and **Other…** takes any image name. With **Automatic**, the app picks one from the project: from `package.json`, `requirements.txt`, `pyproject.toml`, `go.mod` or
  `Cargo.toml` in the top folder, or else from the kind of source file there are most of, so `src/main.py` gives
  `python:3.13-slim`. At the start the model is told which common programs the container has and which it lacks, such
  as Python or ffmpeg, and if a test needs one that is missing, it says so instead of working around it.

You can close the page while the model works, but not the app. One task runs at a time. When it is done, read the changes
and press **Apply to my folder**. If you edited the same lines in the meantime, nothing is written. **Take out again**
reverses it. **Run again** opens the form with the same values. A failed task that changed files has **Apply anyway**,
to take over its work as it is and try it yourself: nothing confirms that it works.

**Continue this task**, below a result, is for when it is only partly done or not right yet. Write what is missing,
and a follow-up task starts from where this one ended. The model gets a short summary of the earlier task: what it
was asked, what came of it, what it said and which files it changed. If you haven't applied the earlier result, the
follow-up's result contains both, so you apply only that one. If you have, the follow-up starts from your folder. A task
that ran out of time keeps the work it had done, so it can be continued too.

If a model writes a tool call that Ollama can't read, the model is told so and tries again. After three unreadable calls
in a row the task fails with that reason. If the text it wants to replace in a file isn't there, it is shown the lines
that come closest, so it can correct the edit without reading the file again.

## Without Docker

Set **Commands run** to **On this computer, without Docker**, or add `--local` on the command line. The model still works
on a copy, and the result is still a patch that you apply or not. But nothing is isolated:

- The model's commands run with your rights and without asking you first. They can read, change or delete any of your files, including
  the project itself and the secret files that are left out of the copy, and they can use the network.
- The model is told to stay in its copy and not to install anything. That is a request, not a barrier.
- There is no limit on memory or processors. A program that a command leaves running in the background may go on after the
  task, on Windows in particular.
- Environment variables whose names look like passwords or keys are not passed on. That is a precaution, not protection.

The project must run with what is installed on your computer, so the Docker image, system packages and virtual screen are not
available. On Windows, commands run in the `sh` that comes with Git for Windows. Use this only with a model and a project you trust, and prefer
Docker otherwise. Picking a folder you haven't used before with **Browse** switches back to Docker. Typing a path keeps the setting.

## On the command line

```
npm run agent -- run ../my-project --model gpt-oss:20b --setup "npm ci" --check "npm test" --allow src --task "Fix the rounding in src/price.ts"
npm run agent -- show <id>
npm run agent -- apply <id>              # --anyway also takes over the work of a failed task
npm run agent -- undo <id>
npm run agent -- run ../my-project --model gpt-oss:20b --follows <id> --task "wav files are still skipped"
npm run agent -- run ../converter --model gpt-oss:20b --image python:3.13-slim --package ffmpeg --screen --task-file task.md
```

The app also lists these tasks. `npm run agent -- --help` shows all options.

## How it is isolated

This is about tasks in a container. [Without Docker](#without-docker), "Inside" doesn't apply.

| | What is controlled |
|---|---|
| **In** | A copy of the folder without ignored files, dependencies, links and files that usually hold secrets (`.env`, keys). "Gets only" (`--include`) narrows it further, and `npm run agent -- inputs <folder>` lists it without starting anything. Model settings and the random seed are fixed |
| **Inside** | Commands run only in the container. It sees the copy and no other files, has no network after the preparation (`--setup`), is limited to 4 GB of memory and 4 CPUs, and is frozen except while a command runs |
| **Out** | One patch. Changes outside "May only change" (`--allow`), links and secret files are thrown away before the check runs, so the check tests exactly what you get |

The program runs the check itself and gives the model up to two more tries if it fails. Without a check, it runs the
test the model named in the same way. If the model names none, the result is marked as not checked. The image with
system packages is built by Docker with network access. The container that runs the model's commands is not. Changed tests are pointed out, because a model can make a check pass by weakening the test.

Each task leaves a record in `~/.ollama-agent/tasks/<id>`: `inputs.json` (files, settings and first messages),
`transcript.json`, `steps.json`, `result.json` and `changes.patch`. The record includes a copy of the project's files. Deleting
a task in the app deletes its record.

## Which models can do it?

```
npm run agent:check
npm run agent:check -- gpt-oss:20b qwen3.5:9b
```

Gives each model with tool support the same four small tasks: find a function, fix one line, change two files, and fix
a failing test. Results go to `benchmark/agent-results.json`, and finished ones are skipped next time (`--fresh` starts
over). Each task has a limit of 15 steps and 8 minutes. One try per task is a rough guide, not a ranking.

## Things to know

- The preparation runs code from your project and its packages with network access. That includes the internet, your computer
  and your local network, so only use it with projects you would also install normally. It ends before the model starts.
- The model gets 16,384 tokens of context, or less if it supports less. Keep tasks small and name the files if you can.
- The model itself runs on your Ollama server, which receives the files the model reads.
- The container can't limit how much disk space the copy takes up.
- Secret files are recognised by name. A password inside an ordinary source file is copied like any other text.
- Read the patch before you apply it. Once applied, the code runs with your rights, not in the container.
- Only models with tool support work. Run several tasks with a model before you rely on it.
