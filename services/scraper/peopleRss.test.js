const assert = require("node:assert/strict");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const article = "https://people.com/example-council-funding-12345678";
const image = "https://people.com/thmb/fixture/filters:format(jpeg)/example-photo.jpg";
const feed = "https://feeds-api.dotdashmeredith.com/v1/rss/google/6bb3396f-8157-4dc5-8fcf-c1bd9d415be8";
const page2 = feed + "?page=2";
const item = (url = article, src = image, attrs = 'type="image/jpeg" medium="image"') =>
  `<item><title>Example Council Funding</title><link>${url}</link><media:content url="${src}" ${attrs}/></item>`;
const rss = (items, next = "") => `<?xml version="1.0"?><rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>People</title><link>https://people.com</link>${next ? `<atom:link rel="next" type="application/rss+xml" href="${next}"/>` : ""}${items}</channel></rss>`;
const other = "https://people.com/other-council-story-87654321";

function setup({ first = rss(item()), second = rss(item()), budget = 2, status = 200, type = "application/rss+xml" } = {}) {
  const requests = [];
  let articles = 0;
  const options = {
    publisherOnly: true, allowRssFallback: false,
    takePublisherRequest: () => requests.length < budget,
    resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchImpl: async (url, request) => {
      requests.push(url);
      assert.equal(request.method || "GET", "GET");
      assert.equal(request.redirect, "manual");
      assert.ok([feed, page2].includes(url), "Only the two approved feed URLs may be fetched");
      return { ok: status === 200, status, headers: new Headers({ "content-type": type }),
        text: async () => url === feed ? first : second };
    },
    fetchArticleImageImpl: async () => { articles += 1; return ""; },
  };
  return { requests, get articles() { return articles; },
    resolve: (url = article) => imageSource({ sub: "politics", url, title: "Example Council Funding" }, options) };
}

async function checkMiss(options, expected) {
  const run = setup(options);
  assert.equal(await run.resolve(), "");
  assert.deepEqual(run.requests, expected);
  assert.equal(run.articles, 0);
}

test("People caches exact first-page matches without article calls", async () => {
  const run = setup({ first: rss(item(), page2) });
  assert.equal(await run.resolve(article + "?tracking=fixture"), image);
  assert.equal(await run.resolve(), image);
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.articles, 0);
});

test("People caches the exact second-page match after a valid next link", async () => {
  const run = setup({ first: rss(item(other), page2) });
  assert.equal(await run.resolve(), image);
  assert.equal(await run.resolve(), image);
  assert.deepEqual(run.requests, [feed, page2]);
  assert.equal(run.articles, 0);
});

test("People matches older stories by full section and slug and skips unsupported paths", async () => {
  const older = "https://people.com/parents/example-family-story/";
  const run = setup({ first: rss(item(older)) });
  assert.equal(await run.resolve("https://people.com/parents/"), "");
  assert.deepEqual(run.requests, []);
  assert.equal(await run.resolve(older.replace("parents", "sports")), "");
  assert.equal(await run.resolve(older), image);
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.articles, 0);
});

test("People requires the whole article slug and ID to match", async () => {
  for (const url of [article.replace("funding", "housing"), article.replace("12345678", "12345679")]) {
    await checkMiss({ first: rss(item(url)) }, [feed]);
  }
});

test("People rejects unsafe or unsupported images", async () => {
  for (const src of [image.replace("people.com", "people.com.example"), image.replace("people.com", "user@people.com"),
    image.replace("https:", "http:"), image.replace("/thmb/", "/other/"), image.replace(".jpg", ".svg")]) {
    await checkMiss({ first: rss(item(article, src)) }, [feed]);
  }
  for (const attrs of ['type="image/png" medium="image"', 'type="image/jpeg" medium="video"', 'type="image/jpeg"']) {
    await checkMiss({ first: rss(item(article, image, attrs)) }, [feed]);
  }
});

test("People refuses malicious pagination and pagination without valid People items", async () => {
  for (const next of [page2.replace("feeds-api.dotdashmeredith.com", "evil.example"), feed + "?page=3",
    page2 + "&extra=1", page2.replace("https:", "http:"), page2 + "#fragment"]) {
    await checkMiss({ first: rss(item(other), next) }, [feed]);
  }
  for (const first of [rss("", page2), rss(item("https://evil.example/story-87654321"), page2),
    rss(item(other), page2).replace('rel="next"', 'rel="alternate"')]) {
    await checkMiss({ first }, [feed]);
  }
});

test("People misses, failures and denied budgets never fetch blocked articles", async () => {
  for (const options of [{ first: rss("") }, { first: rss(item(other), page2), second: rss(item(other)) },
    { budget: 0 }, { budget: 1, first: rss(item(other), page2) }, { status: 403 }, { status: 429 },
    { type: "text/html" }, { first: "not an RSS response" }]) {
    const expected = options.budget === 0 ? [] : options.second ? [feed, page2] : [feed];
    await checkMiss(options, expected);
  }
});
