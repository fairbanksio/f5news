const assert = require("node:assert/strict");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const feed = "https://www.sciencenews.org/feed";
const article = "https://www.sciencenews.org/article/example-moss-survey";
const otherArticle = "https://www.sciencenews.org/article/example-fern-survey";
const image = "https://media.sciencenews.org/wp-content/uploads/sites/2/2026/12/121226_Moss-survey_main.jpg?w=800";
const otherImage = image.replace("Moss", "Fern");
const oddCheck = "2026-12-27T03:36:00-08:00";
const evenCheck = "2026-12-27T02:36:00-08:00";
const linkTag = url => `<link>${url}</link>`;
const enclosure = (url = image, type = "image/jpeg") => `<enclosure url="${url}" length="149261" type="${type}"/>`;
const thumbnail = (url = image) => `<media:thumbnail url="${url}"/>`;
const item = ({ links = linkTag(article), media = thumbnail() + enclosure() } = {}) =>
  `<item><title>Example Moss Survey</title>${links}${media}</item>`;

function setup({ items = item(), budget = 1, status = 200 } = {}) {
  const requests = [];
  let charges = 0;
  const options = {
    publisherOnly: true,
    allowRssFallback: false,
    maxTransientRetries: 0,
    takePublisherRequest: () => {
      if (charges >= budget) return false;
      charges += 1;
      return true;
    },
    resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchImpl: async (url, request) => {
      requests.push(url);
      assert.equal(request.redirect, "manual");
      const xml = `<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel>${items}</channel></rss>`;
      return url === feed
        ? new Response(xml, { status, headers: { "content-type": "application/rss+xml" } })
        : new Response(`<meta property="og:image" content="${otherImage}">`, { headers: { "content-type": "text/html" } });
    },
  };
  return {
    requests,
    get charges() { return charges; },
    resolve: (url = article, thumbnailQualityCheckedAt, sub = "news") =>
      imageSource({ url, sub, thumbnailQualityCheckedAt }, options),
  };
}

async function rssMiss(options) {
  const run = setup(options);
  assert.equal(await run.resolve(), "");
  assert.equal(await run.resolve(article, oddCheck), "");
  assert.deepEqual(run.requests, options.budget === 0 ? [] : [feed]);
  assert.equal(run.charges, options.budget === 0 ? 0 : 1);
}

test("Science News reuses one feed and matches articles across tracking and trailing slashes", async () => {
  const otherItem = item({ links: linkTag(otherArticle + "/"), media: thumbnail(otherImage) + enclosure(otherImage) });
  const run = setup({ items: item() + otherItem });
  assert.equal(await run.resolve(article + "/?tracking=fixture"), image);
  assert.equal(await run.resolve(otherArticle, oddCheck, "worldnews"), otherImage);
  assert.equal(await run.resolve(article + "-summary"), "");
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.charges, 1);
});

test("Science News rotates to the article on a later check within budget", async () => {
  for (const budget of [0, 1]) {
    const run = setup({ budget });
    assert.equal(await run.resolve(article, evenCheck), budget ? otherImage : "");
    assert.deepEqual(run.requests, budget ? [article] : []);
    assert.equal(run.charges, budget);
  }
});

test("Science News requires a single exact link in a unique item", async () => {
  const ambiguous = item({ links: linkTag(otherArticle) + linkTag(article) });
  const malformedDuplicate = item({ media: thumbnail() });
  for (const items of [
    item({ links: "" }),
    item({ links: linkTag(otherArticle) }),
    item({ links: linkTag(article.replace("https:", "http:")) }),
    item({ links: linkTag(article.replace("www.sciencenews.org", "www.sciencenews.org.example")) }),
    item({ links: linkTag(article.replace("www.sciencenews.org", "user@www.sciencenews.org")) }),
    item({ links: linkTag(article) + `<link rel="alternate">${article}</link>` }),
    item() + item({ links: linkTag(article + "/?tracking=fixture") }),
    item() + ambiguous,
    ambiguous + item(),
    item() + malformedDuplicate,
    malformedDuplicate + item(),
  ]) {
    await rssMiss({ items });
  }
});

test("Science News requires one thumbnail and one JPEG enclosure pointing to the same expected URL", async () => {
  for (const media of [
    thumbnail(),
    enclosure(),
    thumbnail() + thumbnail() + enclosure(),
    thumbnail() + enclosure() + enclosure(),
    thumbnail(otherImage) + enclosure(),
    thumbnail() + enclosure(image.replace("/sites/", "/ignored/../sites/")),
    thumbnail() + enclosure(image, "image/png"),
    thumbnail() + `<enclosure url="${image}"/>`,
  ]) {
    await rssMiss({ items: item({ media }) });
  }
  for (const url of [
    image.replace("https:", "http:"),
    image.replace("media.sciencenews.org", "media.sciencenews.org.example"),
    image.replace("media.sciencenews.org", "user@media.sciencenews.org"),
    image.replace("media.sciencenews.org", "media.sciencenews.org:8443"),
    image.replace("/sites/2/", "/sites/20/"),
    image.replace("/12/", "/99/"),
    image.replace("Moss", "Moss%20"),
    image.replace(".jpg", ".png"),
    image.replace("w=800", "w=640"),
    image.replace("?w=800", ""),
    image + "&amp;extra=1",
  ]) {
    await rssMiss({ items: item({ media: thumbnail(url) + enclosure(url) }) });
  }
});

test("Science News caches feed failures and skips requests when its budget is exhausted", async () => {
  for (const options of [{ items: "" }, { status: 403 }, { status: 429 }, { budget: 0 }]) {
    await rssMiss(options);
  }
});
