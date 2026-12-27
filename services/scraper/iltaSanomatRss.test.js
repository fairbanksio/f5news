const assert = require("node:assert/strict");
const test = require("node:test");
const { imageSource } = require("./imageSource");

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
      return url === feed
        ? new Response(`<rss version="2.0"><channel>${items}</channel></rss>`,
          { status, headers: { "content-type": "application/rss+xml" } })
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

test("Ilta-Sanomat reuses one feed across stories and ignores article tracking", async () => {
  const otherItem = item({ link: linkTag(otherArticle), guid: guidTag(`is-${otherId}`), media: enclosure(otherImage) });
  const run = setup({ items: item() + otherItem });
  assert.equal(await run.resolve(article + "?tracking=fixture"), image);
  assert.equal(await run.resolve(otherArticle, oddCheck, "worldnews"), otherImage);
  assert.equal(await run.resolve(article.replace(id, "2000098765434")), "");
  assert.deepEqual(run.requests, [feed]);
  assert.equal(run.charges, 1);
});

test("Ilta-Sanomat rotates to the article on a later check within budget", async () => {
  for (const budget of [0, 1]) {
    const run = setup({ budget });
    assert.equal(await run.resolve(article, evenCheck), budget ? otherImage : "");
    assert.deepEqual(run.requests, budget ? [article] : []);
    assert.equal(run.charges, budget);
  }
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
    await rssMiss({ items });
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
    await rssMiss({ items: item({ media }) });
  }
});

test("Ilta-Sanomat caches feed failures and makes no request without budget", async () => {
  for (const options of [{ items: "" }, { status: 403 }, { status: 429 }, { budget: 0 }]) {
    await rssMiss(options);
  }
});
