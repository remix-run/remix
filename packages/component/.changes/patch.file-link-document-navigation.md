Open file links in the browser during top-level GET navigations. The browser follows redirects and preserves URL fragments. Use the `download` attribute for links intended to save a file and `data-rmx-document` for links that should go directly to the browser.

The frame still renders HTML, plain text, and responses with no content type. Named frames, explicit frame reloads, and non-GET submissions continue to render through the resolver.
