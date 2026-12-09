# Logo kit

The identity of Allegedly Autonomous, ready to use: the wordmark, the seal mark and a cover image. Nothing here is a new design. The wordmark is what the site's header and footer draw ("allegedly" in a serif italic, "AUTONOMOUS" in a heavy grotesk), and the seal is the site's `SealMark` (five hairline rings, 72 ticks, the words "ALLEGEDLY · BOUND TO AN OWNER · ON THE RECORD ·" set on a circle, a cross, and one yellow index mark).

Every SVG has all of its text converted to outlines. It has no `<text>`, names no font, and refers to nothing outside the file, so it renders the same where the fonts are not installed. The files are made by one script, [`apps/web/scripts/render-brand.mjs`](../../apps/web/scripts/render-brand.mjs), from the fonts the site ships. Running it again writes the same files.

```
pnpm install --frozen-lockfile
node apps/web/scripts/render-brand.mjs
```

## Which file is for what

"Light" means light artwork, for a dark background. "Dark" means dark artwork, for a light background.

| File                                                                  | Use it for                                                                                             |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `svg/wordmark-horizontal-light.svg`                                   | The wordmark on ink or any dark surface: a site header, a slide, a video                               |
| `svg/wordmark-horizontal-dark.svg`                                    | The wordmark on paper or any light surface: a document, a poster                                       |
| `svg/mark-seal-light.svg`, `svg/mark-seal-dark.svg`                   | The seal alone, square, on a dark or a light surface                                                   |
| `svg/cover-1920x1080.svg`                                             | The cover image, as a vector                                                                           |
| `png/wordmark-horizontal-light-512.png` and `-1024.png`               | The light wordmark, 512 or 1024 px wide, on a transparent background                                   |
| `png/wordmark-horizontal-light-512-on-ink.png`, `-1024-on-ink.png`    | The same on the ink background `#0D0D0B`, for a form that does not take transparency                   |
| `png/wordmark-horizontal-dark-512.png` and `-1024.png`                | The dark wordmark, 512 or 1024 px wide, on a transparent background                                    |
| `png/wordmark-horizontal-dark-512-on-paper.png`, `-1024-on-paper.png` | The same on the paper background `#ECE7DC`                                                             |
| `png/mark-seal-light-512.png` and `-1024.png`                         | The seal, 512 by 512 or 1024 by 1024 px, transparent: an avatar, a submission form's logo field        |
| `png/mark-seal-light-512-on-ink.png`, `-1024-on-ink.png`              | The seal on the ink background: the safest choice for an avatar, which a platform may crop to a circle |
| `png/mark-seal-dark-512.png` and `-1024.png`                          | The dark seal, transparent                                                                             |
| `png/mark-seal-dark-512-on-paper.png`, `-1024-on-paper.png`           | The dark seal on paper                                                                                 |
| `png/cover-1920x1080.png`                                             | A 1920 by 1080 cover: a video thumbnail, a submission page, a social header                            |

The wordmark files are 4.98 times as wide as they are tall, and include their clear space.

## Colours

| Name    | Value     | Use                                                                                |
| ------- | --------- | ---------------------------------------------------------------------------------- |
| Ink     | `#0D0D0B` | The background; the artwork on a light surface                                     |
| Paper   | `#ECE7DC` | The text and the artwork on a dark surface; the light background                   |
| Yellow  | `#E8B931` | The accent: the seal's index mark, tags and the stamp. One accent, and only yellow |
| Refused | `#D0675A` | A refusal or a revoked agent, in the app. Not part of the logo; never decoration   |
| Verdict | `#8FB98B` | An accountable verdict, in the app. Not part of the logo; never decoration         |

Also used in the cover: graphite `#8C877C` and `#B0AB9F` for secondary text, and the hairline colour `#2A2925`. Flat fills only: no gradient, no glow, no shadow.

## Fonts

| Face                          | Where                                                           | Licence                   |
| ----------------------------- | --------------------------------------------------------------- | ------------------------- |
| Instrument Serif, italic      | "allegedly"                                                     | SIL Open Font License 1.1 |
| Schibsted Grotesk, weight 900 | "AUTONOMOUS", and the cover's headline                          | SIL Open Font License 1.1 |
| IBM Plex Mono                 | The words on the seal's ring, the cover's small text, the stamp | SIL Open Font License 1.1 |

The faces are self-hosted on the site from the `@fontsource` npm packages. The SIL Open Font License allows converting the glyphs of a font to outlines and using them in a logo; it asks that the font itself is not sold on its own, and the kit contains no font file, only drawn shapes.

## Clear space and minimum size

- **Clear space.** Keep the height of the capital "A" of "AUTONOMOUS" free on every side of the wordmark. The SVG and PNG wordmarks already include it, so place them edge to edge against nothing, not edge to edge against other artwork. Keep the seal's own margin (it is inside the square) and add the same amount around it.
- **Minimum size.** The wordmark: 160 px wide on screen, or 40 mm in print. Below that, use the seal. The seal: 24 px as an icon. Below about 96 px the words on its ring stop being legible and become texture; that is by design, and the rings and the yellow mark still read.
- **Do not** recolour the wordmark (paper or ink only), stretch it, set it in another face, add a shadow or a gradient, put the seal's ring text in another language, or place the wordmark on a busy image. The yellow is for the index mark and tags, not for the lettering.
- **Which wordmark.** The site also draws two alternative wordmarks in its code; this kit is the first one, the one the header and the footer use.
