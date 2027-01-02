const assert = require("node:assert/strict");
const test = require("node:test");
const { rssFixture } = require("./test-fixtures/rss.test.helpers");

const nyt = "https://www.nytimes.com/2027/01/01/world/europe/";
const title = "New Railway Connects Eight Cities Across the Region, Officials Say";
const shared = nyt + "new-railway-connects-eight-cities-across-the-region-officials-say.html";
const canonical = nyt + "regional-railway.html";
const photo = "https://static01.nyt.com/images/railway.jpg";
const media = url => `<media:content width="1200" height="675" medium="image" url="${url}"/>`;
const story = (url, image) => `<item><title>${title}</title><link>${url}</link>` +
  `<guid isPermaLink="true">${url}</guid>${media(image)}</item>`;
const world = "https://rss.nytimes.com/services/xml/rss/nyt/World.xml";
const nytFeed = rssFixture({ feed: world, article: shared, items: story(canonical, photo) });

test("NYT World requires the full headline, slug, date and directory for an alternate link", async () => {
  const run = nytFeed.setup({ budget: 2 });
  assert.equal(await run.resolve(shared + "?source=share", { title }), photo);
  assert.equal(await run.resolve(canonical), photo);
  assert.equal(await run.resolve(shared, { title: title.toLowerCase() }), "");
  for (const url of [shared.replace("eight-", ""), shared.replace("/01/01/", "/01/02/"), shared.replace("europe", "asia")]) {
    assert.equal(await run.resolve(url, { title }), "");
  }
  assert.deepEqual(run.requests, [world]);
});

test("NYT World rejects ambiguous aliases and gives an exact path priority", async () => {
  const item = story(canonical, photo);
  for (const items of [
    item + story(nyt + "another.html", photo),
    item.replace("<item>", "<item><item>"),
    item.replace(canonical + "</guid>", shared + "</guid>"),
    item.replace("</item>", media(photo) + "</item>"),
  ]) assert.equal(await nytFeed.setup({ items }).resolve(shared, { title }), "");
  const direct = photo.replace("railway", "direct");
  const run = nytFeed.setup({ items: item + story(shared, direct) });
  assert.equal(await run.resolve(shared, { title }), direct);
});

const feed = "https://www.news18.com/commonfeeds/v1/eng/rss/world.xml";
const article = "https://www.news18.com/world/example-story-12345678.html";
const amp = article.replace("/world/", "/amp/world/");
const image = "https://images.news18.com/ibnlive/uploads/2027/01/story.jpg";
const entry = `<item><link><![CDATA[${article}]]></link><guid><![CDATA[${article}]]></guid>${media(image)}</item>`;
const news18 = rssFixture({ feed, article, items: entry, sub: "worldnews" });

test("News18 uses one direct feed lookup for matching AMP and canonical URLs", async () => {
  const run = news18.setup({ budget: 2 });
  assert.equal(await run.resolve(amp), image);
  assert.equal(await run.resolve(), image);
  assert.equal(await run.resolve(amp.replace("example", "unrelated")), "");
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.charges, 1);
});

test("News18 requires a unique matching permalink, GUID and publisher image", async () => {
  for (const items of [
    entry + entry,
    entry.replace("12345678.html]]></guid>", "87654321.html]]></guid>"),
    entry.replace("images.news18.com", "images.news18.com.example"),
    entry.replace("</item>", media(image) + "</item>"),
    entry.replace('width="1200"', 'width="140"'),
  ]) await news18.assertMiss({ items });
});
