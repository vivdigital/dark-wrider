#!/usr/bin/env python3
"""Build a Chrome Web Store / unpacked zip of the extension."""
import os
import zipfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
OUT = os.path.join(ROOT, "dark-wrider.zip")
INCLUDE = [
    "manifest.json",
    "background.js",
    "content.js",
    "shared.js",
    "popup.html",
    "popup.js",
    "review-prompt.js",
    "popup.css",
    "README.md",
    "LICENSE",
    "CHANGELOG.md",
    "icons/icon16.png",
    "icons/icon32.png",
    "icons/icon16-off.png",
    "icons/icon32-off.png",
    "icons/icon48.png",
    "icons/icon128.png",
    "_locales/en/messages.json",
    "_locales/es/messages.json",
    "_locales/pt_BR/messages.json",
    "_locales/de/messages.json",
    "_locales/fr/messages.json",
    "_locales/ja/messages.json",
]


def main():
    if os.path.exists(OUT):
        os.remove(OUT)
    with zipfile.ZipFile(OUT, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for rel in INCLUDE:
            path = os.path.join(ROOT, rel)
            if not os.path.isfile(path):
                raise SystemExit(f"missing {rel}")
            zf.write(path, rel)
    print("wrote", OUT)


if __name__ == "__main__":
    main()
