# HUMAN-SETUP · Human-Only Prerequisites (Pre-B00 → B13)

Every action in this file requires a human (accounts, billing, installs, physical devices).
Coding agents verify each item just-in-time and halt if it is missing. Never commit secrets:
real values go only into gitignored `.env.local`.

## 1 · Local toolchain (before B00)

| # | Action | Verify | ~Time |
| :-: | :-- | :-- | :-- |
| 1 | Install Git, Node `>= 22.0.0`, npm `>= 10.0.0` | `node -v && npm -v && git --version` | 15 min |
| 2 | Windows only: `git config --global core.autocrlf false` and `core.longpaths true`; confirm Git Bash / WSL2 | `git config --get core.autocrlf` | 5 min |
| 3 | `git init -b main`; create a public GitHub repo (topic `relate`); `git remote add origin <url>` | `git remote -v` | 10 min |
| 4 | Approve the upstream `PokeAPI/api-data` commit SHA for the submodule pin | `git ls-remote https://github.com/PokeAPI/api-data.git HEAD` | 5 min |
| 5 | Calendar the hackathon cut-lines (Dec 9 L3, Dec 10 14:00/18:00 CET, Dec 11 22:00 CET, Dec 17 lock) | agreed with the team | 5 min |

## 2 · Ollama Cloud (before B03a/B03b)

1. Create an account at `ollama.com`, subscribe to **Pro**, generate an API key.
2. Put `OLLAMA_API_KEY=` in `.env.local`.
3. Confirm access to `deepseek-v4.1-flash`, `gpt-oss:120b`, and `gemma4`.

Verify: a minimal `curl https://ollama.com/api/chat` call with the key returns a completion.

## 3 · RunPod (before B04a/B04b)

1. Create a RunPod account, add a payment method and credits.
2. Generate an SSH key and a RunPod API key.
3. Test: launch the cheapest On-Demand `1x RTX 4090 (24 GB)` pod, run `nvidia-smi`, then **Terminate** it (not Stop).

## 4 · Cloudflare R2 + Netlify (split by block)

**4a · R2 bucket + S3 token (before B04a/B04b, needed for training-artifact staging):**
1. Create the R2 bucket and configure CORS.
2. Create a bucket-scoped S3 token (Object Read & Write).
3. Fill `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`,
   `R2_STAGING_PREFIX=staging` in `.env.local`.

Verify: `aws s3 ls --endpoint-url $R2_ENDPOINT`.

**4b · R2 Custom Domain + CORP Transform Rule + Netlify (before B07a1/B07b):**
1. Bind the Custom Domain (`assets.pokebreeder.app`) and add the **Response Header Transform Rule**
   emitting `Cross-Origin-Resource-Policy: cross-origin`.
2. Set `VITE_R2_PUBLIC_URL` in `.env.local`.
3. Netlify: create an account, import the GitHub repo via the Netlify GitHub App (no PAT),
   set the build env vars, trigger the first production deploy.

Verify: `curl -I https://<r2-domain>` shows `CORP: cross-origin`; `npx netlify status`.

## 5 · llama.cpp (before B05)

Install `llama.cpp` (`llama-server` / `llama-cli`) from a prebuilt release, `winget`, or `brew`.
Verify: `llama-server --version`. Optionally pre-download `Qwen/Qwen3.5-0.8B` weights
(`HF_TOKEN` only if the repository is gated).

## 6 · Devpost, devices & demo (before B12/B13)

1. Create a Devpost account and register for the Relate hackathon; save the rules.
2. Reserve test hardware: Desktop Chrome/Edge, macOS Safari, a physical iPhone,
   Android/WebView, and a friend's clean second laptop. Record owner and date per device.
3. Plan the `<= 2:00` demo video (script agreed with the human owner, recording, upload,
   incognito URL check).

Verify: registration confirmation, device calendar, and a playable video URL.

## 7 · `.env.local` lifecycle

Copy `.env.example` to `.env.local` as keys arrive. Verify `git check-ignore .env.local`
prints a rule and `git status --short` shows no env file. Rotate or revoke leaked keys.
