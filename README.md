# FixIt

FixIt is a troubleshooting website with a real OpenAI Responses API assistant. The API key stays in the local Node server and is never sent to the browser.

## Run locally

1. Install Node.js 18 or newer.
2. Copy `.env.example` to `.env`.
3. Replace `add_your_api_key_here` with an API key from your OpenAI API project. Do not put the key in `static/` or commit `.env`.
4. In this folder, run:

   ```powershell
   npm start
   ```

5. Open `http://127.0.0.1:4173`.

The default model is `gpt-6-luna`, selected for focused troubleshooting at lower token rates. Change `OPENAI_MODEL` in `.env` if your API project uses a different model. Restart the server after changing `.env`.

API requests use your configured OpenAI API project and may incur usage charges. Set a project usage limit before sharing the app.

## Privacy and behavior

- Chat messages are kept in page memory only and are cleared when the page reloads.
- FixIt sends the recent chat turns to the OpenAI API to generate each answer. API response state is sent with `store: false`.
- FixIt does not save troubleshooting replays or send browser scan data automatically.
- The assistant provides instructions. It cannot operate the device or claim it applied a fix.
- The API key is read by the server from `.env`; do not expose it in browser code or public repositories.

The local server binds to `127.0.0.1`. A public deployment needs a protected server-side key, HTTPS, user authentication, and stronger abuse controls before it is exposed to the internet.
