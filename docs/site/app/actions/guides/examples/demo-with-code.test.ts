import * as assert from "remix/assert";
import { describe, it } from "remix/test";

import { loadDemoSource } from "./demo-with-code.tsx";

describe("loadDemoSource()", () => {
  it("highlights demo source with light-dark() Shiki colors", async () => {
    let demoUrl = new URL("./05-interactivity/public/basic-counter.demo.tsx", import.meta.url);
    let html = await loadDemoSource(demoUrl);

    assert.match(html, /<pre class="shiki shiki-themes github-light github-dark"/);
    assert.match(html, /style="color:light-dark\(/);
    assert.doesNotMatch(html, /style="color:#/);
  });
});
