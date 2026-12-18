Keep application `<template id>` elements in streamed frame HTML

Frame navigations, reloads and `<Frame src>` loads that stream HTML no longer remove the page's own `<template id>` elements. The server now marks the templates it streams for nested frames with `data-rmx-frame`, and the client lifts only those. Streamed frames also apply HTML that follows a complete template without waiting for the stream to end.
