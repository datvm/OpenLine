# OpenLine Cloudflare Pages (`cf-pages`)

Prebuilt Blazor WASM for the Cloudflare Pages project `openline` (`https://openline.lukevo.com`).

- Production branch of the Pages project is **`cf-pages`**, GitHub-sourced from `datvm/OpenLine`.
- `web/` is `dotnet publish` output of `OpenLine.WebClient` (`wwwroot`). Build command is empty; output directory is `web`.
- `wrangler.jsonc` sets `pages_build_output_dir` to `web`.
- Pushes to this branch deploy via Cloudflare Pages Git integration (not Direct Upload).
