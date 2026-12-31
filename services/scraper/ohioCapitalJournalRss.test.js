const assert = require("node:assert/strict");
const test = require("node:test");
const { rssFixture } = require("./test-fixtures/rss.test.helpers");

const origin = "https://ohiocapitaljournal.com";
const feed = origin + "/feed/localFeed";
const article = origin + "/2026/12/30/lawmakers-consider-statehouse-bill/";
const uploads = origin + "/wp-content/uploads/2026/12/";
const src = uploads + "Statehouse-1024x768.jpeg";
const largest = uploads + "Statehouse-2048x1536.jpeg";
const srcset = `${largest} 2048w, ${uploads}Different-3072x2304.jpeg 3072w, ` +
  `${largest.replace("ohiocapitaljournal.com", "photos.example").replace("2048x1536", "2560x1920")} 2560w, ${src} 1024w`;
const figure = (image = src, variants = srcset, classes = "attachment-large size-large wp-post-image") =>
  `<figure><img width="1024" height="768" src="${image}" class="${classes}" srcset="${variants}" /><figcaption>Photo credit</figcaption></figure>`;
const item = (html = figure(), url = article) =>
  `<item><link>${url}</link><content:encoded><![CDATA[${html}]]></content:encoded></item>`;
const articleImage = uploads + "article-photo.jpeg";
const { setup, assertMiss } = rssFixture({ feed, article, items: item(), articleImage, expectF5Agent: true, stream: true });

test("Ohio Capital Journal caches the largest same-photo version for an exact article from a bounded feed", async () => {
  const suffix = `<item><description>${"x".repeat(256 * 1024)}</description></item>`;
  const run = setup({ items: item() + suffix + item() });
  assert.equal(await run.resolve(), largest);
  assert.equal(await run.resolve(article, { sub: "news" }), largest);
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.charges, 1);
  assert.equal(run.fetches[0].request.headers.Accept, "text/html,application/rss+xml,application/xml");
});

test("Ohio Capital Journal preserves the featured source when srcset offers an unrelated photo", async () => {
  const run = setup({ items: item(figure(src, `${uploads}Different-2048x1536.jpeg 2048w`)) });
  assert.equal(await run.resolve(), src);
  assert.deepEqual(run.requests, [feed]);
});

test("Ohio Capital Journal requires the matching dated article before bounded article fallback", async () => {
  const wrongDate = article.replace("/12/30/", "/12/29/");
  const wrongHost = article.replace("ohiocapitaljournal.com", "ohiocapitaljournal.com.example");
  for (const budget of [1, 2]) {
    const run = setup({ budget, items: item(figure(), wrongDate) + item(figure(), wrongHost) });
    assert.equal(await run.resolve(), budget === 2 ? articleImage : "");
    assert.deepEqual(run.requests, [feed, article].slice(0, budget));
    assert.equal(run.charges, budget);
  }
});

test("Ohio Capital Journal stops on an empty feed or invalid exact entry", async () => {
  for (const items of [
    "",
    item() + item(figure(src, `${src} 1024w`)),
    item(figure(src.replace("ohiocapitaljournal.com", "photos.example"))),
    item(figure(src, srcset, "attachment-large size-large")),
    item("<p>Story body</p>" + figure()),
  ]) await assertMiss({ items });
});
