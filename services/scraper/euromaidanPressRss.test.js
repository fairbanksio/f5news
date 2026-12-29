const assert = require("node:assert/strict");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const article = "https://euromaidanpress.com/2026/12/21/example-story/";
const feed = "https://euromaidanpress.com/feed/";
const pageTwo = feed + "?paged=2";
const newerArticle = article.replace("/21/example-story/", "/22/another-story/");
const image = "https://euromaidanpress.com/wp-content/uploads/2026/12/example.webp";
const small = image.replace(".webp", "-800x500.webp");
const markedImage = (src = small, extra = "") =>
  `<img width="800" height="500" src="${src}" class="attachment-large size-large wp-post-image" ${extra}/>`;
const item = (content = `<p>${markedImage()}</p><p>Article text</p>`, link = article) =>
  `<item><link>${link}</link><content:encoded><![CDATA[${content}]]></content:encoded></item>`;
const rss = items => `<rss xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel>${items}</channel></rss>`;

function setup({ body = rss(item()), second = rss(item()), budget = 2, status = 200 } = {}) {
  const requests = [];
  let charges = 0;
  let articles = 0;
  const options = {
    publisherOnly: true, allowRssFallback: false, maxTransientRetries: 0,
    remainingPublisherRequests: () => budget - charges,
    takePublisherRequest: () => {
      if (charges >= budget) return false;
      charges += 1;
      return true;
    },
    resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchImpl: async (url, request) => {
      requests.push(url);
      assert.equal(request.redirect, "manual");
      const headers = { "content-type": "application/rss+xml" };
      if (url === feed) return new Response(body, { status, headers });
      if (url === pageTwo) return new Response(second, { headers });
      throw new Error("Unexpected fetch target");
    },
    fetchArticleImageImpl: async () => { articles += 1; return ""; },
  };
  return { requests, get charges() { return charges; }, get articles() { return articles; },
    resolve: (url = article, sub = "worldnews") => imageSource({ sub, url, title: "Example Story" }, options) };
}

async function miss(options, requests = [feed]) {
  const run = setup(options);
  assert.equal(await run.resolve(), "");
  assert.deepEqual(run.requests, requests);
  assert.equal(run.charges, requests.length);
  assert.equal(run.articles, 0);
}

test("Euromaidan Press caches exact scheduled covers with one publisher charge", async () => {
  const run = setup();
  assert.equal(await run.resolve(), small);
  assert.equal(await run.resolve(article + "?ref=share", "politics"), small);
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.charges, 1);
  assert.equal(run.articles, 0);
});

test("Euromaidan Press caches page two after an eligible first-page miss", async () => {
  const sameDay = newerArticle.replace("/22/", "/21/");
  for (const oldest of [newerArticle, sameDay]) {
    const later = newerArticle.replace("/22/another-story/", "/23/later-story/");
    const run = setup({ body: rss(item(undefined, later) + item(undefined, oldest)) });
    assert.equal(await run.resolve(), small);
    assert.equal(await run.resolve(article + "?ref=share", "politics"), small);
    assert.deepEqual(run.requests, [feed, pageTwo]);
    assert.equal(run.charges, 2);
    assert.equal(run.articles, 0);
  }
});

test("Euromaidan Press selects the largest safe featured image srcset candidate", async () => {
  const srcset = `${small} 800w, ${image} 1600w, https://outside.example/cover.webp 2400w`;
  const run = setup({ body: rss(item(`<p>${markedImage(small, `srcset="${srcset}"`)}</p>`)) });
  assert.equal(await run.resolve(), image);
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.charges, 1);
  assert.equal(run.articles, 0);
});

test("Euromaidan Press requires the exact RSS article link", async () => {
  for (const link of [article.replace("example-story", "different-story"), article.replace("/21/", "/20/"),
    article.replace("euromaidanpress.com", "foreign.example")]) {
    await miss({ body: rss(item(undefined, newerArticle)), second: rss(item(undefined, link)) }, [feed, pageTwo]);
  }
});

test("Euromaidan Press skips duplicate matches and incomplete items at the feed limit", async () => {
  const other = item(undefined, newerArticle);
  await miss({ body: rss(item() + item()) });
  await miss({ body: rss(other + item("<p>No lead image</p>") + item()) });
  await miss({ body: rss(other + item().replace("</link>", `</link><link>${newerArticle}</link>`)) });
  await miss({ body: rss(item().replace("</item>", " ".repeat(256 * 1024) + "</item>")) });
});

test("Euromaidan Press skips page two when page one fails, lacks coverage, or uses the last request", async () => {
  const body = rss(item(undefined, newerArticle));
  const olderArticle = newerArticle.replace("/22/", "/20/");
  await miss({ body, status: 403 });
  await miss({ body: rss("") });
  await miss({ body: rss(item("<p>No lead image</p>", newerArticle)) });
  await miss({ body: rss(item(undefined, newerArticle) + item(undefined, olderArticle)) });
  await miss({ body, budget: 1 });
  await miss({ body, budget: 0 }, []);
});

test("Euromaidan Press rejects unmarked inline and foreign featured images", async () => {
  for (const content of [
    `<p><img src="${image}" width="1600" /></p>`,
    `<p>Article text</p><p>${markedImage()}</p>`,
    `<p><img src="${image}" class="attachment-large size-large" /></p>`,
    ...[image.replace("https:", "http:"), image.replace("euromaidanpress.com", "foreign.example"),
      image.replace("euromaidanpress.com", "euromaidanpress.com.example"),
      image.replace("euromaidanpress.com", "user@euromaidanpress.com"),
      image.replace("euromaidanpress.com", "euromaidanpress.com:8443"),
      image.replace("/wp-content/uploads/", "/other/")].map(src => `<p>${markedImage(src)}</p>`),
  ]) {
    await miss({ body: rss(item(undefined, newerArticle) + item(content)) });
  }
});
