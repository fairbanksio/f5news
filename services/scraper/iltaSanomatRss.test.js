const assert = require("node:assert/strict");
const test = require("node:test");
const { rssFixture } = require("./test-fixtures/rss.test.helpers");

const feed = "https://www.is.fi/rss/kotimaa.xml";
const id = "2000098765432";
const otherId = "2000098765433";
const article = `https://www.is.fi/kotimaa/art-${id}.html`;
const otherArticle = article.replace(id, otherId);
const image = "https://images.sanoma-sndp.fi/0123456789abcdef0123456789abcdef/normal/1440.jpg";
const otherImage = image.replace("0123456789abcdef", "fedcba9876543210");
const oddCheck = "2026-12-27T03:36:00-08:00";
const evenCheck = "2026-12-27T02:36:00-08:00";
const linkTag = url => `<link>${url}</link>`;
const guidTag = guid => `<guid isPermaLink="false">${guid}</guid>`;
const enclosure = (url = image, type = "image/jpeg") => `<enclosure url="${url}" length="0" type="${type}"/>`;
const item = ({
  link = linkTag(article),
  guid = guidTag(`is-${id}`),
  media = enclosure(),
} = {}) => `<item><title>Example Council Opens Park</title>${link}${guid}${media}</item>`;

const { setup, assertMiss, assertFeedFailures, assertArticleRetry } = rssFixture({
  feed, article, items: item(), sub: "news", articleImage: otherImage, retryAt: oddCheck,
});

test("Ilta-Sanomat reuses one feed across stories and ignores article tracking", async () => {
  const otherItem = item({ link: linkTag(otherArticle), guid: guidTag(`is-${otherId}`), media: enclosure(otherImage) });
  const run = setup({ items: item() + otherItem });
  assert.equal(await run.resolve(article + "?tracking=fixture"), image);
  assert.equal(await run.resolve(otherArticle, { thumbnailQualityCheckedAt: oddCheck, sub: "worldnews" }), otherImage);
  assert.equal(await run.resolve(article.replace(id, "2000098765434")), "");
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.charges, 1);
});

test("Ilta-Sanomat rotates to the article on a later check within budget", async () => {
  await assertArticleRetry(evenCheck);
});

test("Ilta-Sanomat requires one exact link and matching GUID in an unambiguous item", async () => {
  const invalidItem = item({ guid: guidTag(`is-${otherId}`) });
  const ambiguousItem = item({ link: linkTag(otherArticle) + linkTag(article) });
  for (const items of [
    item({ link: linkTag(otherArticle) }),
    item({ link: linkTag(article.replace("/kotimaa/", "/politiikka/")) }),
    item({ link: linkTag(article.replace("https:", "http:")) }),
    item({ link: linkTag(article.replace("www.is.fi", "www.is.fi.example")) }),
    item({ link: linkTag(article.replace("www.is.fi", "user@www.is.fi")) }),
    item({ link: "" }),
    item({ guid: "" }),
    invalidItem,
    item({ guid: guidTag(`is-${id}`) + guidTag(`is-${id}`) }),
    item({ link: linkTag(article) + linkTag(article) }),
    item({ link: linkTag(article) + `<link rel="alternate">${article}</link>` }),
    ambiguousItem,
    ambiguousItem + item(),
    item() + ambiguousItem,
    item() + item(),
    item() + invalidItem,
    invalidItem + item(),
  ]) {
    await assertMiss({ items });
  }
});

test("Ilta-Sanomat accepts only one enclosure with the expected JPEG type and URL", async () => {
  for (const media of [
    "",
    enclosure() + enclosure(),
    `<enclosure length="0" type="image/jpeg"/>`,
    `<enclosure url="${image}" length="0"/>`,
    enclosure(image, "image/png"),
    enclosure(image.replace("https:", "http:")),
    enclosure(image.replace("images.sanoma-sndp.fi", "images.sanoma-sndp.fi.example")),
    enclosure(image.replace("images.sanoma-sndp.fi", "user@images.sanoma-sndp.fi")),
    enclosure(image.replace("images.sanoma-sndp.fi", "images.sanoma-sndp.fi:8443")),
    enclosure(image.replace("abcdef", "ABCDEF")),
    enclosure(image.replace("abcdef", "abcde")),
    enclosure(image.replace("normal/1440", "normal/960")),
    enclosure(image.replace(".jpg", ".png")),
    enclosure(image + "?tracking=fixture"),
  ]) {
    await assertMiss({ items: item({ media }) });
  }
});

test("Ilta-Sanomat caches feed failures and makes no request without budget", () => assertFeedFailures());
