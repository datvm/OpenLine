# OpenLine Cloudflare Pages (cf-pages)

Prebuilt Blazor WASM for the Cloudflare Pages project `openline` (custom domain `openline.lukevo.com`).

This repository uses the SHA-256 Git object format. Cloudflare Pages Git integration only clones SHA-1 repos, so production deploys use Direct Upload (`wrangler pages deploy`) from this branch, not a Git-connected Pages build.

- `web/` is `dotnet publish` output of `OpenLine.WebClient` (`wwwroot`).
- Production branch name for the Pages project is `cf-pages`.
- GitHub Actions `.github/workflows/pages.yml` deploys on push when `CLOUDFLARE_API_TOKEN` is set as a repo secret.
