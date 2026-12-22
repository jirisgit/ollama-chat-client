# Comparing models

`npm run bench` gives every chat model on your Ollama server the same tests and builds one page from the results:
which model is best at what, how long each takes, and every answer to read. It is made to run overnight.

```
npm run bench -- --until 07:30
```

It starts no test after 7:30 and then builds `benchmark/suite-report.html`. Run the same command the next night to go
on where it stopped: results are saved after every test, and finished ones are skipped. Ctrl+C stops it after saving.

| Option | What it does |
|---|---|
| `gemma3:4b qwen3:4b` | only these models |
| `--test code-csvstats` | only this test (repeatable) |
| `--mode off` or `--mode on` | only reasoning off or on |
| `--judge <model>` | another judge for open answers, `gpt-oss:20b` by default |
| `--no-judge` | leave open answers unjudged; a later run with a judge grades them |
| `--fresh` | start over |
| `--until HH:MM` | start no test after this time |

`npm run bench:report` builds the page again from the saved results, for example after you change how scores are
counted. Both files are yours and ignored by git.

## What it needs

- Docker, for the coding tests. The code runs in a sealed container without network, as with project tasks.
- The judge model on the Ollama server.
- A computer that doesn't go to sleep, and an Ollama server nobody else uses during the run, as that distorts the
  timings. Ollama or Docker may be gone for up to three hours: the run waits and goes on.

## The tests

| Kind | Test | Scored by |
|---|---|---|
| Coding | A Python function, and a command-line script, each with tests of its own | hidden tests |
| Knowledge | Ten facts | code |
| Knowledge | Explaining how strangers agree on a secret in public, for a 16-year-old | rules and key points, and the judge |
| Reasoning | Four puzzles with one right answer each | code |
| Writing | An essay on whether a promise to yourself is a real promise | rules, and the judge |
| Following instructions | JSON with exact rules, and three sentences with constraints | code |
| Translation | A letter from English to Czech and to German, and one from Czech to English | you |

Models that can reason run twice, with reasoning off and on, so you see what reasoning buys and what it costs. All
models run with reasoning off first, so a short night still compares all of them. Base models and embedding models are
left out, as they can't chat.

How each score is counted is at the bottom of the page. The tests are in `benchmark/suite/tests.ts`. Changing a prompt
measures that test again for every model, as the old answers would no longer compare.

## The page

- **Which model for which job:** for each kind of work, the best result and the quickest one within 10 points of it.
- **All models:** scores per kind of work, your translation ratings, the [agent check](agent.md#which-models-can-do-it)
  if you ran it, time for all tests, speed, size and how much of the model fits in graphics memory. Click a heading to
  sort.
- **Score against time** and **where the time goes**, including how long models reason before they answer.
- **Every test:** its prompt, a table of all results, and each answer with its checks, test output, the judge's grades
  and reasons, and the model's reasoning.

Filters at the top hide reasoning modes or show only some models. Rate translations from 1 to 5 under each one: the
page keeps your ratings in the browser. **Save my ratings to a file** downloads them; put the file next to the results
as `benchmark/suite-ratings.json`, and the next page has them built in.

## How long it takes

On a GPU with little memory, where larger models run partly on the processor, one model takes between 15 minutes and
about two hours for all tests, depending on its speed and on how long it reasons; an answer stops after 12 minutes.
The judge takes two to three minutes per open answer. Seventeen models, ten of them twice, take about 20 to 25 hours,
so three nights. The first one or two cover every model with reasoning off.

`npm run bench -- <model>` with one model is a quick way to see how long a night will take.
