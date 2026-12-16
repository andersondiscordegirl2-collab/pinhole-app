# Pinhole Horror app

A phone app (installable web app) for the Pinhole Horror channel: daily YouTube numbers, automatic tips, plus lessons, to-dos and story ideas written by Claude.

- `index.html`: the app. Claude edits the `todos`, `learnt` and `ideas` lists and the headline.
- `data/stats.json`: today's numbers, written every morning by the robot (`.github/workflows/daily.yml` running `scripts/youtube-stats.mjs`). Don't edit by hand.
- `scripts/youtube-stats.mjs`: a copy of the same script in the main film repo; keep them the same.
- Needs the GitHub secret `YOUTUBE_API_KEY` (a read-only YouTube Data API key) and Pages set to "GitHub Actions".
