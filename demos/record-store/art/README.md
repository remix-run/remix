# Record Store Art

Manifests for the demo's generated assets.

- [`record-images.json`](https://github.com/remix-run/remix/blob/main/demos/record-store/art/record-images.json) tracks the prompts and references for the record artwork.
- [`record-audio.json`](https://github.com/remix-run/remix/blob/main/demos/record-store/art/record-audio.json) tracks each album preview's prompt and links to the full song on Suno.

## Audio Previews

The clips in [`public/audio`](https://github.com/remix-run/remix/tree/main/demos/record-store/public/audio) are 30-second excerpts of songs generated with [Suno](https://suno.com) on a Pro plan and downloaded through Suno. Their use is governed by [Suno's Terms of Service](https://suno.com/terms). As of the revision dated August 10, 2026, those terms say:

- Suno assigns its rights in the output to Pro and Premier accounts.
- Output downloaded through Suno on a paid plan may be used commercially, and that right continues after the subscription ends.
- Suno gives no warranty that output is unique or does not infringe anyone else's rights.
- The metadata Suno adds to a download must not be removed to hide where the output came from.
- Output must not be used to train AI models.

The clips are included only so this demo can be run. They are not covered by the repository's MIT license, so do not reuse them outside this demo.
