# 0004 Web client without a build step

## Context

The example page needs one form, one result panel, a comparison and a statement. The repository had no web client and no bundler. The page must never compute an official result, must load no external font, media or script, and must stay easy to audit.

## Decision

The page is plain HTML, one stylesheet and small scripts in `web/`, served by the same Node process as the API. There is no framework and no build step.

- Each page is sent with a Content-Security-Policy that allows only same-origin scripts, styles and requests. There is no inline script, inline style or event handler attribute, so the policy needs no `unsafe-inline`.
- Scripts build the DOM with `textContent`. Server strings are never parsed as markup.
- Every figure on screen comes from an API response. The browser formats microdollars as dollars, converts the typed budget to microdollars with exact string math, and derives two display-only values: the width of the progress rail and the "2 of 3" sent count in the comparison.
- The planned steps come from `GET /api/example/scenario`, not from a copy in the page.
- STIX Two Text and Inter are named first in the font stacks but are not shipped. Without them installed, the page uses Georgia and the system sans.

## Consequences

- Nothing to compile, so the files in the repository are the files the browser runs.
- No component model. If the client grows past a few screens, this decision should be revisited.
- Browser tests drive an installed Chrome through `playwright-core`. Without Chrome they are reported as skipped, and the evidence run treats a skipped case as not run.
