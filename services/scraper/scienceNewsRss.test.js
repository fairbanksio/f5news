const assert = require("node:assert/strict");
const test = require("node:test");
const { rssFixture } = require("./test-fixtures/rss.test.helpers");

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

const { setup, assertMiss, assertFeedFailures, assertArticleRetry } = rssFixture({
  feed, article, items: item(), sub: "news", articleImage: otherImage, retryAt: oddCheck,
});

test("Science News reuses one feed and matches articles across tracking and trailing slashes", async () => {
  const otherItem = item({ links: linkTag(otherArticle + "/"), media: thumbnail(otherImage) + enclosure(otherImage) });
  const run = setup({ items: item() + otherItem });
  assert.equal(await run.resolve(article + "/?tracking=fixture"), image);
  assert.equal(await run.resolve(otherArticle, { thumbnailQualityCheckedAt: oddCheck, sub: "worldnews" }), otherImage);
  assert.equal(await run.resolve(article + "-summary"), "");
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.charges, 1);
});

test("Science News rotates to the article on a later check within budget", async () => {
  await assertArticleRetry(evenCheck);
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
    await assertMiss({ items });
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
    await assertMiss({ items: item({ media }) });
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
    await assertMiss({ items: item({ media: thumbnail(url) + enclosure(url) }) });
  }
});

test("Science News caches feed failures and skips requests when its budget is exhausted", () => assertFeedFailures());
