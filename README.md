# DecodeRx

Medication lookup by name, imprint code, photo or voice, answered by Claude Haiku 4.5 on Amazon Bedrock as a structured medication card.

## Live demo

https://api.codetrend.com/decoderx/

## Overview

DecodeRx is a small Flask application that turns a medication name, an imprint code (for example `AMLO-10`), a photo of a label or pill, or a spoken query into a consistent reference card: purpose, composition, typical dosing, side effects, interactions, storage, cost notes and related medications. Each active compound links to [MoleScope](https://molescope.codetrend.com) for a 3D view of the molecule.

The interesting part is the contract with the model. The card is not free text: the model is forced to call a single tool whose JSON schema is marked `strict`, so every response has the same shape and every field is filled. The browser renders that JSON itself and escapes every value, so model output never reaches the page as raw HTML.

## How it works

```mermaid
flowchart LR
    U[Browser] -->|name or code| E["/api/explain"]
    U -->|photo, resized in browser| I["/api/identify_pill"]
    U -->|Web Speech API transcript| E
    I -->|Claude vision: read name or imprint| N[normalize]
    E --> N
    N --> RL{per-IP rate limit}
    RL --> B["Claude Haiku 4.5 on Bedrock<br/>forced tool call, strict schema"]
    B -->|medication_info JSON| U
    U -->|escaped render| C[Medication card]
    C -->|compound links| M[MoleScope 3D viewer]
```

1. Text and voice queries go to `/api/explain`. Voice uses the browser's Web Speech API; DecodeRx receives only the transcript, never audio.
2. Photos are downscaled in the browser (max side 1600 px, JPEG) before upload, then corrected for EXIF orientation and capped at 1568 px on the server. Claude vision reads the most prominent name or imprint code; that text then goes through the same lookup path.
3. Input is normalized (allowed characters, 60-character cap, `AMLO10` becomes `AMLO-10`) and checked against a sliding-window per-IP limit.
4. The lookup calls Bedrock with `tool_choice` pinned to the `medication_info` tool. Unrecognized input comes back with `recognized: false` and is returned as a 404.

## Features

- Lookup by medication name or imprint code
- Photo scan of packaging, labels or pills (Claude vision), with client-side resizing for mobile networks
- Voice search through the browser Web Speech API (hidden where the browser does not support it)
- Structured output: one strict JSON schema drives the whole card, including up to six related medications (brand, generic, same class, alternative)
- Client-side rendering with HTML escaping of all model output
- Per-IP rate limiting of model calls (default 30 per hour)
- Compound links to the MoleScope 3D molecule viewer
- Read aloud (speech synthesis), copy to clipboard, and recent-lookup history in local storage
- Deep links: `?search=<name>` runs a lookup on load (used by HeartWave to link medications here)

## Tech stack

- AI: Claude Haiku 4.5 on Amazon Bedrock (`anthropic[bedrock]` SDK), Claude vision, strict tool schema for structured output
- Backend: Python, Flask, Pillow, Gunicorn
- Frontend: vanilla JavaScript, Bootstrap 5, Web Speech API
- Hosting: AWS EC2 behind Nginx, Bedrock access through the instance role (no stored API keys)

## Project structure

```
DecodeRx/
  application.py        Flask app: routes, tool schema, Bedrock calls, rate limit
  requirements.txt
  Procfile              gunicorn entry point
  templates/index.html  Page shell
  static/js/app.js      Search, photo resize, voice, escaped rendering, history
  static/css/styles.css
  .env.example
```

## Getting started

Prerequisites:

- Python 3.10 or newer
- AWS credentials in the default chain (for example `aws configure` or `AWS_PROFILE`) with `bedrock:InvokeModel` permission and access to Claude Haiku 4.5 in the chosen region. The default model ID is the US cross-region inference profile `us.anthropic.claude-haiku-4-5-20251001-v1:0`.

```bash
python -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env             # adjust region, model or rate limit if needed
python application.py            # http://localhost:5000
```

The page template sets `<base href="/decoderx/">` because production is served under that path. For a local run at the site root, change it to `<base href="/">` in `templates/index.html`.

Production runs under Gunicorn: `gunicorn application:application`.

## Known limitations

- AI-generated reference information. It can be wrong and is not medical advice.
- The rate limiter is in memory and per process, so with several Gunicorn workers the effective limit is approximate.
- Voice search depends on browser support for the Web Speech API (Chrome, Edge and Safari; not Firefox).
- Photo identification only reads visible text (names or imprint codes); it does not identify a pill by shape or color.

> **About this repository.** This is a public snapshot of a project I develop privately. It was published with credentials, account identifiers and private data removed, so its history starts at publication.

## Author

Built by Efraim Hernandez · https://efraprojects.com
