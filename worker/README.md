# The Worker with the keys

`worker.js` is a Cloudflare Worker that holds the OpenRouter keys, so the app works without
pasting one. Each kind of request has its own key, so OpenRouter shows what each one costs.
It can also read and edit this repository with a GitHub token. It fits in Cloudflare's free plan.

| Secret | What it's for |
| --- | --- |
| `PASSWORD_...` | Lets one person use the Worker, like `PASSWORD_ANNA`. At least 10 characters. `PASSWORD` alone works too |
| `LLM_KEY` | The responses in the threads |
| `STT_KEY` | Speech to text. Can be missing |
| `TTS_KEY` | Text to speech. Without it the app has no voice |
| `GITHUB_TOKEN` | A fine-grained token for this repository only, with Contents set to read and write. Can be missing, and then only the files can't be read or edited |

The keys and the passwords are only in Cloudflare, never in this repository. The app's page is
public, and so is the Worker's address. The passwords keep strangers out, and a credit limit on
each key caps the damage if it ever leaks.

## Setup

1. On [OpenRouter](https://openrouter.ai/settings/keys), a key each for the LLM, STT and TTS, with a credit limit.
2. In the [Cloudflare dashboard](https://dash.cloudflare.com), Compute > Workers & Pages > Create application > Start with Hello World! > Deploy.
3. In that Worker, Edit code: all of `worker.js` in place of what's there, then Deploy.
4. Settings > Variables and Secrets > Add: the secrets from the table, each with the type Secret, then Deploy.
5. The Worker's address (`https://….workers.dev`, without a slash at the end) as `WORKER` in `index.html`, the only address the app sends the password to. A new Worker only works on the branches that have its address.

## In each browser, once

The Worker's own address (`https://….workers.dev`) lists every branch with a published page and
opens the one you pick. It starts on main, and `?branch=ui` at the end of the address starts it on
another branch. In the app, Sign in asks for the password once. The app keeps it in the browser's
storage for daveedlernen.github.io, so it works on every branch. It's never put in an address, so
it isn't in the browser's history. If something's wrong with a key, the sign-in says so.

Deleting or changing somebody's password locks out only that person, and their app asks for the
password again. The keys are shared, so OpenRouter shows what everybody used together.
A change to `worker.js` only counts after step 3 again.

## What the app can ask

| Request | What it does |
| --- | --- |
| `GET /key` | Whether each key works, and what it has spent today, this week, this month and in all |
| `POST /chat/completions`, `/audio/transcriptions`, `/audio/speech` | Passed on to OpenRouter with that kind's key. When OpenRouter refuses over money, the answer says why |
| `POST /function` | `{ function, input, model }`: runs a premium AI function. The Worker adds that function's instructions, which are only in `worker.js`, and asks OpenRouter with `LLM_KEY`. The functions are `seed`, `skeptic` and `terms` |
| `GET /files` | Every file on the edit branch, or on main before the first edit |
| `GET /file?path=…` | One file's text |
| `POST /edit` | `{ path, old, new, message }`: replaces `old` with `new`, or creates the file when `old` is empty, and commits it to `lichtenwriter-edits`. Files in `.github/workflows` can't be changed |
