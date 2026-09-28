import { describe, expect, it } from "vitest";
import { replyIntentUrl, searchUrl } from "../src/browser-controller.js";

describe("search url", () => {
  it("encodes operators and selects the latest tab", () => {
    expect(searchUrl("lang:en (AI OR LLM) min_faves:500", "top")).toBe("https://x.com/search?q=lang%3Aen%20(AI%20OR%20LLM)%20min_faves%3A500&src=typed_query");
    expect(searchUrl("agents", "latest")).toBe("https://x.com/search?q=agents&src=typed_query&f=live");
  });
});

describe("reply intent url", () => {
  it("binds the composer to the exact tweet id", () => {
    expect(replyIntentUrl("2103845129429590109")).toBe("https://x.com/intent/post?in_reply_to=2103845129429590109");
  });
});
