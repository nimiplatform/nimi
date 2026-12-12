# Write the App introduction for Home

Write the English introduction in `NIMI_APP.md` at the App root. Use peer `NIMI_APP.<lang>.md` files for other languages. Keep the English file even if the App's primary audience speaks another language.

Start with what the user can do today and the first action that produces a useful result. Explain required setup or sign-in, where relevant data goes, what is stored, important limits and where to get help. Use precise technical terms when the audience needs them. Check claims against the actual journey. A planned feature or a passing unit test alone cannot support a claim that the feature works.

Home displays inert Markdown. Use absolute HTTP(S) links. Relative links and anchors are not navigable, and images appear as alt text. Put repository setup, architecture, build and release commands and verification records in developer documentation.

`create` supplies a draft. Replace it with current product guidance and update it when behavior changes. `sync` never creates or rewrites introductions. `check` and `pack` reject missing, blank, invalid UTF-8, non-regular or oversized files (over 96 KiB), `NIMI_APP.en.md` and `metadata.readme`. There is no README fallback.
