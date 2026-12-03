Speed up multipart uploads when part headers span multiple chunks. Headers at the configured `maxHeaderSize` now parse consistently even when the header delimiter spans chunks.
