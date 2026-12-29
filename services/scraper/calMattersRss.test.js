const assert = require("node:assert/strict");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const feed = "https://calmatters.org/feed/";
const page2 = feed + "?paged=2";
const article = "https://calmatters.org/economy/technology/2026/12/example-story/";
const other = "https://calmatters.org/justice/2026/12/other-story/";
const photo = "https://i0.wp.com/calmatters.org/wp-content/uploads/2026/12/example-photo.jpg";
const featured = photo + "?fit=1024%2C696&ssl=1";
const widest = photo + "?w=2000&ssl=1";
const escape = value => value.replaceAll("&", "&amp;");
const figure = (src = featured, srcset = widest + " 2000w") =>
  `<figure><img src="${escape(src)}" srcset="${escape(srcset)}" width="1024" class="attachment-rss-image-size wp-post-image"></figure>`;
const item = (url = article, html = figure()) =>
  `<item><link>${escape(url)}</link><content:encoded><![CDATA[${html}]]></content:encoded></item>`;
const rss = items => `<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel>${items}</channel></rss>`;

function setup({ first = rss(item()), second = rss(item()), budget = 2, status = 200, type = "application/rss+xml" } = {}) {
  const calls = [];
  let articles = 0;
  let charges = 0;
  const options = {
    publisherOnly: true, allowRssFallback: false, maxTransientRetries: 0,
    remainingPublisherRequests: () => budget - charges,
    takePublisherRequest: () => {
      if (charges >= budget) return false;
      charges++;
      return true;
    },
    resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchImpl: async (url, request) => {
      calls.push({ url, request });
      if (url === feed) return new Response(first, { status, headers: { "content-type": type } });
      if (url === page2) return new Response(second, { headers: { "content-type": "application/rss+xml" } });
      throw new Error("Unexpected fetch target");
    },
    fetchArticleImageImpl: async () => { articles++; return ""; },
  };
  return {
    resolve: (url = article) => imageSource({ url, sub: "politics" }, options),
    assertRequests(expected) {
      assert.deepEqual(calls.map(({ url }) => url), expected);
      assert.equal(charges, expected.length);
      assert.equal(articles, 0);
      for (const { request } of calls) {
        assert.equal(request.method || "GET", "GET");
        assert.equal(request.redirect, "manual");
      }
    },
  };
}

async function assertMiss(options, expected = [feed]) {
  const run = setup(options);
  assert.equal(await run.resolve(), "");
  run.assertRequests(expected);
}

test("CalMatters caches an exact nested article match on the first feed page", async () => {
  const tracked = article + "?utm_medium=rss&utm_source=base_feed";
  const run = setup({ first: rss(item(tracked)) });
  assert.equal(await run.resolve(article.slice(0, -1) + "?ref=share"), widest);
  assert.equal(await run.resolve(), widest);
  assert.equal(await run.resolve(article + "?p=123"), "");
  assert.equal(await run.resolve(article + "#other"), "");
  run.assertRequests([feed]);
});

test("CalMatters reads and caches the second page after a valid first-page miss", async () => {
  const run = setup({ first: rss(item(other)) });
  assert.equal(await run.resolve(), widest);
  assert.equal(await run.resolve(), widest);
  run.assertRequests([feed, page2]);
});

test("CalMatters stops before page two on a blocked, unrecognized, or ambiguous first page", async () => {
  for (const options of [
    { status: 403 },
    { type: "text/html" },
    { first: rss("") },
    { first: rss(item(article.replace("calmatters.org", "calmatters.example"))) },
    { first: rss(item(other) + item() + item(article, "")) },
    { first: rss(item().replace("</link>", `</link><link>${other}</link>`)) },
    { first: rss(item(other) + item(article, "<p>No featured photo</p>")) },
  ]) {
    await assertMiss(options);
  }
});

test("CalMatters requires an exact story and the original featured asset", async () => {
  const first = rss(item(other));
  const wrongSection = article.replace("/economy/technology/", "/justice/");
  const wrongDate = article.replace("/2026/12/", "/2026/11/");
  await assertMiss({ first, second: rss(item(wrongSection) + item(wrongDate)) }, [feed, page2]);

  const offsite = featured.replace("i0.wp.com", "i0.wp.com.example");
  const wrongPublisher = featured.replace("/calmatters.org/", "/other.example/");
  for (const unsafe of [offsite, wrongPublisher, featured.replace("https:", "http:")]) {
    await assertMiss({ first: rss(item(article, figure(unsafe))) });
  }
  const unrelated = widest.replace("example-photo.jpg", "different.jpg");
  const run = setup({ first: rss(item(article, figure(featured, unrelated + " 2400w"))) });
  assert.equal(await run.resolve(), featured);
  run.assertRequests([feed]);
});

test("CalMatters charges each feed lookup against the existing request budget", async () => {
  const first = rss(item(other));
  await assertMiss({ first, budget: 1 }, [feed]);
  await assertMiss({ first, budget: 0 }, []);
});
