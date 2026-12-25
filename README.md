# Markdown Context Translator

A VS Code extension that adds contextual AI translation directly inside VS Code's **built-in Markdown Preview**.

## Features

- Works inside VS Code's native Markdown Preview (`Ctrl+Shift+V` / `Ctrl+K V`).
- Drag to select a word, phrase, or sentence (including selections spanning **bold**, links, or `inline code`).
- Click the **Translate** button that appears near your selection to request translation (selecting text alone never calls AI).
- Translates **only** the selected text while supplying the full surrounding paragraph(s) as context for accurate word sense and terminology.
- Displays the final translation in an in-preview popup with **Copy** and **Close** actions.
- Never modifies your Markdown source file and does not persist notes or translation history.

## Requirements

- VS Code `1.95.0` or newer (verified on desktop VS Code `1.151.1` on Windows).
- An active VS Code Language Model provider (such as GitHub Copilot) signed in and enabled.
  - On first use, VS Code may prompt you to grant this extension permission to access the Language Model API.

## Settings & Commands

- `markdownContextTranslator.targetLanguage` (default: `Simplified Chinese`) — target language for translations.
- `markdownContextTranslator.preferredModelId` (default: empty) — preferred VS Code Language Model ID. Takes precedence over `preferredModelFamilies` when set.
- `markdownContextTranslator.preferredModelFamilies` (default: `["gpt-4.1", "gpt-4o", "gpt-4o-mini"]`) — ordered list of preferred model families used when `preferredModelId` is empty.
- `markdownContextTranslator.closeOnOutsideClick` (default: `true`) — automatically close the translation popup when clicking outside of it.
- `markdownContextTranslator.triggerDotSize` (default: `7`, range `4–18`) — diameter in pixels of the trigger dot shown near selected text.
- `markdownContextTranslator.popupPlacement` (`above` | `below`, default: `above`) — preferred position of the translation popup relative to the selected text.
- Command: **Markdown Context Translator: Select AI Model** — pick from available `vscode.lm` models.

## Supported & Excluded Content

- **Supported:** paragraphs, headings, list items, blockquotes, table cells, and selections spanning inline formatting/code. Cross-paragraph selections send all involved complete blocks as context (and reject with a message if the combined prompt exceeds the model's input token budget rather than truncating).
- **Excluded:** fenced/indented code blocks and text inside the translator popup itself.

## Development

```bash
npm install
npm run typecheck
npm run build
npm test
npm run lint
npm run package
```

## Debugging & Manual Smoke Test

1. Open this folder in VS Code and press `F5` (uses `.vscode/launch.json`).
2. Open any `.md` file and open the built-in Markdown Preview (`Ctrl+Shift+V` or `Ctrl+K V`).
3. Drag to select a word or sentence in a paragraph and click **Translate**.
4. Confirm the loading popup appears and updates with the contextual translation, **Copy** copies the translation, **×** / `Esc` closes the popup, and the Markdown file remains unmodified.
