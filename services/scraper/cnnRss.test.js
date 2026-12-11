const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const feed = "https://feeds.cnn.com/feed/faurecia/all.rss";
const article = "https://www.cnn.com/2026/12/11/politics/example-story";
const secondArticle = "https://www.cnn.com/2026/12/11/business/another-story";
const cover = "https://media.cnn.com/api/v1/images/stellar/prod/photo.jpg?c=16x9&q=h_540,w_960";
const alternate = "https://media.cnn.com/api/v1/images/stellar/prod/other.jpg";
const headers = values => ({ get: name => values[name.toLowerCase()] || null });
const content = (url, width) => `<media:content medium="image" type="image/jpeg" url="${url}" width="${width}" />`;
const item = (url, media) => `<item><link>${url}</link>${media}</item>`;
const response = items => ({
  ok: true, status: 200, headers: headers({ "content-type": "application/rss+xml" }),
  body: Readable.from([`<rss><channel>${items}</channel></rss>`]),
});
const scheduled = {
  publisherOnly: true, allowRssFallback: false, maxTransientRetries: 0, maxRedirects: 1,
  resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
};

test("CNN feed matches exact article paths, prefers wide images, and shares a bounded refresh", async () => {
  const requests = [];
  let remaining = 1;
  const options = {
    ...scheduled,
    takePublisherRequest: () => remaining > 0 && Boolean(remaining--),
    fetchImpl: async (url, request) => {
      requests.push(url);
      assert.equal(url, feed);
      assert.equal(request.redirect, "manual");
      return response(
        item(article + "?cid=partner", content(alternate, 480) + content(cover.replace("&", "&amp;"), 960) +
          content("https://preview.redd.it/image.jpg", 2000)) +
        item(secondArticle, content(alternate, 960))
      );
    },
  };
  assert.deepEqual(await Promise.all([
    imageSource({ url: article.replace("www.cnn.com", "edition.cnn.com") + "/index.html?source=share" }, options),
    imageSource({ url: secondArticle }, options),
  ]), [cover, alternate]);
  assert.equal(await imageSource({ url: article + "-other" }, options), "");
  assert.deepEqual(requests, [feed]);
});

test("an unmatched CNN feed falls back to the article within the same request budget", async () => {
  const requests = [];
  let remaining = 2;
  const image = await imageSource({ url: article }, {
    ...scheduled,
    takePublisherRequest: () => remaining > 0 && Boolean(remaining--),
    fetchImpl: async url => {
      requests.push(url);
      if (url === feed) return response(item(secondArticle, content(cover, 960)));
      return { ok: false, status: 302, headers: headers({ location: "https://www.reddit.com/story" }) };
    },
  });
  assert.equal(image, "");
  assert.equal(remaining, 0);
  assert.deepEqual(requests, [feed, article]);
});

test("CNN RSS misses advertise HTTP/1.1 for CNN article requests within the same budget", async () => {
  const requests = [];
  const redirected = "https://cnn.com.publisher.example/story";
  let remaining = 3;
  const image = await imageSource({ url: article }, {
    ...scheduled,
    takePublisherRequest: () => remaining > 0 && Boolean(remaining--),
    fetchImpl: async (url, request) => {
      const agent = request.agent(new URL(url));
      assert.equal(typeof agent.options.lookup, "function");
      requests.push([url, agent.options.ALPNProtocols]);
      if (url === feed) return response(item(secondArticle, content(cover, 960)));
      if (url === article) return { ok: false, status: 302, headers: headers({ location: redirected }) };
      return {
        ok: true, status: 200, headers: headers({ "content-type": "text/html" }),
        body: Readable.from([`<meta property="og:image" content="${alternate}">`]),
      };
    },
  });
  assert.equal(image, alternate);
  assert.deepEqual(requests, [
    [feed, undefined], [article, ["http/1.1"]], [redirected, undefined],
  ]);
  assert.equal(remaining, 0);
});
